/** Deterministic test signals: drum patterns and chords. */

export const RATE = 22050;

function noise(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) / 0xffffffff) * 2 - 1;
  };
}

/** Fades the last part of a hit to zero: a hard cut would click like a second attack. */
function taper(i: number, length: number): number {
  const tail = length * 0.3;
  return i < length - tail ? 1 : 0.5 + 0.5 * Math.cos((Math.PI * (i - (length - tail))) / tail);
}

/** A kick: a sine falling from 120 Hz to 50 Hz, fading out over 150 ms. */
function addKick(out: Float32Array, at: number, gain: number): void {
  const length = Math.round(0.15 * RATE);
  let phase = 0;
  for (let i = 0; i < length; i++) {
    const t = i / RATE;
    const j = Math.round(at * RATE) + i;
    if (j < 0 || j >= out.length) continue;
    phase += (2 * Math.PI * (50 + 70 * Math.exp(-t * 30))) / RATE;
    out[j] = (out[j] as number) + gain * Math.sin(phase) * Math.exp(-t * 20) * taper(i, length);
  }
}

/** A hi-hat (or with a longer, lower burst, a snare): high-passed noise. */
function addNoiseHit(
  out: Float32Array,
  at: number,
  gain: number,
  seconds: number,
  rnd: () => number,
): void {
  const length = Math.round(seconds * RATE);
  let prev = 0;
  for (let i = 0; i < length; i++) {
    const j = Math.round(at * RATE) + i;
    if (j < 0 || j >= out.length) continue;
    const n = rnd();
    out[j] =
      (out[j] as number) +
      gain * (n - prev) * Math.exp((-i / RATE) * (3 / seconds)) * taper(i, length);
    prev = n;
  }
}

export interface DrumOptions {
  bpm: number;
  seconds: number;
  /** Time of the first kick. */
  firstBeatSec?: number;
  kick?: number;
  /** Hi-hats half a beat after each kick. */
  offbeatHats?: number;
  /** Snares on beats 2 and 4. */
  snare?: number;
  /** Background noise, like any real recording has (digital silence makes every faint sound an attack). */
  noiseFloor?: number;
  seed?: number;
}

export function drums(options: DrumOptions): Float32Array {
  const {
    bpm,
    seconds,
    firstBeatSec = 0,
    kick = 0.8,
    offbeatHats = 0,
    snare = 0,
    noiseFloor = 0.003,
    seed = 7,
  } = options;
  const out = new Float32Array(Math.round(seconds * RATE));
  const rnd = noise(seed);
  for (let i = 0; i < out.length; i++) out[i] = noiseFloor * rnd();
  const period = 60 / bpm;
  for (let n = 0, t = firstBeatSec; t < seconds; n++, t = firstBeatSec + n * period) {
    if (kick > 0) addKick(out, t, kick);
    if (offbeatHats > 0) addNoiseHit(out, t + period / 2, offbeatHats, 0.04, rnd);
    if (snare > 0 && n % 2 === 1) addNoiseHit(out, t, snare, 0.12, rnd);
  }
  return out;
}

const NOTE = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** Chords (MIDI note lists) of `secondsEach`, played with a few harmonics like a soft synth pad. */
export function chords(
  progression: readonly (readonly number[])[],
  secondsEach: number,
): Float32Array {
  const out = new Float32Array(Math.round(progression.length * secondsEach * RATE));
  progression.forEach((notes, c) => {
    const start = Math.round(c * secondsEach * RATE);
    for (const midi of notes) {
      const f = NOTE(midi);
      for (let h = 1; h <= 4; h++) {
        if (f * h > RATE / 2) break;
        const w = (2 * Math.PI * f * h) / RATE;
        for (let i = 0; i < secondsEach * RATE; i++) {
          out[start + i] = (out[start + i] as number) + (0.1 / h) * Math.sin(w * i);
        }
      }
    }
  });
  return out;
}

/** Distance between two times on a grid of `period`, in seconds (0..period/2). */
export function gridDistance(a: number, b: number, period: number): number {
  const d = (((a - b) % period) + period) % period;
  return Math.min(d, period - d);
}

export interface Section {
  bars: number;
  /** Kick and bass: 0 leaves the low end out. */
  low: number;
  /** Level of the chords and hi-hats at its start and end. */
  high: readonly [number, number];
}

/** A dance track of 4/4 bars with a chord change on every downbeat, after `leadSec` of silence. */
export function arrangement(sections: readonly Section[], bpm: number, leadSec = 0): Float32Array {
  const bar = 240 / bpm;
  const total = sections.reduce((sum, s) => sum + s.bars, 0);
  const out = new Float32Array(Math.round((leadSec + total * bar) * RATE));
  const cycle = [
    [57, 60, 64],
    [53, 57, 60],
    [60, 64, 67],
    [55, 59, 62],
  ];
  const pads = cycle.map((notes) => chords([notes], bar));
  let first = 0;
  sections.forEach(({ bars, low, high }, index) => {
    const from = Math.round((leadSec + first * bar) * RATE);
    const drum = drums({ bpm, seconds: bars * bar, kick: low, snare: low / 2, seed: 7 + index });
    const hats = drums({ bpm, seconds: bars * bar, kick: 0, offbeatHats: 0.5, seed: 70 + index });
    for (let i = 0; i < drum.length && from + i < out.length; i++) {
      const at = i / RATE / bar;
      const level = high[0] + ((high[1] - high[0]) * at) / bars;
      const pad = pads[(first + Math.floor(at)) % cycle.length] as Float32Array;
      const chord = pad[Math.floor((at % 1) * pad.length)] ?? 0;
      out[from + i] = (drum[i] as number) + level * ((hats[i] as number) + chord);
    }
    first += bars;
  });
  return out;
}
