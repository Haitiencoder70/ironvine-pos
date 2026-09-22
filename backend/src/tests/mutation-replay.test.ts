import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { mutationReplay } from '../middleware/mutationReplay';
import { testPrisma } from './helpers/db';
import { truncateAll } from './helpers/truncate';
import { createOrg } from './helpers/factories';

beforeEach(truncateAll);
afterAll(async () => { await testPrisma.$disconnect(); });

async function fixture() {
  const org = await createOrg();
  let executions = 0;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, { organizationDbId: org.id, auth: { userId: req.get('Test-User') ?? 'user-a' } });
    next();
  });
  app.post('/api/orders', mutationReplay, async (_req, res) => {
    executions += 1;
    await new Promise(resolve => setTimeout(resolve, 25));
    res.status(201).json({ data: { id: 'created-once', execution: executions } });
  });
  app.delete('/api/orders/:id', mutationReplay, (_req, res) => { executions += 1; res.status(204).send(); });
  return { app, org, executions: () => executions };
}

it('replays the original result after a lost response, and rejects payload changes', async () => {
  const f = await fixture(); const key = randomUUID();
  const first = await request(f.app).post('/api/orders').set('Idempotency-Key', key).send({ quantity: 2 });
  const second = await request(f.app).post('/api/orders').set('Idempotency-Key', key).send({ quantity: 2 });
  expect(first.status).toBe(201); expect(second.body).toEqual(first.body); expect(f.executions()).toBe(1);
  expect((await request(f.app).post('/api/orders').set('Idempotency-Key', key).send({ quantity: 3 })).status).toBe(409);
});

it('reserves a key before execution and does not execute a concurrent duplicate', async () => {
  const f = await fixture(); const key = randomUUID();
  const results = await Promise.all([1, 2].map(() => request(f.app).post('/api/orders').set('Idempotency-Key', key).send({})));
  expect(results.some(result => result.status === 201)).toBe(true);
  expect(results.every(result => [201, 409].includes(result.status))).toBe(true);
  expect(f.executions()).toBe(1);
});

it('isolates the same request key by authenticated user and persists no-content responses', async () => {
  const f = await fixture(); const key = randomUUID();
  for (const user of ['user-a', 'user-a', 'user-b']) {
    expect((await request(f.app).delete('/api/orders/example').set('Idempotency-Key', key).set('Test-User', user)).status).toBe(204);
  }
  expect(f.executions()).toBe(2);
});
