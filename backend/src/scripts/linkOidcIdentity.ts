import 'dotenv/config';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import { Prisma, UserRole } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { runWithSystemDatabaseAccess } from '../utils/tenantContext';

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i];
  const value = process.argv[i + 1];
  if (!key?.startsWith('--') || !value || value.startsWith('--')) throw new Error('Use --key value pairs.');
  args.set(key.slice(2), value);
}
const input = z.object({
  'organization-id': z.string().min(1),
  subject: z.string().min(1),
  email: z.string().email(),
  'user-id': z.string().min(1).optional(),
  'first-name': z.string().min(1).optional(),
  'last-name': z.string().min(1).optional(),
  role: z.nativeEnum(UserRole).optional(),
  operator: z.string().min(1),
  apply: z.enum(['yes']).optional(),
}).strict().parse(Object.fromEntries(args));

async function main(): Promise<void> {
  if (env.AUTH_PROVIDER !== 'oidc' || env.DEPLOYMENT_PROFILE !== 'citadelle') throw new Error('This command is for Citadelle OIDC only.');
  if (input['organization-id'] !== env.CITADELLE_ORGANIZATION_ID) throw new Error('Organization ID differs from the configured Citadelle organization.');
  const creating = !input['user-id'];
  if (creating && (!input['first-name'] || !input['last-name'] || !input.role)) throw new Error('New employees need first name, last name, and role.');
  if (creating && input.role === 'OWNER') throw new Error('Owner bootstrap requires a separate owner-approved recovery procedure.');
  if (!creating && (input['first-name'] || input['last-name'] || input.role)) throw new Error('Existing employees retain their name and role.');
  const issuer = env.OIDC_ISSUER_URL!;
  const email = input.email.toLowerCase();
  const user = input['user-id'] ? await runWithSystemDatabaseAccess('identity-link', () =>
    prisma.user.findFirst({ where: { id: input['user-id'], organizationId: input['organization-id'] } })) : null;
  if (input['user-id'] && (!user || user.email.toLowerCase() !== email || !user.isActive)) {
    throw new Error('Existing employee ID, organization, active status, and email must match exactly.');
  }
  const conflict = await runWithSystemDatabaseAccess('identity-link', () => prisma.authIdentity.findUnique({
    where: { issuer_subject: { issuer, subject: input.subject } },
  }));
  if (conflict && conflict.userId !== user?.id) throw new Error('This OIDC identity is linked to another employee.');
  if (conflict && conflict.userId === user?.id) {
    process.stdout.write('Identity is already linked to this employee. No changes made.\n');
    return;
  }
  if (input.apply !== 'yes') {
    process.stdout.write(`Dry run: would ${creating ? 'create and link' : 'link'} employee ${user?.id ?? email} in organization ${input['organization-id']}. Add --apply yes to execute.\n`);
    return;
  }
  await runWithSystemDatabaseAccess('identity-link', () => prisma.$transaction(async tx => {
    const org = await tx.organization.findUnique({ where: { id: input['organization-id'] }, select: { id: true } });
    if (!org) throw new Error('Configured organization does not exist.');
    const employee = user ?? await tx.user.create({
      data: {
        clerkUserId: `local_${randomUUID()}`, organizationId: org.id,
        email, firstName: input['first-name']!, lastName: input['last-name']!,
        role: input.role!, isActive: true, inviteAccepted: true,
        isOrganizationOwner: input.role === 'OWNER',
      },
    });
    if (employee.organizationId !== org.id || employee.email.toLowerCase() !== email || !employee.isActive) {
      throw new Error('Employee changed while linking identity.');
    }
    await tx.authIdentity.create({ data: { organizationId: org.id, userId: employee.id, issuer, subject: input.subject } });
    await tx.activityLog.create({
      data: {
        organizationId: org.id, action: 'CREATED', entityType: 'auth_identity',
        entityId: employee.id, description: 'Administrator linked an OIDC identity to an employee',
        performedBy: 'system:identity-link',
        metadata: { operator: input.operator, employeeId: employee.id, issuer, createdEmployee: creating },
      },
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }));
  process.stdout.write('Identity link created. Verify login with this employee before decommissioning Clerk.\n');
}

void main().catch(error => {
  process.stderr.write(`${error instanceof Error ? error.message : 'Identity link failed'}\n`);
  process.exitCode = 1;
}).finally(async () => { await prisma.$disconnect(); });
