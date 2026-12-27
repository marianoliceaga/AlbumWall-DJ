import { describe, expect, it } from 'vitest';
import { analyzeStructure } from '../src/index';
import { arrangement, drums, RATE } from './synth';

const BPM = 128;
const bar = 240 / BPM;
const LEAD = 0.4;
const at = (bars: number) => LEAD + bars * bar;

/** Intro, groove, breakdown, build-up, drop and outro. */
const track = arrangement(
  [
    { bars: 8, low: 0, high: [0.35, 0.35] },
    { bars: 24, low: 0.8, high: [0.9, 0.9] },
    { bars: 16, low: 0, high: [0.3, 0.3] },
    { bars: 8, low: 0, high: [0.4, 1.2] },
    { bars: 24, low: 0.9, high: [1, 1] },
    { bars: 16, low: 0, high: [0.3, 0.3] },
  ],
  BPM,
  LEAD,
);

describe('analyzeStructure', () => {
  const result = analyzeStructure([track], RATE, { bpm: BPM });

  it('counts the bars from their first beat', () => {
    expect(result.bars?.bpm).toBe(BPM);
    const off = ((result.bars?.downbeatSec ?? 0) - LEAD) / bar;
    expect(Math.abs(off - Math.round(off)) * bar).toBeLessThan(0.03);
  });

  it('finds the phrases where the arrangement changes', () => {
    const starts = result.phrases.map((p) => p.startSec);
    for (const bars of [8, 32, 48, 56, 80])
      expect(Math.min(...starts.map((s) => Math.abs(s - at(bars))))).toBeLessThan(0.05);
    const kindAt = (bars: number) => result.phrases.findLast((p) => p.startSec <= at(bars))?.kind;
    expect(kindAt(2)).toBe('intro');
    expect(kindAt(36)).toBe('break');
    expect(kindAt(52)).toBe('build');
    expect(kindAt(60)).toBe('drop');
    expect(kindAt(90)).toBe('outro');
  });

  it('lands the first drop on the first full kick after the quiet intro', () => {
    expect(Math.abs((result.dropSec ?? 0) - at(8))).toBeLessThan(0.05);
    // From the middle of the first groove on, it is the one after the breakdown.
    const later = analyzeStructure([track], RATE, { bpm: BPM, fromSec: at(20), toSec: at(96) });
    expect(Math.abs((later.dropSec ?? 0) - at(56))).toBeLessThan(0.05);
  });

  it('has no drop in a track at full weight from the start, nor phrases in a short one', () => {
    const steady = analyzeStructure([drums({ bpm: BPM, seconds: 60 })], RATE);
    expect(steady.dropSec).toBeUndefined();
    expect(analyzeStructure([drums({ bpm: BPM, seconds: 20 })], RATE).phrases).toEqual([]);
    expect(analyzeStructure([new Float32Array(RATE * 60)], RATE)).toEqual({ phrases: [] });
  });
});
