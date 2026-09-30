import type { OnsetEnvelope } from './onset';

/** Steps per beat in a rhythm pattern. */
export const PATTERN_STEPS = 16;

/**
 * Average attack strength per band at each sixteenth of a beat, over every beat of the envelope:
 * a compact fingerprint of where kicks, claps and hi-hats fall relative to the beat grid. Three
 * bands × 16 steps, each band scaled to sum 1.
 */
export function beatPattern(env: OnsetEnvelope, bpm: number, beatSec: number): number[] {
  const period = (60 / bpm) * env.fps;
  const first = (beatSec - env.offsetSec) * env.fps;
  const start = first - Math.floor(first / period) * period;
  const out: number[] = [];
  for (const band of env.bands) {
    const sums = new Array<number>(PATTERN_STEPS).fill(0);
    let beats = 0;
    for (let beat = start; beat + period < band.length; beat += period, beats++) {
      for (let s = 0; s < PATTERN_STEPS; s++) {
        const x = beat + (s * period) / PATTERN_STEPS;
        const i = Math.floor(x);
        const f = x - i;
        sums[s] = (sums[s] as number) + (band[i] ?? 0) * (1 - f) + (band[i + 1] ?? 0) * f;
      }
    }
    const total = sums.reduce((a, b) => a + b, 0);
    out.push(...sums.map((v) => (total > 0 ? v / total : 0)));
  }
  return out;
}

function band(pattern: readonly number[], b: number): number[] {
  return pattern.slice(b * PATTERN_STEPS, (b + 1) * PATTERN_STEPS);
}

function similarity(a: readonly number[], b: readonly number[], shift: number): number {
  let sum = 0;
  for (let i = 0; i < PATTERN_STEPS; i++)
    sum += (a[i] as number) * (b[(i + shift) % PATTERN_STEPS] as number);
  return sum;
}

/**
 * Whether track B's beat grid should move half a beat to line up with track A's: compares their
 * rhythm patterns band by band (kicks with kicks, hi-hats with hi-hats) at both offsets.
 * `margin` (0..1) says how clear the choice was.
 */
export function alignPatterns(
  a: readonly number[],
  b: readonly number[],
): { shiftBeats: 0 | 0.5; margin: number } {
  let straight = 0;
  let half = 0;
  for (let i = 0; i < 3; i++) {
    straight += similarity(band(a, i), band(b, i), 0);
    half += similarity(band(a, i), band(b, i), PATTERN_STEPS / 2);
  }
  const margin = Math.abs(straight - half) / Math.max(straight, half, 1e-9);
  return { shiftBeats: half > straight ? 0.5 : 0, margin };
}
