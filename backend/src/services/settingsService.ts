import { prisma } from '../lib/prisma';
import { AppError } from '../middleware/errorHandler';
import { syncClerkMembership } from './membershipService';

// ─── Org Settings ─────────────────────────────────────────────────────────────

export async function getOrgSettings(organizationId: string) {
  const org = await prisma.organization.findUniqueOrThrow({
    where: { id: organizationId },
  });
  return {
    id: org.id,
    name: org.name,
    slug: org.slug,
    logoUrl: org.logoUrl,
    plan: org.plan,
    subscriptionStatus: org.subscriptionStatus,
    taxRate: Number(org.taxRate),
    orderNumberPrefix: org.orderNumberPrefix,
    currency: org.currency,
    timezone: org.timezone,
    enabledModules: org.enabledModules,
  };
}

export async function updateOrgSettings(
  organizationId: string,
  data: {
    name?: string;
    taxRate?: number;
    orderNumberPrefix?: string;
    currency?: string;
    timezone?: string;
    logoUrl?: string;
    enabledModules?: string[];
  },
) {
  const updated = await prisma.organization.update({
    where: { id: organizationId },
    data: {
      ...(data.name !== undefined && { name: data.name }),
      ...(data.taxRate !== undefined && { taxRate: data.taxRate }),
      ...(data.orderNumberPrefix !== undefined && { orderNumberPrefix: data.orderNumberPrefix }),
      ...(data.currency !== undefined && { currency: data.currency }),
      ...(data.timezone !== undefined && { timezone: data.timezone }),
      ...(data.logoUrl !== undefined && { logoUrl: data.logoUrl }),
      ...(data.enabledModules !== undefined && { enabledModules: data.enabledModules }),
    },
  });
  return {
    id: updated.id,
    name: updated.name,
    slug: updated.slug,
    logoUrl: updated.logoUrl,
    plan: updated.plan,
    subscriptionStatus: updated.subscriptionStatus,
    taxRate: Number(updated.taxRate),
    orderNumberPrefix: updated.orderNumberPrefix,
    currency: updated.currency,
    timezone: updated.timezone,
    enabledModules: updated.enabledModules,
  };
}

// ─── Users ────────────────────────────────────────────────────────────────────

export async function getOrgUsers(organizationId: string) {
  return prisma.user.findMany({
    where: { organizationId },
    orderBy: [{ role: 'asc' }, { firstName: 'asc' }],
    select: {
      id: true,
      clerkUserId: true,
      email: true,
      firstName: true,
      lastName: true,
      avatarUrl: true,
      role: true,
      isActive: true,
      createdAt: true,
    },
  });
}

export async function updateOrgUser(
  userId: string,
  organizationId: string,
  data: { role?: string; isActive?: boolean; firstName?: string; lastName?: string },
) {
  const user = await prisma.user.findFirst({ where: { id: userId, organizationId } });
  if (!user) throw new AppError(404, 'User not found.', 'USER_NOT_FOUND');
  if (user.isOrganizationOwner || user.role === 'OWNER') throw new AppError(403, 'The organization owner cannot be changed.', 'CANNOT_CHANGE_OWNER');
  if (data.role && !['ADMIN', 'MANAGER', 'STAFF', 'VIEWER'].includes(data.role)) throw new AppError(400, 'Invalid role.', 'VALIDATION_ERROR');
  if (data.isActive === true && !user.isActive) throw new AppError(409, 'Send a new invitation to reactivate membership.', 'INVITE_REQUIRED');
  const updated = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "organizations" WHERE id = ${organizationId} FOR UPDATE`;
    return tx.user.update({
      where: { id: userId, organizationId },
      data: { ...data, role: data.role as 'ADMIN' | 'MANAGER' | 'STAFF' | 'VIEWER' | undefined },
    });
  });
  if (data.role !== undefined || data.isActive !== undefined) await syncClerkMembership(organizationId, user.clerkUserId, updated.role, updated.isActive);
  return updated;
}

export async function removeOrgUser(userId: string, organizationId: string) {
  await updateOrgUser(userId, organizationId, { isActive: false });
}

const notificationDefaults = {
  newOrderEmail: true,
  orderStatusEmail: true,
  lowStockEmail: true,
  poReceivedEmail: false,
  shipmentDeliveredEmail: true,
  recipients: [] as string[],
};

export async function getNotificationSettings(organizationId: string) {
  const settings = await prisma.notificationSetting.findUnique({
    where: { organizationId },
  });

  if (!settings) {
    return { ...notificationDefaults };
  }

  return {
    newOrderEmail: settings.newOrderEmail,
    orderStatusEmail: settings.orderStatusEmail,
    lowStockEmail: settings.lowStockEmail,
    poReceivedEmail: settings.poReceivedEmail,
    shipmentDeliveredEmail: settings.shipmentDeliveredEmail,
    recipients: settings.recipients,
  };
}

export async function updateNotificationSettings(
  organizationId: string,
  data: Partial<typeof notificationDefaults>,
) {
  const settings = await prisma.notificationSetting.upsert({
    where: { organizationId },
    update: data,
    create: {
      organizationId,
      ...data,
      // Ensure defaults are filled for any missing fields in the 'create' case
      newOrderEmail: data.newOrderEmail ?? notificationDefaults.newOrderEmail,
      orderStatusEmail: data.orderStatusEmail ?? notificationDefaults.orderStatusEmail,
      lowStockEmail: data.lowStockEmail ?? notificationDefaults.lowStockEmail,
      poReceivedEmail: data.poReceivedEmail ?? notificationDefaults.poReceivedEmail,
      shipmentDeliveredEmail: data.shipmentDeliveredEmail ?? notificationDefaults.shipmentDeliveredEmail,
      recipients: data.recipients ?? notificationDefaults.recipients,
    },
  });

  return {
    newOrderEmail: settings.newOrderEmail,
    orderStatusEmail: settings.orderStatusEmail,
    lowStockEmail: settings.lowStockEmail,
    poReceivedEmail: settings.poReceivedEmail,
    shipmentDeliveredEmail: settings.shipmentDeliveredEmail,
    recipients: settings.recipients,
  };
}

// ─── Profile ──────────────────────────────────────────────────────────────────

export async function updateProfile(
  userId: string,
  organizationId: string,
  data: { firstName?: string; lastName?: string; avatarUrl?: string },
) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (user.organizationId !== organizationId) throw new Error('Forbidden');

  return prisma.user.update({
    where: { id: userId },
    data: {
      ...(data.firstName !== undefined && { firstName: data.firstName }),
      ...(data.lastName !== undefined && { lastName: data.lastName }),
      ...(data.avatarUrl !== undefined && { avatarUrl: data.avatarUrl }),
    },
    select: {
      id: true,
      clerkUserId: true,
      email: true,
      firstName: true,
      lastName: true,
      avatarUrl: true,
      role: true,
      isActive: true,
      createdAt: true,
    },
  });
}
