import { assertResourceCapacity } from '../middleware/usage';
import { testPrisma } from './helpers/db';
import { createOrg } from './helpers/factories';

it('serializes two concurrent last-slot customer creations so only one commits', async () => {
  const org = await createOrg();
  try {
    await testPrisma.organization.update({ where: { id: org.id }, data: { maxCustomers: 1 } });
    const create = () => testPrisma.$transaction(async (tx) => {
      await assertResourceCapacity(tx, org.id, 'customers');
      return tx.customer.create({ data: { organizationId: org.id, firstName: 'Test', lastName: 'Customer' } });
    });
    const results = await Promise.allSettled([create(), create()]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejection = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
    expect(rejection?.reason).toMatchObject({ code: 'PLAN_LIMIT_REACHED' });
    expect(await testPrisma.customer.count({ where: { organizationId: org.id } })).toBe(1);
  } finally {
    await testPrisma.organization.delete({ where: { id: org.id } });
  }
});

afterAll(async () => { await testPrisma.$disconnect(); });
