import { describe, expect, it } from 'vitest';
import {
  applyOverrides,
  entrySlotEnd,
  extendPlan,
  generateSyntheticCatalog,
  parseSessionInput,
  planMix,
  replanAfter,
  swapEntry,
  type CandidateTrack,
  type MixPlan,
  type SessionInput,
  type SessionSpec,
} from '../src/index';

const catalog = generateSyntheticCatalog();

function specOf(input: SessionInput, seed = 42): SessionSpec {
  const parsed = parseSessionInput(input, { seed });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  return parsed.value;
}

const ids = (plan: MixPlan) => plan.entries.map((e) => e.track.id);

function expectContiguous(plan: MixPlan) {
  plan.entries.forEach((entry, i) => {
    const prev = plan.entries[i - 1];
    expect(entry.startSec).toBeCloseTo(prev ? entrySlotEnd(prev, plan.crossfadeSec) : 0, 6);
  });
}

const segmented = {
  styles: 'house, nu disco',
  plan: '10m@118, 20m@122, 15m@124>128, 5m@120',
  crossfade: '8s',
};

describe('replanAfter', () => {
  it('keeps played entries and pinned ones, and drops vetoed tracks', () => {
    const spec = specOf(segmented);
    const original = planMix(spec, catalog);
    const pinnedIndex = 6;
    const pinnedEntry = original.entries[pinnedIndex];
    if (!pinnedEntry) throw new Error('plan too short');
    const withPin: MixPlan = {
      ...original,
      entries: original.entries.map((e, i) => (i === pinnedIndex ? { ...e, pinned: true } : e)),
    };
    const vetoed = original.entries[3]?.track.id as string;

    const replanned = replanAfter(spec, catalog, withPin, 1, { excludeIds: [vetoed] });
    expect(ids(replanned).slice(0, 2)).toEqual(ids(original).slice(0, 2));
    expect(ids(replanned)).not.toContain(vetoed);
    const kept = replanned.entries.find((e) => e.track.id === pinnedEntry.track.id);
    expect(kept?.pinned).toBe(true);
    expect(Math.abs((kept?.startSec ?? 0) - pinnedEntry.startSec)).toBeLessThan(240);
    expect(new Set(ids(replanned)).size).toBe(replanned.entries.length);
    expectContiguous(replanned);
    for (const s of replanned.segments)
      expect(Math.abs(s.actualEndSec - s.requestedEndSec)).toBeLessThanOrEqual(90);
  });

  it('applies a changed spec to what has not played yet', () => {
    const spec = specOf(segmented);
    const original = planMix(spec, catalog);
    const changed = specOf({ ...segmented, plan: '10m@118, 20m@126, 20m@128' });
    const replanned = replanAfter(changed, catalog, original, 1);
    expect(ids(replanned).slice(0, 2)).toEqual(ids(original).slice(0, 2));
    expect(replanned.durationSec).toBe(3000);
    const late = replanned.entries.filter((e) => e.startSec > 1900);
    expect(late.length).toBeGreaterThan(0);
    for (const e of late) expect(e.effectiveBpm).toBeGreaterThan(123);
  });

  it('replans everything but the pins when nothing has played', () => {
    const spec = specOf(segmented);
    const original = planMix(spec, catalog);
    const pinned = {
      ...original,
      entries: original.entries.map((e, i) => ({ ...e, pinned: i === 0 })),
    };
    const replanned = replanAfter({ ...spec, seed: 7 }, catalog, pinned, -1);
    expect(replanned.entries[0]?.track.id).toBe(original.entries[0]?.track.id);
    expect(ids(replanned).slice(1)).not.toEqual(ids(original).slice(1));
  });
});

describe('swapEntry', () => {
  it('replaces one upcoming track with a similar one and keeps the rest', () => {
    const spec = specOf({ styles: 'techno', bpm: '125-132', duration: '45m', crossfade: '8s' });
    const original = planMix(spec, catalog);
    const index = 4;
    const target = original.entries[index];
    if (!target) throw new Error('plan too short');
    const swapped = swapEntry(spec, catalog, original, index, 1);

    expect(ids(swapped)).not.toContain(target.track.id);
    const others = ids(original).filter((_, i) => i !== index);
    expect(ids(swapped).filter((id) => others.includes(id))).toEqual(others);
    const replacement = swapped.entries.filter((e) => !ids(original).includes(e.track.id));
    expect(replacement.length).toBeGreaterThanOrEqual(1);
    for (const e of replacement) {
      expect(Math.abs(e.effectiveBpm - target.effectiveBpm) / target.effectiveBpm).toBeLessThan(
        0.05,
      );
    }
    expectContiguous(swapped);
  });

  it('refuses to swap what has already played', () => {
    const spec = specOf({ styles: 'techno', bpm: '125-132', duration: '30m' });
    const original = planMix(spec, catalog);
    expect(swapEntry(spec, catalog, original, 1, 2)).toBe(original);
  });
});

describe('extendPlan', () => {
  it('plans a continuous session further without touching what is planned', () => {
    const spec = specOf({ styles: 'techno', duration: 'inf', crossfade: '8s' });
    const first = planMix(spec, catalog, { horizonSec: 1800 });
    const extended = extendPlan(spec, catalog, first, 1800);
    expect(extended.durationSec).toBe(3600);
    expect(ids(extended).slice(0, first.entries.length)).toEqual(ids(first));
    expect(extended.entries.length).toBeGreaterThan(first.entries.length);
    const last = extended.entries.at(-1);
    expect(Math.abs((last ? entrySlotEnd(last, 8) : 0) - 3600)).toBeLessThanOrEqual(90);
  });
});

describe('applyOverrides', () => {
  it('replaces BPM with manual values and makes tracks without BPM usable', () => {
    const noBpm: CandidateTrack = { ...(catalog[0] as CandidateTrack), id: 'x' };
    delete noBpm.bpm;
    const [a, b, c] = applyOverrides(
      [catalog[0] as CandidateTrack, noBpm, catalog[1] as CandidateTrack],
      { [catalog[0]?.id as string]: { bpm: 131 }, x: { bpm: 128, key: '8A' } },
      '2026-10-01T00:00:00.000Z',
    );
    expect(a?.bpm).toMatchObject({ bpm: 131, source: 'manual', confidence: 1 });
    expect(a?.bpm?.key).toBe(catalog[0]?.bpm?.key);
    expect(b?.bpm).toEqual({
      bpm: 128,
      key: '8A',
      source: 'manual',
      confidence: 1,
      resolvedAt: '2026-10-01T00:00:00.000Z',
    });
    expect(c).toBe(catalog[1]);
  });
});
