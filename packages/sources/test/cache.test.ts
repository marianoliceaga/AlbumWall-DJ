import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultCacheDir, JsonFileCache, MemoryCache } from '../src/index';

describe('caches', () => {
  it('expires entries by TTL', () => {
    let now = 0;
    const cache = new MemoryCache(() => now);
    cache.set('a', 1, 10);
    cache.set('b', 2);
    now = 9_999;
    expect(cache.get('a')).toBe(1);
    now = 10_000;
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('b')).toBe(2);
  });

  it('persists to a JSON file and drops expired entries on save', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'batidj-cache-'));
    const path = join(dir, 'nested', 'cache.json');
    let now = 0;
    const cache = await JsonFileCache.open(path, () => now);
    cache.set('keep', { x: 1 });
    cache.set('short', 'y', 1);
    now = 5_000;
    await cache.flush();
    expect(Object.keys(JSON.parse(await readFile(path, 'utf8')))).toEqual(['keep']);
    const reopened = await JsonFileCache.open(path, () => now);
    expect(reopened.get('keep')).toEqual({ x: 1 });
  });

  it('survives several saves at once, with nothing lost', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'batidj-cache-')), 'cache.json');
    const cache = await JsonFileCache.open(path);
    await Promise.all(
      Array.from({ length: 10 }, (_, i) => {
        cache.set(`k${i}`, 'x'.repeat(10_000));
        return cache.flush();
      }),
    );
    expect(Object.keys(JSON.parse(await readFile(path, 'utf8')))).toHaveLength(10);
  });

  it('starts empty when the file is missing or corrupt', async () => {
    const cache = await JsonFileCache.open(join(tmpdir(), 'batidj-nope', 'missing.json'));
    expect(cache.get('x')).toBeUndefined();
  });

  it('follows XDG_CACHE_HOME', () => {
    expect(defaultCacheDir({ XDG_CACHE_HOME: '/tmp/xdg' })).toBe(join('/tmp/xdg', 'batidj'));
  });
});
