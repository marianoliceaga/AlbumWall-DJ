import { describe, expect, it } from 'vitest';
import {
  alignedStart,
  gridCovers,
  matchBeats,
  phaseErrorSec,
  wrapBeats,
  type BeatGrid,
} from '../src/player/beats';

const grid = (bpm: number, beatSec: number, extra: Partial<BeatGrid> = {}): BeatGrid => ({
  bpm,
  beatSec,
  fromSec: 0,
  toSec: 60,
  ...extra,
});

/** A pattern with bass on the beat and highs on the off-beat (or the other way round). */
function pattern(offbeat: boolean): number[] {
  const band = (step: number) => Array.from({ length: 16 }, (_, i) => (i === step ? 1 : 0));
  return offbeat ? [...band(8), ...band(8), ...band(0)] : [...band(0), ...band(0), ...band(8)];
}

describe('beat math', () => {
  it('wraps phases to half a beat either way', () => {
    expect(wrapBeats(0.25)).toBeCloseTo(0.25);
    expect(wrapBeats(0.75)).toBeCloseTo(-0.25);
    expect(wrapBeats(-1.1)).toBeCloseTo(-0.1);
    expect(wrapBeats(0.5)).toBeCloseTo(-0.5);
  });

  it('trusts a grid a little beyond where it was measured', () => {
    const g = grid(120, 0, { fromSec: 100, toSec: 130 });
    expect(gridCovers(g, 95)).toBe(true);
    expect(gridCovers(g, 139)).toBe(true);
    expect(gridCovers(g, 80)).toBe(false);
  });

  it('matches tempo within ±8 %, allowing half and double time', () => {
    expect(matchBeats(grid(128, 0), 1, grid(125, 0))?.rate).toBeCloseTo(1.024);
    expect(matchBeats(grid(128, 0), 1.02, grid(128, 0))?.rate).toBeCloseTo(1.02);
    const half = matchBeats(grid(174, 0), 1, grid(87, 0.3));
    expect(half?.rate).toBeCloseTo(1);
    expect(half?.periodSec).toBeCloseTo(60 / 174);
    expect(matchBeats(grid(85, 0), 1, grid(172, 0))?.periodSec).toBeCloseTo(60 / 86);
    expect(matchBeats(grid(128, 0), 1, grid(110, 0))).toBeUndefined();
  });

  it('moves the incoming grid half a beat when its pattern says it sat on off-beats', () => {
    const out = grid(128, 0, { pattern: pattern(false) });
    const same = matchBeats(out, 1, grid(128, 1, { pattern: pattern(false) }));
    expect(same?.anchorSec).toBeCloseTo(1);
    const flipped = matchBeats(out, 1, grid(128, 1, { pattern: pattern(true) }));
    expect(flipped?.anchorSec).toBeCloseTo(1 + 60 / 128 / 2);
  });

  it('measures how far the incoming beats are ahead, in wall-clock seconds', () => {
    const out = grid(120, 0.1);
    const match = matchBeats(out, 1, grid(120, 0.2)) as NonNullable<ReturnType<typeof matchBeats>>;
    expect(phaseErrorSec(out, 1, 10.1, match, 5.2)).toBeCloseTo(0);
    expect(phaseErrorSec(out, 1, 10.1, match, 5.25)).toBeCloseTo(0.05);
    expect(phaseErrorSec(out, 1, 10.1, match, 5.15)).toBeCloseTo(-0.05);
    expect(phaseErrorSec(out, 2, 10.1, match, 5.25)).toBeCloseTo(0.025);
  });

  it('finds the first in-phase start after the cue point', () => {
    const out = grid(128, 0.21);
    const match = matchBeats(out, 1, grid(125, 0.37)) as NonNullable<ReturnType<typeof matchBeats>>;
    const outPosition = 187.3;
    const start = alignedStart(out, outPosition, match, 12);
    expect(start).toBeGreaterThanOrEqual(12);
    expect(start - 12).toBeLessThan(match.periodSec);
    expect(phaseErrorSec(out, 1, outPosition, match, start)).toBeCloseTo(0, 6);
  });
});
