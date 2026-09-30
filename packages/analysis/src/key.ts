import { camelotFromPitchClass, type CamelotKey } from '@batidj/core';
import { stft } from './fft';

// Krumhansl–Kessler key profiles (C major / C minor), index = semitones above the tonic.
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

const FRAME = 8192;
const HOP = 4096;
const MIN_FREQ = 65; // C2
const MAX_FREQ = 2100; // C7

export interface KeyResult {
  key: CamelotKey;
  /** Pitch class of the tonic (0 = C). */
  tonic: number;
  minor: boolean;
  /** Margin over the runner-up key, 0..1. */
  confidence: number;
}

function correlation(a: readonly number[], b: readonly number[]): number {
  const n = a.length;
  const ma = a.reduce((s, v) => s + v, 0) / n;
  const mb = b.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const x = (a[i] as number) - ma;
    const y = (b[i] as number) - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

/** Twelve pitch-class energies summed over the whole signal. */
export function chroma(samples: Float32Array, rate: number): number[] {
  const bins: { pc: number; weight: number; k: number }[] = [];
  for (let k = 1; k <= FRAME / 2; k++) {
    const f = (k * rate) / FRAME;
    if (f < MIN_FREQ || f > MAX_FREQ) continue;
    const midi = 69 + 12 * Math.log2(f / 440);
    const nearest = Math.round(midi);
    const weight = Math.max(0, 1 - 2 * Math.abs(midi - nearest));
    if (weight > 0) bins.push({ pc: ((nearest % 12) + 12) % 12, weight, k });
  }
  const out = new Array<number>(12).fill(0);
  stft(samples, FRAME, HOP, (_, mags) => {
    for (const { pc, weight, k } of bins)
      out[pc] = (out[pc] as number) + weight * (mags[k] as number);
  });
  return out;
}

/** Most likely key by correlating the chroma with the 24 rotated key profiles. */
export function estimateKey(samples: Float32Array, rate: number): KeyResult | undefined {
  if (samples.length < FRAME) return undefined;
  const c = chroma(samples, rate);
  if (c.every((v) => v === 0)) return undefined;
  const candidates: { tonic: number; minor: boolean; r: number }[] = [];
  for (let tonic = 0; tonic < 12; tonic++) {
    const rotated = c.map((_, i) => c[(i + tonic) % 12] as number);
    candidates.push({ tonic, minor: false, r: correlation(rotated, MAJOR) });
    candidates.push({ tonic, minor: true, r: correlation(rotated, MINOR) });
  }
  candidates.sort((a, b) => b.r - a.r);
  const [best, second] = candidates as [(typeof candidates)[number], (typeof candidates)[number]];
  return {
    key: camelotFromPitchClass(best.tonic, best.minor),
    tonic: best.tonic,
    minor: best.minor,
    confidence: Math.min(1, Math.max(0, (best.r - second.r) / 0.2)),
  };
}
