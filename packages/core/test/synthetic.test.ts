import { describe, expect, it } from 'vitest';
import { boundaryErrorEstimator } from '../src/planner/estimator';
import { generateSyntheticCatalog, SYNTHETIC_STYLES } from '../src/index';

describe('generateSyntheticCatalog', () => {
  const catalog = generateSyntheticCatalog();

  it('has about 500 unique tracks, all with BPM', () => {
    expect(catalog).toHaveLength(500);
    expect(new Set(catalog.map((t) => t.id)).size).toBe(500);
    expect(catalog.every((t) => t.bpm?.source === 'synthetic' && t.durationSec > 0)).toBe(true);
  });

  it('is deterministic and seed-dependent', () => {
    expect(generateSyntheticCatalog()).toEqual(catalog);
    expect(generateSyntheticCatalog({ seed: 2 })).not.toEqual(catalog);
  });

  it('stays inside each style definition', () => {
    for (const [style, def] of Object.entries(SYNTHETIC_STYLES)) {
      const tracks = catalog.filter((t) => t.styles[0] === style);
      expect(tracks).toHaveLength(def.count);
      for (const t of tracks) {
        const bpm = t.bpm?.bpm ?? 0;
        const actual = bpm < def.bpm[0] ? bpm * 2 : bpm;
        expect(actual).toBeGreaterThanOrEqual(def.bpm[0]);
        expect(actual).toBeLessThanOrEqual(def.bpm[1]);
        expect(t.durationSec).toBeGreaterThanOrEqual(def.durationSec[0]);
        expect(t.durationSec).toBeLessThanOrEqual(def.durationSec[1]);
      }
    }
  });

  it('reports some drum and bass tracks at half tempo', () => {
    const half = catalog.filter((t) => t.styles[0] === 'drum and bass' && (t.bpm?.bpm ?? 0) < 100);
    expect(half.length).toBeGreaterThan(5);
  });
});

describe('boundaryErrorEstimator', () => {
  it('finds exact fills and optimistic crossings', () => {
    const estimate = boundaryErrorEstimator([300, 420], 3600, 0);
    expect(estimate(0)).toBe(0);
    expect(estimate(720)).toBe(0); // 300 + 420
    expect(estimate(100)).toBe(100); // nothing fits: end the segment now
    expect(estimate(200)).toBe(100); // a 300 s track crosses with its midpoint before the boundary
  });

  it('accounts for trimming', () => {
    expect(boundaryErrorEstimator([300], 3600, 45)(200)).toBe(55);
  });

  it('falls back to the gap without durations', () => {
    expect(boundaryErrorEstimator([], 600, 0)(300)).toBe(300);
  });
});
