import { describe, expect, it } from 'vitest';
import { mixPoints } from '../src/index';
import { drums, RATE } from './synth';

/** Drums with `leadSec` of silence before and an outro that fades out over `fadeSec`, then silence. */
function track(leadSec: number, bodySec: number, fadeSec: number, tailSec: number): Float32Array {
  const body = drums({ bpm: 128, seconds: bodySec + fadeSec, noiseFloor: 0 });
  const out = new Float32Array(Math.round((leadSec + bodySec + fadeSec + tailSec) * RATE));
  const fadeStart = Math.round(bodySec * RATE);
  const fadeLength = Math.round(fadeSec * RATE);
  body.forEach((v, i) => {
    const gain = i < fadeStart ? 1 : Math.max(0, 1 - (i - fadeStart) / fadeLength);
    out[Math.round(leadSec * RATE) + i] = v * gain;
  });
  return out;
}

describe('mixPoints', () => {
  it('skips leading silence and ends before a long fade-out and trailing silence', () => {
    const points = mixPoints([track(3, 60, 20, 8)], RATE);
    expect(points?.inSec).toBeCloseTo(3, 0);
    // A linear fade reaches −12 dB (a quarter of the level) three quarters of the way through.
    expect(points?.outSec).toBeGreaterThan(3 + 60 + 20 * 0.6);
    expect(points?.outSec).toBeLessThan(3 + 60 + 20 * 0.85);
    // Loud at once, and sounding until the fade has almost reached silence (−30 dB).
    expect(points?.loudSec).toBeCloseTo(3, 0);
    expect(points?.endSec).toBeGreaterThan(3 + 60 + 20 * 0.9);
    expect(points?.endSec).toBeLessThan(3 + 60 + 20 + 0.6);
  });

  it('keeps the whole track when it plays at full level to the end', () => {
    const points = mixPoints([track(0, 60, 0, 0)], RATE);
    expect(points?.inSec).toBe(0);
    expect(points?.outSec).toBeGreaterThan(59);
    // A clean ending: the sound stops right where the track stops being loud.
    expect((points?.endSec ?? 0) - (points?.outSec ?? 0)).toBeLessThan(1);
  });

  it('is not fooled by a quiet intro or a short break', () => {
    const signal = track(0, 90, 0, 0);
    for (let i = 0; i < 10 * RATE; i++) signal[i] = (signal[i] as number) * 0.1; // −20 dB intro
    for (let i = 40 * RATE; i < 44 * RATE; i++) signal[i] = 0; // 4 s break
    const points = mixPoints([signal], RATE);
    expect(points?.inSec).toBe(0);
    expect(points?.loudSec).toBeCloseTo(10, 0);
    expect(points?.outSec).toBeGreaterThan(89);
  });

  it('gives nothing for silence or very short audio', () => {
    expect(mixPoints([new Float32Array(RATE * 60)], RATE)).toBeUndefined();
    expect(mixPoints([track(0, 10, 0, 0)], RATE)).toBeUndefined();
  });
});
