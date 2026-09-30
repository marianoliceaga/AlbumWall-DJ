import { describe, expect, it } from 'vitest';
import {
  alignPatterns,
  analyzeAudio,
  beatPattern,
  estimateKey,
  estimateTempo,
  Fft,
  onsetEnvelope,
  resample,
  RHYTHM_RATE,
  toMono,
} from '../src/index';
import { chords, drums, gridDistance, RATE } from './synth';

describe('dsp basics', () => {
  it('finds a sine in the right FFT bin', () => {
    const size = 1024;
    const re = Float64Array.from({ length: size }, (_, i) =>
      Math.sin((2 * Math.PI * 50 * i) / size),
    );
    const im = new Float64Array(size);
    new Fft(size).transform(re, im);
    const mags = Array.from({ length: size / 2 }, (_, k) =>
      Math.hypot(re[k] as number, im[k] as number),
    );
    expect(mags.indexOf(Math.max(...mags))).toBe(50);
  });

  it('rejects FFT sizes that are not powers of two', () => {
    expect(() => new Fft(1000)).toThrow(RangeError);
  });

  it('averages channels and resamples to the expected length', () => {
    const mono = toMono([Float32Array.of(1, 1, 1, 1), Float32Array.of(0, 0, 1, 1)]);
    expect(Array.from(mono)).toEqual([0.5, 0.5, 1, 1]);
    expect(resample(new Float32Array(44100), 44100, 11025)).toHaveLength(11025);
  });
});

describe('tempo and beat grid', () => {
  it.each([128, 95, 140])('finds %d BPM and the first kick', (bpm) => {
    const firstBeatSec = 0.3;
    const result = analyzeAudio([drums({ bpm, seconds: 30, firstBeatSec })], RATE);
    expect(result.bpm).toBeCloseTo(bpm, 0);
    expect(Math.abs((result.bpm as number) - bpm)).toBeLessThan(0.15);
    const period = 60 / bpm;
    expect(gridDistance(result.beatSec as number, firstBeatSec, period)).toBeLessThan(0.025);
    expect(gridDistance(result.firstBeatSec as number, firstBeatSec, period)).toBeLessThan(0.025);
    expect(result.bpmConfidence).toBeGreaterThan(0.5);
  });

  it('works from 44.1 kHz stereo', () => {
    const mono = drums({ bpm: 124, seconds: 20, firstBeatSec: 0.1 });
    const up = new Float32Array(mono.length * 2);
    for (let i = 0; i < up.length; i++) up[i] = mono[i >> 1] as number;
    const result = analyzeAudio([up, up], RATE * 2);
    expect(Math.abs((result.bpm as number) - 124)).toBeLessThan(0.15);
    expect(gridDistance(result.beatSec as number, 0.1, 60 / 124)).toBeLessThan(0.025);
  });

  it('reads drum and bass at 174 or half time', () => {
    const result = analyzeAudio([drums({ bpm: 174, seconds: 30, snare: 0.6 })], RATE);
    const bpm = result.bpm as number;
    expect(Math.min(Math.abs(bpm - 174), Math.abs(bpm - 87))).toBeLessThan(0.3);
  });

  it('is not fooled into double or half time by off-beat hi-hats', () => {
    const result = analyzeAudio([drums({ bpm: 128, seconds: 30, offbeatHats: 0.5 })], RATE);
    expect(Math.abs((result.bpm as number) - 128)).toBeLessThan(0.15);
  });

  it('respects the tempo range it is given', () => {
    const signal = drums({ bpm: 170, seconds: 30, snare: 0.6 });
    const result = analyzeAudio([signal], RATE, { minBpm: 60, maxBpm: 100 });
    expect(Math.abs((result.bpm as number) - 85)).toBeLessThan(0.3);
  });

  it('analyzes only the requested window', () => {
    const signal = drums({ bpm: 120, seconds: 60 });
    const result = analyzeAudio([signal], RATE, { startSec: 10, windowSec: 20 });
    expect(result.windowStartSec).toBe(10);
    expect(result.windowSec).toBe(20);
    expect(result.beatSec).toBeGreaterThan(10);
    expect(result.beatSec).toBeLessThan(30);
  });

  it('returns nothing for silence', () => {
    const result = analyzeAudio([new Float32Array(RATE * 20)], RATE);
    expect(result.bpm).toBeUndefined();
    expect(result.beatSec).toBeUndefined();
    expect(result.key).toBeUndefined();
    expect(result.bpmConfidence).toBe(0);
    expect(estimateTempo(onsetEnvelope(new Float32Array(RHYTHM_RATE * 2)))).toBeUndefined();
  });
});

describe('rhythm patterns', () => {
  it('puts kicks on the beat and hi-hats half a beat later', () => {
    const bpm = 125;
    const env = onsetEnvelope(drums({ bpm, seconds: 20, offbeatHats: 0.4, firstBeatSec: 0.2 }));
    const pattern = beatPattern(env, bpm, 0.2);
    const bass = pattern.slice(0, 16);
    const highs = pattern.slice(32, 48);
    expect(bass.indexOf(Math.max(...bass))).toBeLessThanOrEqual(1);
    expect(Math.abs(highs.indexOf(Math.max(...highs)) - 8)).toBeLessThanOrEqual(1);
  });

  it('tells when a grid sits half a beat off another', () => {
    const bpm = 128;
    const period = 60 / bpm;
    const a = onsetEnvelope(drums({ bpm, seconds: 20, offbeatHats: 0.5, firstBeatSec: 0.1 }));
    const b = onsetEnvelope(
      drums({ bpm, seconds: 20, offbeatHats: 0.5, firstBeatSec: 0.35, seed: 11 }),
    );
    const onKicks = beatPattern(a, bpm, 0.1);
    expect(alignPatterns(onKicks, beatPattern(b, bpm, 0.35)).shiftBeats).toBe(0);
    const offKicks = alignPatterns(onKicks, beatPattern(b, bpm, 0.35 + period / 2));
    expect(offKicks.shiftBeats).toBe(0.5);
    expect(offKicks.margin).toBeGreaterThan(0.3);
  });
});

describe('key', () => {
  it('hears A minor as 8A', () => {
    // Am – Dm – E – Am, with the G# of harmonic minor.
    const signal = chords(
      [
        [57, 60, 64],
        [50, 57, 62, 65],
        [52, 56, 59, 64],
        [45, 57, 60, 64],
      ],
      2,
    );
    const result = estimateKey(resample(signal, RATE, 11025), 11025);
    expect(result?.key).toBe('8A');
    expect(result?.minor).toBe(true);
  });

  it('hears C major as 8B', () => {
    // C – F – G – C.
    const signal = chords(
      [
        [48, 60, 64, 67],
        [53, 60, 65, 69],
        [55, 59, 62, 67],
        [48, 60, 64, 67],
      ],
      2,
    );
    const result = estimateKey(resample(signal, RATE, 11025), 11025);
    expect(result?.key).toBe('8B');
    expect(result?.tonic).toBe(0);
  });

  it('is reported with the tempo by analyzeAudio', () => {
    const pad = chords(
      [
        [57, 60, 64],
        [50, 57, 62, 65],
        [52, 56, 59, 64],
        [45, 57, 60, 64],
      ],
      5,
    );
    const beat = drums({ bpm: 120, seconds: 20 });
    const mix = pad.map((v, i) => v + (beat[i] ?? 0) * 0.5);
    const result = analyzeAudio([mix], RATE);
    expect(result.key).toBe('8A');
    expect(Math.abs((result.bpm as number) - 120)).toBeLessThan(0.15);
  });
});
