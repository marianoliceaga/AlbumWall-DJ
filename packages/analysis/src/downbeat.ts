import { zeroPhaseLowPass } from './bass';
import { stft } from './fft';
import type { OnsetEnvelope } from './onset';

const mod = (x: number, m: number) => ((x % m) + m) % m;

/** From the middle of a kick's energy rise to its start (calibrated with synthetic kicks). */
const KICK_LATENCY_SEC = 0.0095;

/** Sum over the neighbours of each value of a circular list, weighted by a bell of that radius. */
function smoothCircular(values: Float64Array, radius: number): Float64Array {
  const n = values.length;
  return values.map((_, i) => {
    let sum = 0;
    for (let k = -radius; k <= radius; k++)
      sum +=
        (values[mod(i + k, n)] as number) *
        Math.exp((-0.5 * k * k) / ((radius * radius) / 4 + 0.25));
    return sum;
  });
}

const indexOfMax = (values: Float64Array) =>
  values.reduce((top, v, i) => (v > (values[top] as number) ? i : top), 0);

/**
 * Where the kicks fall within the beat, in seconds after 0 (up to one beat). The low band is folded
 * over every beat at the exact tempo: the kick is where it is loudest on average, and it starts at
 * the strongest attack of the 80 ms before. `halfBeat` is how much quieter the low end is half a
 * beat later (natural log of energy): small when kicks also fall between the beats.
 */
function kickPhase(
  mono: Float32Array,
  rate: number,
  period: number,
): { phase: number; halfBeat: number } {
  const low = zeroPhaseLowPass(mono, rate, 120);
  const hop = Math.max(1, Math.round((rate * 32) / 44100));
  const half = hop * 4;
  const fps = rate / hop;
  const frames = Math.floor(low.length / hop);
  const cumulative = new Float64Array(low.length + 1);
  for (let i = 0; i < low.length; i++)
    cumulative[i + 1] = (cumulative[i] as number) + (low[i] as number) ** 2;
  const energy = new Float64Array(frames);
  for (let f = 0; f < frames; f++) {
    const from = Math.max(0, f * hop - half);
    const to = Math.min(low.length, f * hop + half);
    energy[f] = Math.log(
      1e-9 + ((cumulative[to] as number) - (cumulative[from] as number)) / (2 * half),
    );
  }

  const bins = Math.max(8, Math.round(period * fps));
  const binOf = (sec: number) => Math.min(bins - 1, Math.floor((mod(sec, period) / period) * bins));
  const level = new Float64Array(bins);
  const attack = new Float64Array(bins);
  const counts = new Float64Array(bins);
  const span = 4;
  for (let f = span; f < frames; f++) {
    const b = binOf(f / fps);
    level[b] = (level[b] as number) + (energy[f] as number);
    counts[b] = (counts[b] as number) + 1;
    const rise = (energy[f] as number) - (energy[f - span] as number);
    if (rise > 0) {
      const at = binOf((f - span / 2) / fps);
      attack[at] = (attack[at] as number) + rise;
    }
  }
  const levels = smoothCircular(
    level.map((v, b) => v / Math.max(1, counts[b] as number)),
    6,
  );
  const body = indexOfMax(levels);
  const attacks = smoothCircular(attack, 2);
  let start = body;
  for (let k = 0; k <= Math.round(0.08 * fps); k++) {
    const b = mod(body - k, bins);
    if ((attacks[b] as number) > (attacks[start] as number)) start = b;
  }
  return {
    phase: mod(((start + 0.5) / bins) * period + KICK_LATENCY_SEC, period),
    halfBeat: (levels[body] as number) - (levels[mod(body + Math.floor(bins / 2), bins)] as number),
  };
}

/** Mean attack at one place of the beat; with `reach`, the strongest one that many frames around. */
function onsetAt(env: OnsetEnvelope, period: number, phase: number, reach = 0): number {
  let sum = 0;
  let count = 0;
  for (let t = phase; ; t += period) {
    const x = (t - env.offsetSec) * env.fps;
    const i = Math.floor(x);
    if (i + 1 >= env.values.length) break;
    if (i < 0) continue;
    if (reach > 0) {
      let top = 0;
      for (let k = i - reach + 1; k <= i + reach; k++) top = Math.max(top, env.values[k] ?? 0);
      sum += top;
    } else {
      sum += (env.values[i] as number) * (1 - (x - i)) + (env.values[i + 1] as number) * (x - i);
    }
    count++;
  }
  return count > 0 ? sum / count : 0;
}

/**
 * Time of the first beat (0 up to one beat) of a track at a known tempo. The kicks say where the
 * beat is; the attacks of the whole spectrum correct them when a long bass note misled the low end,
 * or when kicks also fall between the beats (drum & bass), where snares and claps tell.
 */
export function beatPhase(
  mono: Float32Array,
  rate: number,
  env: OnsetEnvelope,
  bpm: number,
): number {
  const period = 60 / bpm;
  const kick = kickPhase(mono, rate, period);
  let phase = kick.phase;
  const atKick = onsetAt(env, period, phase);
  let top = phase;
  let strongest = atKick;
  for (let d = -period / 4; d <= period / 4; d += 0.002) {
    const candidate = mod(phase + d, period);
    const strength = onsetAt(env, period, candidate);
    if (strength > strongest) {
      strongest = strength;
      top = candidate;
    }
  }
  if (atKick < 0.25 * strongest) phase = top;
  const other = mod(phase + period / 2, period);
  if (kick.halfBeat < 8.5 && onsetAt(env, period, other, 2) > 1.2 * onsetAt(env, period, phase, 2))
    return other;
  return phase;
}

interface Beat {
  chroma: number[];
  energy: number;
  low: number;
  high: number;
  frames: number;
}

function cosine(a: readonly number[], b: readonly number[]): number {
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += (a[i] as number) * (b[i] as number);
    aa += (a[i] as number) ** 2;
    bb += (b[i] as number) ** 2;
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 1;
}

function deviation(values: readonly number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  return Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length);
}

/**
 * Which beat of every four starts the bar (0..3, counted from `phase`): where the harmony changes,
 * where the energy jumps (sections start there) and where the backbeat (snares and claps on 2 and 4)
 * is not.
 */
export function downbeatOffset(
  mono: Float32Array,
  rate: number,
  bpm: number,
  phase: number,
): number {
  const size = 2 ** Math.round(Math.log2((2048 * rate) / 44100));
  const period = 60 / bpm;
  const count = Math.floor((mono.length / rate - phase) / period);
  if (count < 16) return 0;
  const beats: Beat[] = Array.from({ length: count }, () => ({
    chroma: new Array<number>(12).fill(0),
    energy: 0,
    low: 0,
    high: 0,
    frames: 0,
  }));
  const pitchClass = Array.from({ length: size / 2 + 1 }, (_, k) => {
    const hz = (k * rate) / size;
    return hz >= 65 && hz <= 2100 ? mod(Math.round(69 + 12 * Math.log2(hz / 440)), 12) : -1;
  });
  const lowBins = (150 * size) / rate;
  const highBins = (2000 * size) / rate;
  stft(mono, size, size / 2, (i, mags) => {
    const beat = beats[Math.floor((((i + 1) * size) / 2 / rate - phase) / period)];
    if (!beat) return;
    for (let k = 1; k <= size / 2; k++) {
      const m = mags[k] as number;
      beat.energy += m * m;
      if (k < lowBins) beat.low += m * m;
      else if (k > highBins) beat.high += m * m;
      const pc = pitchClass[k] as number;
      if (pc >= 0) beat.chroma[pc] = (beat.chroma[pc] as number) + m;
    }
    beat.frames++;
  });
  let loudest = 0;
  for (const beat of beats) {
    const n = Math.max(1, beat.frames);
    beat.energy /= n;
    beat.low /= n;
    beat.high /= n;
    loudest = Math.max(loudest, beat.energy);
  }
  if (loudest <= 0) return 0;
  const audible = (b: Beat) => b.frames > 0 && b.energy > loudest * 1e-4;
  const log = (x: number) => Math.log(x + 1e-12);

  // Each clue added up per position in the bar, in units of how much it varies between beats.
  const clue = () => ({ at: [0, 0, 0, 0], all: [] as number[] });
  const harmony = clue();
  const rise = clue();
  const backbeat = clue();
  const add = (to: ReturnType<typeof clue>, i: number, value: number) => {
    to.at[i % 4] = (to.at[i % 4] as number) + value;
    to.all.push(value);
  };
  beats.forEach((now, i) => {
    if (!audible(now)) return;
    add(backbeat, i, log(now.high));
    const before = beats[i - 1];
    if (!before || !audible(before)) return;
    add(harmony, i, 1 - cosine(before.chroma, now.chroma));
    add(
      rise,
      i,
      Math.max(0, log(now.energy) - log(before.energy)) +
        Math.max(0, log(now.low) - log(before.low)),
    );
  });
  const scores = Float64Array.from({ length: 4 }, (_, c) => {
    const part = (from: ReturnType<typeof clue>, signs: readonly number[]) => {
      const spread = deviation(from.all);
      if (spread <= 0) return 0;
      return signs.reduce((s, w, k) => s + w * (from.at[(c + k) % 4] as number), 0) / spread;
    };
    const first = [1, -1 / 3, -1 / 3, -1 / 3];
    return part(harmony, first) + part(rise, first) + 0.5 * part(backbeat, [-1, 1, -1, 1]);
  });
  return indexOfMax(scores);
}
