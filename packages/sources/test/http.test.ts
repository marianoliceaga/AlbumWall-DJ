import { describe, expect, it } from 'vitest';
import { HttpClient, HttpError, type FetchLike } from '../src/index';

function response(status: number, body: unknown = {}, headers: Record<string, string> = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
    json: async () => body,
  };
}

function client(fetch: FetchLike) {
  let clock = 0;
  const sleeps: number[] = [];
  const http = new HttpClient({
    fetch,
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    minIntervalMs: 100,
  });
  return { http, sleeps };
}

describe('HttpClient', () => {
  it('returns JSON and spaces requests out', async () => {
    const { http, sleeps } = client(async () => response(200, { ok: 1 }));
    expect(await http.getJson('https://x/a')).toEqual({ ok: 1 });
    await http.getJson('https://x/b');
    expect(sleeps).toEqual([100]);
  });

  it('honours Retry-After on 429 and backs off on 5xx', async () => {
    const statuses = [429, 503, 200];
    const { http, sleeps } = client(async () => {
      const status = statuses.shift() as number;
      return response(status, { done: true }, status === 429 ? { 'retry-after': '2' } : {});
    });
    expect(await http.getJson('https://x')).toEqual({ done: true });
    expect(sleeps.filter((ms) => ms !== 100)).toEqual([2000, 1000]);
  });

  it('fails fast on other errors and after the last retry', async () => {
    await expect(client(async () => response(404)).http.getJson('https://x')).rejects.toMatchObject(
      { status: 404 },
    );
    const always500 = client(async () => response(500));
    await expect(always500.http.getJson('https://x')).rejects.toBeInstanceOf(HttpError);
  });

  it('retries network failures', async () => {
    let calls = 0;
    const { http } = client(async () => {
      calls++;
      if (calls < 3) throw new Error('ECONNRESET');
      return response(200, [1]);
    });
    expect(await http.getJson('https://x')).toEqual([1]);
    const dead = client(async () => {
      throw new Error('down');
    });
    await expect(dead.http.getJson('https://x')).rejects.toMatchObject({ status: 0 });
  });

  it('sends a User-Agent', async () => {
    let seen: Record<string, string> | undefined;
    const { http } = client(async (_url, init) => {
      seen = init?.headers;
      return response(200);
    });
    await http.getJson('https://x');
    expect(seen?.['user-agent']).toMatch(/^AlbumWall-DJ\//);
  });
});
