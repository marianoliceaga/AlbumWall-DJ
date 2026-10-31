import { describe, expect, it } from 'vitest';
import {
  generateSyntheticCatalog,
  parseSessionInput,
  planMix,
  sessionCurve,
  type CandidateTrack,
} from '@batidj/core';
import { replaceUnplayable, type Session } from '../src/session';

function session(pool: CandidateTrack[]): Session {
  const parsed = parseSessionInput(
    { styles: 'techno', bpm: '124-130', duration: '40m' },
    { seed: 3 },
  );
  if (!parsed.ok) throw new Error('bad spec');
  const spec = parsed.value;
  return {
    id: 1,
    spec,
    catalogs: ['audius', 'local'],
    rawPool: pool,
    pool,
    plan: planMix(spec, pool),
    curve: sessionCurve(spec, pool),
    notes: [],
    vetoed: [],
  };
}

/** The synthetic catalog with audio: even tracks "from Audius", odd ones "local". */
const withAudio = generateSyntheticCatalog({ seed: 1 }).map((t, i) => ({
  ...t,
  provider: i % 2 === 0 ? ('audius' as const) : ('local' as const),
  streamUrl: `/audio/${t.id}`,
}));

describe('replaceUnplayable', () => {
  it('puts a similar playable track in the slot and vetoes the failed one', () => {
    const before = session(withAudio);
    const failed = before.plan.entries[2];
    if (!failed) throw new Error('plan too short');
    const after = replaceUnplayable(before, 2);
    const replacement = after?.plan.entries[2];
    expect(replacement?.track.id).not.toBe(failed.track.id);
    expect(replacement?.track.streamUrl).toBeTruthy();
    expect(Math.abs((replacement?.targetBpm ?? 0) - failed.targetBpm)).toBeLessThan(1);
    expect(after?.vetoed).toEqual([failed.track.id]);
    // What has played (and what comes later) stays where it was.
    expect(after?.plan.entries.slice(0, 2)).toEqual(before.plan.entries.slice(0, 2));
    expect(after?.plan.entries[3]?.track.id).toBe(before.plan.entries[3]?.track.id);
    expect(after?.plan.entries.some((e) => e.track.id === failed.track.id)).toBe(false);
  });

  it('only picks tracks that have audio', () => {
    const mixed = withAudio.map((t, i) => (i % 3 === 0 ? t : { ...t, streamUrl: undefined }));
    const pool = mixed.map(({ streamUrl, ...t }) => (streamUrl ? { ...t, streamUrl } : t));
    const before = session(pool);
    const after = replaceUnplayable(before, 1);
    expect(after?.plan.entries[1]?.track.streamUrl).toBeTruthy();
  });

  it('gives nothing when no candidate fits', () => {
    const before = session(withAudio);
    const silent = {
      ...before,
      pool: before.pool.map((t) => {
        const copy = { ...t };
        delete copy.streamUrl;
        return copy;
      }),
    };
    expect(replaceUnplayable(silent, 1)).toBeUndefined();
    expect(replaceUnplayable(before, 999)).toBeUndefined();
  });
});
