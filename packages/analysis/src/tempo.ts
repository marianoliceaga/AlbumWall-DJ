import type { OnsetEnvelope } from './onset';

export interface TempoOptions {
  minBpm?: number;
  maxBpm?: number;
  /** Centre of the tempo preference (log-normal, about an octave wide): breaks ×2/×½ ties. */
  preferredBpm?: number;
}

export interface TempoResult {
  bpm: number;
  /** Time of a beat near the middle of the analyzed samples (relative to their start). */
  beatSec: number;
  /** The same beat grid reduced to its first beat at or after 0. */
  firstBeatSec: number;
  /** How clearly the beats stand out, 0..1. */
  confidence: number;
}

function at(values: Float64Array, x: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const a = values[i] ?? 0;
  const b = values[i + 1] ?? 0;
  return a + (b - a) * f;
}

/** Mean onset strength at each phase (step 0.5 frames) of a beat period given in frames. */
function combScores(values: Float64Array, period: number): Float64Array {
  const scores = new Float64Array(Math.ceil(period * 2));
  for (let p = 0; p < scores.length; p++) {
    let sum = 0;
    let n = 0;
    for (let x = p / 2; x < values.length - 1; x += period) {
      sum += at(values, x);
      n++;
    }
    scores[p] = n > 0 ? sum / n : 0;
  }
  return scores;
}

function best(scores: Float64Array): { index: number; score: number; mean: number } {
  let index = 0;
  let total = 0;
  for (let i = 0; i < scores.length; i++) {
    total += scores[i] as number;
    if ((scores[i] as number) > (scores[index] as number)) index = i;
  }
  return { index, score: scores[index] ?? 0, mean: total / Math.max(1, scores.length) };
}

/** Spreads each attack over its neighbouring frames, so that fractional periods are measured well. */
function smooth(values: Float64Array): Float64Array {
  const kernel = [1, Math.exp(-0.5), Math.exp(-2), Math.exp(-4.5)];
  const total =
    2 * (kernel[1] as number) + 2 * (kernel[2] as number) + 2 * (kernel[3] as number) + 1;
  return values.map((v, i) => {
    let sum = v;
    for (let k = 1; k < kernel.length; k++)
      sum += (kernel[k] as number) * ((values[i - k] ?? 0) + (values[i + k] ?? 0));
    return sum / total;
  });
}

/** Strength of one frequency in the envelope (Goertzel), exact also for fractional periods. */
function strengthAt(values: Float64Array, fps: number, hz: number): number {
  const coeff = 2 * Math.cos((2 * Math.PI * hz) / fps);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < values.length; i++) {
    const s = (values[i] as number) + coeff * s1 - s2;
    s2 = s1;
    s1 = s;
  }
  return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2)) / values.length;
}

/**
 * How much the attacks repeat at a tempo: a beat puts energy at its frequency and its multiples,
 * and summing these (weighted 1/k) makes the true tempo beat its half and its double.
 */
function periodicity(values: Float64Array, fps: number, bpm: number): number {
  let sum = 0;
  for (let k = 1; k <= 4; k++) sum += strengthAt(values, fps, (bpm / 60) * k) / k;
  return sum;
}

/**
 * Steps of the search for the tempo region (finer the longer the audio, whose peak is sharper) and
 * for its exact value, in BPM.
 */
const MAX_COARSE_STEP = 0.1;
const COARSE_STEP_SEC = 20;
const FINE_STEP = 0.02;
const FINE_REACH = 0.6;
/** Most music made with a computer has a whole-number tempo: closer than this, it is that one. */
const SNAP_BPM = 0.03;

/**
 * Tempo and beat phase from an onset envelope: the periodicity of the attacks at every tempo (with
 * a soft preference around `preferredBpm`) picks the region, periodicity alone the exact value, and
 * a comb finds where the beats fall. Returns undefined for silence or no periodicity.
 */
export function estimateTempo(
  env: OnsetEnvelope,
  options: TempoOptions = {},
): TempoResult | undefined {
  const { minBpm = 70, maxBpm = 180, preferredBpm = 120 } = options;
  const { values, fps } = env;
  if (values.length < fps * 4 || !values.some((v) => v > 0)) return undefined;

  const smoothed = smooth(values);
  const step = Math.min(MAX_COARSE_STEP, (COARSE_STEP_SEC * fps) / values.length);
  let region = 0;
  let regionScore = 0;
  for (let bpm = minBpm; bpm <= maxBpm + 1e-9; bpm += step) {
    const octaves = Math.log2(bpm / preferredBpm) / 0.9;
    const score = periodicity(smoothed, fps, bpm) * Math.exp(-0.5 * octaves * octaves);
    if (score > regionScore) {
      regionScore = score;
      region = bpm;
    }
  }
  if (region === 0) return undefined;

  const steps = Math.round((2 * FINE_REACH) / FINE_STEP);
  const fine = Float64Array.from({ length: steps + 1 }, (_, i) =>
    periodicity(smoothed, fps, region - FINE_REACH + i * FINE_STEP),
  );
  const peak = best(fine).index;
  let bpm = region - FINE_REACH + peak * FINE_STEP;
  if (peak > 0 && peak < steps) {
    // Parabola through the best step and its neighbours.
    const a = fine[peak - 1] as number;
    const b = fine[peak] as number;
    const c = fine[peak + 1] as number;
    const denom = a - 2 * b + c;
    if (denom < 0) bpm += FINE_STEP * Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom));
  }
  if (Math.abs(bpm - Math.round(bpm)) < SNAP_BPM) bpm = Math.round(bpm);
  bpm = Math.round(bpm * 100) / 100;
  const period = (60 * fps) / bpm;

  // The strongest attacks give the phase. Whether they are beats or off-beats cannot be told
  // reliably from onsets alone (rolling bass lines and hi-hats hit every half beat); beatPattern and
  // alignPatterns settle that between two tracks when mixing them.
  const full = combScores(values, period);
  const fullBest = best(full);
  const phase = fullBest.index / 2;

  const periodSec = 60 / bpm;
  const firstSec = env.offsetSec + phase / fps;
  const middle = values.length / fps / 2;
  const beatSec = firstSec + Math.round((middle - firstSec) / periodSec) * periodSec;
  const firstBeatSec = ((firstSec % periodSec) + periodSec) % periodSec;
  const confidence =
    fullBest.score > 0
      ? Math.min(1, Math.max(0, (fullBest.score - fullBest.mean) / fullBest.score))
      : 0;
  return { bpm, beatSec, firstBeatSec, confidence };
}
