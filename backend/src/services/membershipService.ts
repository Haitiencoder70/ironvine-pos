import { clerkClient } from '@clerk/express';
import { UserRole } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { AppError } from '../middleware/errorHandler';
import { disconnectUserSockets } from '../lib/socket';
import { env } from '../config/env';

export function clerkRole(role: UserRole): string {
  // Only the actual owner needs Clerk administration; fine-grained local roles
  // are enforced by the API and never inferred from a stale session role.
  return role === 'OWNER' ? 'org:admin' : 'org:member';
}

export async function resolveActiveMembership(clerkUserId: string, organizationId: string, clerkOrgId?: string, sessionOrgId?: string) {
  if (!clerkOrgId || clerkOrgId !== sessionOrgId) throw new AppError(403, 'Organization mismatch.', 'ORG_MISMATCH');
  const existing = await prisma.user.findFirst({ where: { clerkUserId, organizationId } });
  if (existing) {
    if (!existing.isActive) throw new AppError(403, 'Membership is inactive.', 'INACTIVE_MEMBERSHIP');
    return existing;
  }
  if (env.AUTH_PROVIDER === 'oidc') throw new AppError(403, 'Employee access has not been approved.', 'OIDC_EMPLOYEE_NOT_LINKED');
  // Live Clerk lookup is required for JIT provisioning: signed session claims
  // can outlive membership removal. Existing inactive rows must never be revived.
  const memberships = await clerkClient.organizations.getOrganizationMembershipList({ organizationId: clerkOrgId, userId: [clerkUserId] });
  const membership = memberships.data.find((entry) => entry.publicUserData?.userId === clerkUserId);
  if (!membership) throw new AppError(403, 'Organization membership required.', 'ORG_MEMBERSHIP_REQUIRED');
  const profile = await clerkClient.users.getUser(clerkUserId);
  const email = profile.emailAddresses.find((entry) => entry.verification?.status === 'verified')?.emailAddress;
  if (!email) throw new AppError(403, 'Verified email required.', 'VERIFIED_EMAIL_REQUIRED');
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "organizations" WHERE id = ${organizationId} FOR UPDATE`;
    const user = await tx.user.findFirst({ where: { clerkUserId, organizationId } });
    if (user) {
      if (!user.isActive) throw new AppError(403, 'Membership is inactive.', 'INACTIVE_MEMBERSHIP');
      return user;
    }
    const org = await tx.organization.findUniqueOrThrow({ where: { id: organizationId } });
    const seats = await tx.user.count({ where: { organizationId, isActive: true } });
    if (env.DEPLOYMENT_PROFILE === 'saas' && org.maxUsers !== -1 && seats >= org.maxUsers) throw new AppError(402, 'User seat limit reached.', 'PLAN_LIMIT_REACHED');
    return tx.user.create({ data: { clerkUserId, organizationId, email: email.toLowerCase(), firstName: profile.firstName ?? '', lastName: profile.lastName ?? '', avatarUrl: profile.imageUrl, role: 'STAFF', isActive: true, inviteAccepted: true } });
  });
}

export async function syncClerkMembership(organizationId: string, clerkUserId: string, role: UserRole, active: boolean): Promise<void> {
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId } });
  disconnectUserSockets(clerkUserId, org.clerkOrgId);
  if (env.AUTH_PROVIDER === 'oidc') {
    if (!active) await prisma.authSession.deleteMany({ where: { organizationId, user: { clerkUserId } } });
    return;
  }
  try {
    if (!active) {
      await clerkClient.organizations.deleteOrganizationMembership({ organizationId: org.clerkOrgId, userId: clerkUserId });
    } else {
      await clerkClient.organizations.updateOrganizationMembership({ organizationId: org.clerkOrgId, userId: clerkUserId, role: clerkRole(role) });
    }
  } catch (error) {
    if (!active && typeof error === 'object' && error !== null && 'status' in error && error.status === 404) return;
    // Local deactivation/role updates remain effective even if Clerk is down.
    // Retrying the same operation safely retries synchronization.
    throw new AppError(502, 'Local access updated; identity synchronization failed. Retry this change.', 'MEMBERSHIP_SYNC_FAILED');
  }
}
