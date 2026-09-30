import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultOverridesPath, OverrideStore, parseOverride } from '../src/index';

describe('parseOverride', () => {
  it('accepts BPM with an optional key in any notation', () => {
    expect(parseOverride(128)).toEqual({ bpm: 128 });
    expect(parseOverride('127,5', 'A minor')).toEqual({ bpm: 127.5, key: '8A' });
    expect(parseOverride('174', '1m')).toEqual({ bpm: 174, key: '8A' });
  });

  it('explains bad values', () => {
    expect(parseOverride(300)).toContain('entre 40 y 250');
    expect(parseOverride('abc')).toContain('entre 40 y 250');
    expect(parseOverride(120, 'H#')).toContain('tonalidad no reconocida');
  });
});

describe('OverrideStore', () => {
  it('persists, lists and deletes overrides', async () => {
    const path = join(await mkdtemp(join(tmpdir(), 'batidj-ovr-')), 'nested', 'overrides.json');
    const store = await OverrideStore.open(path);
    expect(store.all()).toEqual({});
    await store.set('audius:x', { bpm: 128, key: '8A' });
    await store.set('local:a.mp3', { bpm: 122 });
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      'audius:x': { bpm: 128, key: '8A' },
      'local:a.mp3': { bpm: 122 },
    });
    const reopened = await OverrideStore.open(path);
    expect(await reopened.delete('audius:x')).toBe(true);
    expect(await reopened.delete('audius:x')).toBe(false);
    expect((await OverrideStore.open(path)).all()).toEqual({ 'local:a.mp3': { bpm: 122 } });
  });

  it('follows XDG_CONFIG_HOME', () => {
    expect(defaultOverridesPath({ XDG_CONFIG_HOME: '/cfg' })).toBe(
      join('/cfg', 'batidj', 'overrides.json'),
    );
  });
});
