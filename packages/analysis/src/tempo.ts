import type { OnsetEnvelope } from './onset';

export interface TempoOptions {
  minBpm?: number;
  maxBpm?: number;
  /** Centre of the tempo preference (log-normal, one octave wide): breaks ×2/×½ ties. */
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

function autocorrelation(values: Float64Array, lag: number): number {
  let sum = 0;
  for (let i = 0; i + lag < values.length; i++)
    sum += (values[i] as number) * (values[i + lag] as number);
  return sum / Math.max(1, values.length - lag);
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

/** BPM on a grid from `from` to `to` whose comb gives the strongest beats. */
function refine(
  values: Float64Array,
  fps: number,
  from: number,
  to: number,
  step: number,
): { bpm: number; score: number } {
  let result = { bpm: from, score: -1 };
  for (let bpm = from; bpm <= to + 1e-9; bpm += step) {
    const { score } = best(combScores(values, (60 * fps) / bpm));
    if (score > result.score) result = { bpm, score };
  }
  return result;
}

/**
 * Tempo and beat phase from an onset envelope: autocorrelation (with a harmonic term and a soft
 * preference around 120 BPM) finds the beat period, then a comb over a fine BPM grid refines it
 * and finds where the beats fall. Returns undefined for silence or no periodicity.
 */
export function estimateTempo(
  env: OnsetEnvelope,
  options: TempoOptions = {},
): TempoResult | undefined {
  const { minBpm = 60, maxBpm = 200, preferredBpm = 120 } = options;
  const { values, fps } = env;
  if (values.length < fps * 4 || !values.some((v) => v > 0)) return undefined;

  const minLag = Math.max(1, Math.floor((60 * fps) / maxBpm));
  const maxLag = Math.min(Math.floor(values.length / 2), Math.ceil((60 * fps) / minBpm));
  const acf = new Float64Array(2 * maxLag + 2);
  for (let lag = minLag; lag <= Math.min(2 * maxLag + 1, values.length - 1); lag++)
    acf[lag] = autocorrelation(values, lag);

  let bestLag = 0;
  let bestScore = 0;
  const scores = new Float64Array(maxLag + 2);
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (60 * fps) / lag;
    const prior = Math.exp(-0.5 * Math.log2(bpm / preferredBpm) ** 2);
    const score = prior * ((acf[lag] as number) + 0.5 * at(acf, 2 * lag));
    scores[lag] = score;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }
  if (bestLag === 0) return undefined;
  // Parabolic interpolation around the best lag.
  const a = scores[bestLag - 1] ?? 0;
  const b = scores[bestLag] ?? 0;
  const c = scores[bestLag + 1] ?? 0;
  const denom = a - 2 * b + c;
  const refinedLag = denom !== 0 ? bestLag + (0.5 * (a - c)) / denom : bestLag;
  const coarse = (60 * fps) / refinedLag;

  // Two passes: 0.05 BPM over ±3 %, then 0.01 BPM around the winner.
  const rough = refine(values, fps, coarse * 0.97, coarse * 1.03, 0.05);
  const bpm = refine(values, fps, rough.bpm - 0.05, rough.bpm + 0.05, 0.01).bpm;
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
  return { bpm: Math.round(bpm * 100) / 100, beatSec, firstBeatSec, confidence };
}
