import { afterAll, describe, expect, it } from 'vitest';
import { buildServer } from '../src/app';

describe('server skeleton', () => {
  const app = buildServer();

  afterAll(async () => {
    await app.close();
  });

  it('answers the health check', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });
});
