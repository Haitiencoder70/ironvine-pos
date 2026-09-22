import express from 'express';
import request from 'supertest';
const mockQuery = jest.fn();
jest.mock('../lib/prisma', () => ({ prisma: { $queryRaw: mockQuery } }));
jest.mock('../services/cacheService', () => ({ cacheService: { set: jest.fn(), get: jest.fn(async () => 'pong') } }));
import { healthRouter } from '../routes/health';
const app = express(); app.use('/health', healthRouter);
it('returns 503 when the database cannot serve requests', async () => {
  mockQuery.mockRejectedValue(new Error('database unavailable'));
  const response = await request(app).get('/health');
  expect(response.status).toBe(503);
  expect(response.body.database).toBe('unhealthy');
});
it('returns 200 when the database is available', async () => {
  mockQuery.mockResolvedValue([{ '?column?': 1 }]);
  const response = await request(app).get('/health');
  expect(response.status).toBe(200);
  expect(response.body.database).toBe('healthy');
});
