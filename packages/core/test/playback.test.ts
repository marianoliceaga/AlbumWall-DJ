import { describe, expect, it } from 'vitest';
import {
  crossfadeGains,
  entrySlotEnd,
  generateSyntheticCatalog,
  parseSessionInput,
  planMix,
  playbackTimeline,
  toM3U,
  validateSpec,
  type MixPlan,
  type PlanEntry,
  type ProviderId,
  type SessionInput,
} from '../src/index';

const catalog = generateSyntheticCatalog();

function plan(input: SessionInput, seed = 42): MixPlan {
  const parsed = parseSessionInput(input, { seed });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  return planMix(parsed.value, catalog);
}

/** A plan whose entries come from the given providers, 200 s each, back to back in the plan. */
function fakePlan(providers: ProviderId[], crossfadeSec: number): MixPlan {
  const entries: PlanEntry[] = providers.map((provider, i) => ({
    track: {
      id: `t${i}`,
      provider,
      uri: `u${i}`,
      title: `T${i}`,
      artists: [`A${i}`],
      durationSec: 200,
      styles: [],
    },
    startSec: i * (200 - crossfadeSec),
    cueInSec: 0,
    cueOutSec: 200,
    effectiveBpm: 120,
    tempoFactor: 1,
    targetBpm: 120,
    deviationPct: 0,
    segmentIndex: 0,
    pinned: false,
  }));
  return {
    durationSec: 600,
    infinite: false,
    crossfadeSec,
    entries,
    segments: [],
    warnings: [],
    relaxations: [],
    seed: 1,
  };
}

/** How many tracks sound at each sampled instant, and whether any overlap involves Spotify. */
function simulate(p: MixPlan, stepSec = 0.5) {
  const items = playbackTimeline(p);
  const last = items.at(-1);
  let maxTogether = 0;
  let spotifyOverlap = false;
  let longestOverlap = 0;
  let current = 0;
  for (let t = 0; last && t < last.endSec; t += stepSec) {
    const sounding = items.filter((i) => t >= i.startSec && t < i.endSec);
    maxTogether = Math.max(maxTogether, sounding.length);
    if (sounding.length > 1) {
      current += stepSec;
      longestOverlap = Math.max(longestOverlap, current);
      if (sounding.some((i) => i.entry.track.provider === 'spotify')) spotifyOverlap = true;
    } else current = 0;
  }
  return { maxTogether, spotifyOverlap, longestOverlap };
}

describe('playbackTimeline', () => {
  it('overlaps consecutive tracks by the crossfade', () => {
    const items = playbackTimeline(fakePlan(['audius', 'local', 'audius'], 8));
    expect(items.map((i) => [i.startSec, i.endSec, i.fadeInSec, i.fadeOutSec])).toEqual([
      [0, 200, 0, 8],
      [192, 392, 8, 8],
      [384, 584, 8, 8],
    ]);
  });

  it('never overlaps a Spotify track, even with a crossfade (criterion 9)', () => {
    const items = playbackTimeline(fakePlan(['audius', 'spotify', 'audius'], 8));
    expect(items.map((i) => [i.startSec, i.endSec, i.fadeInSec, i.fadeOutSec])).toEqual([
      [0, 200, 0, 0],
      [200, 400, 0, 0],
      [400, 600, 0, 8],
    ]);
    const sim = simulate(fakePlan(['spotify', 'spotify', 'audius', 'spotify'], 10));
    expect(sim.spotifyOverlap).toBe(false);
  });

  it('keeps at most two tracks sounding and overlaps no longer than the crossfade', () => {
    const p = plan({ styles: 'techno', bpm: '125-132', duration: '30m', crossfade: '12s' });
    const sim = simulate(p);
    expect(sim.maxTogether).toBe(2);
    expect(sim.longestOverlap).toBeLessThanOrEqual(12);
  });

  it('plays back to back without a crossfade', () => {
    const sim = simulate(plan({ styles: 'techno', bpm: '125-132', duration: '30m' }));
    expect(sim.maxTogether).toBe(1);
  });
});

describe('planning with a crossfade', () => {
  it.each([1, 2, 3])('keeps segment boundaries once tracks overlap (seed %i)', (seed) => {
    const p = plan(
      {
        styles: 'house, nu disco',
        plan: '10m@118, 20m@122, 15m@124>128, 5m@120',
        crossfade: '10s',
      },
      seed,
    );
    expect(p.crossfadeSec).toBe(10);
    p.entries.forEach((e, i) => {
      const prev = p.entries[i - 1];
      if (prev) expect(e.startSec).toBeCloseTo(entrySlotEnd(prev, 10), 6);
      expect(e.cueOutSec).toBe(e.track.durationSec);
    });
    for (const s of p.segments)
      expect(Math.abs(s.actualEndSec - s.requestedEndSec)).toBeLessThanOrEqual(90);
    // The timeline agrees with the plan when every provider allows overlap.
    playbackTimeline(p).forEach((item, i) =>
      expect(item.startSec).toBeCloseTo(p.entries[i]?.startSec ?? 0, 6),
    );
  });

  it('limits the crossfade to 30 s', () => {
    const parsed = parseSessionInput({ styles: 'techno', crossfade: '45s' }, { seed: 1 });
    if (!parsed.ok) throw new Error('bad');
    expect(validateSpec(parsed.value).errors[0]?.field).toBe('crossfade');
  });
});

describe('crossfadeGains and toM3U', () => {
  it('keeps constant power', () => {
    for (const p of [0, 0.25, 0.5, 1]) {
      const g = crossfadeGains(p);
      expect(g.out ** 2 + g.in ** 2).toBeCloseTo(1);
    }
    expect(crossfadeGains(-1)).toEqual({ out: 1, in: 0 });
    expect(crossfadeGains(0.5).out).toBeCloseTo(Math.SQRT1_2);
  });

  it('writes an extended M3U', () => {
    const m3u = toM3U(fakePlan(['audius', 'local'], 0), (e) => `https://x/${e.track.id}`);
    expect(m3u).toBe(
      '#EXTM3U\n#EXTINF:200,A0 - T0\nhttps://x/t0\n#EXTINF:200,A1 - T1\nhttps://x/t1\n',
    );
  });
});
