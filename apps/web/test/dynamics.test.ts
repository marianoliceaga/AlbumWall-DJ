import { describe, expect, it } from 'vitest';
import { compressorCurve, MASTER_DYNAMICS, MasterDynamics } from '../src/player/dynamics';

const RATE = 48000;
const BLOCK = 128;

/** Runs stereo audio through the bus in AudioWorklet-sized blocks. */
function run(bus: MasterDynamics, l: Float32Array, r: Float32Array, enabled = true) {
  const outL = new Float32Array(l.length);
  const outR = new Float32Array(r.length);
  for (let i = 0; i < l.length; i += BLOCK) {
    const end = Math.min(l.length, i + BLOCK);
    bus.process(
      l.subarray(i, end),
      r.subarray(i, end),
      outL.subarray(i, end),
      outR.subarray(i, end),
      enabled,
    );
  }
  return [outL, outR] as const;
}

function sine(amplitude: number, seconds: number, hz = 220): Float32Array {
  const out = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / RATE);
  return out;
}

const peak = (x: Float32Array, from = 0) =>
  x.subarray(from).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const ceiling = 10 ** (-3 / 20);

describe('MasterDynamics', () => {
  it('never lets a sample above −3 dBFS, however loud and sudden', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
    const l = new Float32Array(RATE * 3);
    const r = new Float32Array(RATE * 3);
    for (let i = 0; i < l.length; i++) {
      // Music-like noise that swells to 4× full scale, with isolated spikes up to 8×.
      const swell = 0.2 + 3.8 * Math.abs(Math.sin(i / 9000));
      l[i] = rnd() * swell * (i % 7919 === 0 ? 2 : 1);
      r[i] = rnd() * swell * (i % 4243 === 0 ? 2 : 1);
    }
    const [outL, outR] = run(new MasterDynamics(RATE), l, r);
    expect(Math.max(peak(outL), peak(outR))).toBeLessThanOrEqual(ceiling + 1e-6);
    // ...and it still plays: the limiter does not just mute.
    expect(peak(outL)).toBeGreaterThan(ceiling * 0.9);
  });

  it('leaves quiet audio untouched, only delayed by its lookahead', () => {
    const bus = new MasterDynamics(RATE);
    const quiet = sine(0.05, 1);
    const [out] = run(bus, quiet, quiet);
    const d = bus.latency;
    expect(d).toBe(Math.round(0.005 * RATE));
    for (let i = d; i < out.length; i += 97) expect(out[i]).toBeCloseTo(quiet[i - d] as number, 6);
  });

  it('compresses a loud passage about 2:1 above −18 dBFS RMS', () => {
    // RMS −12 dBFS: 6 dB over the threshold, so about 3 dB off once settled.
    const amplitude = Math.SQRT2 * 10 ** (-12 / 20);
    const loud = sine(amplitude, 2);
    const [out] = run(new MasterDynamics(RATE), loud, loud);
    const settled = peak(out, RATE);
    const expected = amplitude * 10 ** (compressorCurve(-12, MASTER_DYNAMICS) / 20);
    expect(compressorCurve(-12, MASTER_DYNAMICS)).toBeCloseTo(-3, 6);
    expect(settled / expected).toBeGreaterThan(0.97);
    expect(settled / expected).toBeLessThan(1.03);
  });

  it('passes everything through when switched off', () => {
    const bus = new MasterDynamics(RATE);
    const loud = sine(1.5, 0.5);
    const [out] = run(bus, loud, loud, false);
    for (let i = bus.latency; i < out.length; i += 101)
      expect(out[i]).toBeCloseTo(loud[i - bus.latency] as number, 6);
  });

  it('has a soft knee', () => {
    const o = MASTER_DYNAMICS;
    expect(compressorCurve(-30, o)).toBe(0);
    expect(compressorCurve(-21, o)).toBeCloseTo(0, 9);
    expect(compressorCurve(-18, o)).toBeCloseTo(-0.375, 6);
    expect(compressorCurve(-15, o)).toBeCloseTo(-1.5, 6);
    expect(compressorCurve(-6, o)).toBeCloseTo(-6, 6);
  });
});
