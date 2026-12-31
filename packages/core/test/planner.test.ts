import { describe, expect, it } from 'vitest';
import {
  generateSyntheticCatalog,
  parseSessionInput,
  planMix,
  replanMix,
  type CandidateTrack,
  type MixPlan,
  type PlanEntry,
  type SessionInput,
  type SessionSpec,
} from '../src/index';

const catalog = generateSyntheticCatalog();
const SEEDS = [1, 2, 3, 42, 1234];

function specOf(input: SessionInput, seed = 42): SessionSpec {
  const parsed = parseSessionInput(input, { seed });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  return parsed.value;
}

function endOf(entry: PlanEntry): number {
  return entry.startSec + entry.cueOutSec - entry.cueInSec;
}

function sessionEnd(plan: MixPlan): number {
  const last = plan.entries[plan.entries.length - 1];
  return last ? endOf(last) : 0;
}

function expectContiguous(plan: MixPlan) {
  plan.entries.forEach((entry, i) => {
    const prev = plan.entries[i - 1];
    expect(entry.startSec).toBeCloseTo(prev ? endOf(prev) : 0, 6);
  });
}

describe('planMix — acceptance criteria', () => {
  it.each(SEEDS)('1. techno 125–132 for 60 min (seed %i)', (seed) => {
    const plan = planMix(
      specOf({ styles: 'techno', bpm: '125-132', duration: '60m' }, seed),
      catalog,
    );
    expectContiguous(plan);
    expect(Math.abs(sessionEnd(plan) - 3600)).toBeLessThanOrEqual(90);
    expect(plan.relaxations).toEqual([]);
    for (const [i, e] of plan.entries.entries()) {
      expect(e.effectiveBpm).toBeGreaterThanOrEqual(125);
      expect(e.effectiveBpm).toBeLessThanOrEqual(132);
      expect(e.track.styles).toContain('techno');
      const prev = plan.entries[i - 1];
      if (prev)
        expect(
          Math.abs(e.effectiveBpm - prev.effectiveBpm) / prev.effectiveBpm,
        ).toBeLessThanOrEqual(0.03);
      const window = plan.entries.slice(Math.max(0, i - 4), i).flatMap((p) => p.track.artists);
      expect(window).not.toContain(e.track.artists[0]);
    }
    expect(new Set(plan.entries.map((e) => e.track.id)).size).toBe(plan.entries.length);
  });

  const segmented = { styles: 'house, nu disco', plan: '10m@118, 20m@122, 15m@124>128, 5m@120' };

  it.each(SEEDS)('2. segments land within ±90 s and the ramp rises (seed %i)', (seed) => {
    const plan = planMix(specOf(segmented, seed), catalog);
    expectContiguous(plan);
    expect(plan.segments.map((s) => s.requestedEndSec)).toEqual([600, 1800, 2700, 3000]);
    for (const s of plan.segments)
      expect(Math.abs(s.actualEndSec - s.requestedEndSec)).toBeLessThanOrEqual(90);
    const ramp = plan.entries.filter((e) => e.segmentIndex === 2).map((e) => e.effectiveBpm);
    expect(ramp.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < ramp.length; i++)
      expect(ramp[i]).toBeGreaterThanOrEqual((ramp[i - 1] as number) - 0.5);
    expect((ramp.at(-1) as number) - (ramp[0] as number)).toBeGreaterThan(0);
    expect(plan.warnings.filter((w) => w.code === 'boundary-off')).toEqual([]);
  });

  it.each(SEEDS)('3. with --trim 45s boundaries land within ±10 s (seed %i)', (seed) => {
    const plan = planMix(specOf({ ...segmented, trim: '45s' }, seed), catalog);
    expectContiguous(plan);
    for (const s of plan.segments)
      expect(Math.abs(s.actualEndSec - s.requestedEndSec)).toBeLessThanOrEqual(10);
    for (const e of plan.entries) {
      expect(e.cueInSec).toBe(0);
      expect(e.track.durationSec - e.cueOutSec).toBeLessThanOrEqual(45);
      expect(e.cueOutSec).toBeGreaterThan(0);
    }
  });

  it('4. drum and bass hears half-tempo reports at double time', () => {
    const plans = SEEDS.map((seed) =>
      planMix(specOf({ styles: 'drum and bass', bpm: '170-176' }, seed), catalog),
    );
    for (const plan of plans) {
      for (const e of plan.entries) {
        expect(e.effectiveBpm).toBeGreaterThanOrEqual(170);
        expect(e.effectiveBpm).toBeLessThanOrEqual(176);
        expect(e.effectiveBpm).toBe((e.track.bpm?.bpm ?? 0) * e.tempoFactor);
      }
    }
    const doubled = plans.flatMap((p) => p.entries).filter((e) => e.tempoFactor === 2);
    expect(doubled.length).toBeGreaterThan(0);
    expect(doubled.every((e) => (e.track.bpm?.bpm ?? 0) < 90)).toBe(true);
  });

  it('4b. a track reported at 87 BPM plays as 174', () => {
    const track: CandidateTrack = {
      id: 'half',
      provider: 'synthetic',
      uri: 'synthetic:track:half',
      title: 'Half Time',
      artists: ['Solo'],
      durationSec: 300,
      styles: ['drum and bass'],
      bpm: { bpm: 87, source: 'synthetic', confidence: 1, resolvedAt: '2026-01-01T00:00:00Z' },
    };
    const plan = planMix(specOf({ styles: 'drum and bass', bpm: '170-176', duration: '5m' }), [
      track,
    ]);
    expect(plan.entries[0]).toMatchObject({ effectiveBpm: 174, tempoFactor: 2 });
  });

  it('3b. keeps tracks that set up the next boundary when a segment style is scarce', () => {
    // Regression: children used to be pruned by local cost only, dropping the neighbour-style
    // tracks whose durations were the only way to land the boundary.
    const input: SessionInput = {
      styles: 'house, nu disco',
      plan: [
        { duration: '10m', bpm: 118 },
        { duration: '15m', bpm: '124>128', styles: 'deep house' },
      ],
      trim: '45s',
    };
    const plan = planMix(specOf(input), catalog);
    for (const s of plan.segments)
      expect(Math.abs(s.actualEndSec - s.requestedEndSec)).toBeLessThanOrEqual(10);
    expect(plan.warnings.filter((w) => w.code === 'boundary-off')).toEqual([]);
  });

  it('5. refuses an invalid spec', () => {
    expect(() => planMix(specOf({ bpm: '120-128', plan: '10m@140' }), catalog)).toThrow(/tramo 1/);
  });

  it('6. relaxes step by step when a style is scarce', () => {
    const plan = planMix(specOf({ styles: 'vallenato', plan: '20m@150' }), catalog);
    expect(plan.entries.length).toBeGreaterThan(0);
    expect(plan.relaxations.length).toBeGreaterThan(0);
    expect(plan.warnings.filter((w) => w.code === 'relaxed')).toHaveLength(plan.relaxations.length);
    expect(plan.relaxations[0]).toBe('tolerance-5');
  });

  it('6b. returns a partial plan when nothing fits, without throwing', () => {
    const plan = planMix(specOf({ styles: 'salsa', plan: '20m@180' }), catalog);
    expect(plan.entries).toEqual([]);
    expect(plan.warnings.map((w) => w.code)).toContain('incomplete');
  });

  it('7. same input and seed give the same plan; another seed gives another', () => {
    const spec = specOf(segmented, 7);
    expect(planMix(spec, catalog)).toEqual(planMix(spec, catalog));
    const ids = (p: MixPlan) => p.entries.map((e) => e.track.id);
    expect(ids(planMix({ ...spec, seed: 8 }, catalog))).not.toEqual(ids(planMix(spec, catalog)));
  });

  it('8. replans from minute 20 with 400 candidates in under a second', () => {
    const pool = generateSyntheticCatalog({
      seed: 3,
      styles: { techno: { count: 400, bpm: [124, 140], durationSec: [300, 480], artists: 80 } },
    });
    const spec = specOf({ styles: 'techno', bpm: '125-135', duration: '90m' });
    const original = planMix(spec, pool);
    const started = Date.now();
    const replanned = replanMix(spec, pool, original, 1200, {
      excludeIds: [original.entries.at(-1)?.track.id ?? ''],
    });
    expect(Date.now() - started).toBeLessThan(1000);

    const kept = original.entries.filter((e) => e.startSec < 1200);
    expect(replanned.entries.slice(0, kept.length)).toEqual(kept);
    expectContiguous(replanned);
    expect(Math.abs(sessionEnd(replanned) - 5400)).toBeLessThanOrEqual(90);
  });
});

describe('planMix — other behaviour', () => {
  it('never uses excluded tracks', () => {
    const spec = specOf({ styles: 'techno', bpm: '125-132', duration: '60m' });
    const first = planMix(spec, catalog);
    const banned = first.entries.map((e) => e.track.id);
    const second = planMix(spec, catalog, { excludeIds: banned });
    expect(second.entries.some((e) => banned.includes(e.track.id))).toBe(false);
  });

  it('leaves out tracks without BPM and says so', () => {
    const noBpm = { ...(catalog[0] as CandidateTrack), id: 'nobpm' };
    delete noBpm.bpm;
    const plan = planMix(specOf({ styles: 'techno', duration: '30m' }), [...catalog, noBpm]);
    expect(plan.warnings).toContainEqual({
      code: 'missing-bpm',
      message: '1 pista sin BPM conocido se ha dejado fuera.',
    });
  });

  it('honours per-segment styles', () => {
    const plan = planMix(specOf({ plan: '20m@120[deep house], 20m@128[techno]' }), catalog);
    for (const e of plan.entries) {
      expect(e.track.styles).toContain(e.segmentIndex === 0 ? 'deep house' : 'techno');
    }
  });

  it('keeps native tempo with --no-halftime', () => {
    const plan = planMix(
      specOf({ styles: 'drum and bass', bpm: '170-176', halftime: false }),
      catalog,
    );
    expect(plan.entries.every((e) => e.tempoFactor === 1)).toBe(true);
  });

  it('plans continuous sessions over the horizon', () => {
    const plan = planMix(specOf({ styles: 'techno', duration: 'inf' }), catalog, {
      horizonSec: 1800,
    });
    expect(plan).toMatchObject({ infinite: true, durationSec: 1800 });
    expect(plan.warnings.map((w) => w.code)).toContain('horizon');
    expect(Math.abs(sessionEnd(plan) - 1800)).toBeLessThanOrEqual(90);
  });

  it('follows a styles-only session around the pool tempo', () => {
    const plan = planMix(specOf({ styles: 'reggaeton', duration: '30m' }), catalog);
    expect(plan.entries.length).toBeGreaterThan(5);
    for (const e of plan.entries) {
      expect(e.track.styles).toContain('reggaeton');
      expect(e.effectiveBpm).toBeGreaterThanOrEqual(85);
      expect(e.effectiveBpm).toBeLessThanOrEqual(103);
    }
  });
});

describe('planMix — playlists and unknown genres', () => {
  const track = (
    id: string,
    bpm: number,
    change: Partial<CandidateTrack> = {},
  ): CandidateTrack => ({
    id,
    provider: 'local',
    uri: id,
    title: id,
    artists: [id],
    durationSec: 300,
    styles: ['techno'],
    bpm: { bpm, source: 'tags', confidence: 0.9, resolvedAt: '2026-12-27T00:00:00.000Z' },
    ...change,
  });
  const many = (prefix: string, count: number, bpm: number, change?: Partial<CandidateTrack>) =>
    Array.from({ length: count }, (_, i) => track(`${prefix}${i}`, bpm + (i % 4) / 2, change));

  it('never leaves a track out for lack of a genre', () => {
    const spec = specOf({ styles: 'techno', bpm: '125-132', duration: '30m' });
    const unknown = many('x', 10, 128, { styles: ['varios 2020'], genreUnknown: true });
    expect(planMix(spec, unknown).entries.length).toBeGreaterThan(4);
    expect(planMix(spec, many('y', 10, 128, { styles: [] })).entries.length).toBeGreaterThan(4);
    expect(planMix(spec, many('z', 10, 128, { styles: ['salsa'] })).entries).toEqual([]);
  });

  it('plays the playlist, at its own tempo, and stand-ins only when it runs out', () => {
    const own = many('own', 6, 100, { styles: ['salsa'] });
    const rest = many('rest', 40, 100, { fallback: true });
    const spec: SessionSpec = { ...specOf({ duration: '60m', styles: 'x' }), styles: [] };
    const plan = planMix({ ...spec, playlist: true }, [...rest, ...own]);
    const ids = plan.entries.map((e) => e.track.id);
    expect(ids.filter((id) => id.startsWith('own'))).toHaveLength(6);
    expect(ids.length).toBeGreaterThan(10);
    expect(ids.slice(0, 6).every((id) => id.startsWith('own'))).toBe(true);
  });

  it('repeats an artist of the playlist rather than bringing in stand-ins', () => {
    const spec = { ...specOf({ duration: '20m', styles: 'x' }), styles: [], playlist: true };
    const pool = [
      ...many('own', 6, 100, { artists: ['La Misma'] }),
      ...many('rest', 20, 100, { fallback: true }),
    ];
    const ids = planMix(spec, pool).entries.map((e) => e.track.id);
    expect(ids.length).toBeGreaterThan(3);
    expect(ids.every((id) => id.startsWith('own'))).toBe(true);
  });

  it('holds stand-ins, not the playlist, to the BPM range', () => {
    const spec = specOf({ bpm: '125-132', duration: '20m' });
    const pool = [...many('own', 6, 122), ...many('rest', 10, 122, { fallback: true })];
    const plan = planMix({ ...spec, playlist: true }, pool);
    expect(plan.entries.length).toBeGreaterThan(0);
    expect(plan.entries.every((e) => e.track.id.startsWith('own'))).toBe(true);
    expect(planMix(spec, pool).entries).toEqual([]);
  });
});
