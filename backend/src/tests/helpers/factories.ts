import { testPrisma } from './db';
import type { Organization, User } from '@prisma/client';
import { randomUUID } from 'crypto';
const suffix = () => randomUUID().replace(/-/g, '');
const faker = {
  internet: { domainWord: () => `shop-${suffix()}`, email: () => `${suffix()}@example.test` },
  string: { alphanumeric: (length: number) => suffix().slice(0, length) },
  company: { name: () => 'Test Print Shop' },
  person: { firstName: () => 'Test', lastName: () => 'Customer' },
  phone: { number: () => '5550100100' },
  commerce: { department: () => `Apparel ${suffix()}`, productName: () => 'Test Tee', price: (range: { min: number; max: number }) => String(range.min) },
};
export async function createOrg(overrides: Partial<{
  id: string;
  name: string;
  slug: string;
  subdomain: string;
  clerkOrgId: string;
  plan: 'FREE' | 'STARTER' | 'PRO' | 'ENTERPRISE';
}> = {}): Promise<Organization> {
  const slug = overrides.slug ?? faker.internet.domainWord();
  const plan = overrides.plan ?? 'FREE';
  return testPrisma.organization.create({
    data: {
      id: overrides.id,
      clerkOrgId:        overrides.clerkOrgId ?? `org_${faker.string.alphanumeric(20)}`,
      slug,
      name:              overrides.name ?? faker.company.name(),
      subdomain:         overrides.subdomain ?? slug,
      plan,
      subscriptionStatus: plan === 'FREE' ? null : 'active',
      trialEndsAt: plan === 'FREE' ? new Date(Date.now() + 86400000) : null,
      maxOrders:         plan === 'PRO' ? 5000 : 100,
      maxCustomers:      plan === 'PRO' ? 2000 : 100,
      maxInventoryItems: plan === 'PRO' ? 5000 : 500,
      maxUsers:          plan === 'PRO' ? 10 : 1,
    },
  });
}

export async function createUser(
  org: Organization,
  role: 'OWNER' | 'MANAGER' | 'STAFF' = 'OWNER',
  overrides: Partial<{ clerkUserId: string; email: string }> = {},
): Promise<User> {
  return testPrisma.user.create({
    data: {
      clerkUserId:    overrides.clerkUserId ?? `user_${faker.string.alphanumeric(20)}`,
      email:          overrides.email ?? faker.internet.email(),
      firstName:      faker.person.firstName(),
      lastName:       faker.person.lastName(),
      role,
      organizationId: org.id,
      isActive:       true,
    },
  });
}

export async function createProductCategory(org: Organization) {
  return testPrisma.productCategory.create({
    data: {
      name:           faker.commerce.department(),
      organizationId: org.id,
    },
  });
}

export async function createProduct(org: Organization) {
  const category = await createProductCategory(org);
  return testPrisma.product.create({
    data: {
      name:                    faker.commerce.productName(),
      categoryId:              category.id,
      organizationId:          org.id,
      garmentType:             'TSHIRT',
      printMethod:             'DTF',
      basePrice:               parseFloat(faker.commerce.price({ min: 10, max: 100 })),
      includedPrintLocations:  [],
      maxPrintLocations:       1,
      availableBrands:         [],
    },
  });
}

export async function createCustomer(org: Organization) {
  return testPrisma.customer.create({
    data: {
      firstName:      faker.person.firstName(),
      lastName:       faker.person.lastName(),
      email:          faker.internet.email(),
      phone:          faker.phone.number(),
      organizationId: org.id,
    },
  });
}

export async function createOrder(org: Organization, customer: { id: string }) {
  return testPrisma.order.create({
    data: {
      orderNumber:    `ORD-${faker.string.alphanumeric(6).toUpperCase()}`,
      status:         'PENDING_APPROVAL',
      customerId:     customer.id,
      organizationId: org.id,
      subtotal:       parseFloat(faker.commerce.price({ min: 50, max: 500 })),
      total:          parseFloat(faker.commerce.price({ min: 50, max: 500 })),
    },
  });
}
