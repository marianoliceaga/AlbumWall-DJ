import { describe, expect, it } from 'vitest';
import { parseSessionInput, SPEC_DEFAULTS, type SessionInput } from '../src/index';

function parse(input: SessionInput) {
  return parseSessionInput(input, { seed: 7 });
}

describe('parseSessionInput', () => {
  it('fills defaults', () => {
    expect(parse({ styles: 'Techno' })).toEqual({
      ok: true,
      value: {
        styles: ['techno'],
        shape: SPEC_DEFAULTS.shape,
        bpmTolerancePct: 3,
        allowHalfDouble: true,
        maxTrimSec: 0,
        crossfadeSec: 0,
        seed: 7,
      },
    });
  });

  it('parses every option', () => {
    const result = parse({
      styles: ['house', 'Nu Disco', 'house'],
      bpm: '120 – 128',
      duration: '90m',
      shape: 'WAVE',
      bpmTolerance: '5%',
      halftime: false,
      trim: '45s',
      crossfade: '8s',
      seed: '123',
    });
    expect(result).toEqual({
      ok: true,
      value: {
        styles: ['house', 'nu disco'],
        bpmRange: { min: 120, max: 128 },
        durationSec: 5400,
        shape: 'wave',
        bpmTolerancePct: 5,
        allowHalfDouble: false,
        maxTrimSec: 45,
        crossfadeSec: 8,
        seed: 123,
      },
    });
  });

  it('understands continuous sessions', () => {
    const result = parse({ styles: 'techno', duration: 'inf' });
    expect(result.ok && result.value.durationSec).toBe('infinite');
  });

  it('accepts segments as objects', () => {
    const result = parse({
      plan: [
        { duration: '10m', bpm: 118 },
        { duration: '15m', bpm: { from: 124, to: 128 }, styles: 'deep house' },
        { duration: '5m', bpm: '120-124' },
      ],
    });
    expect(result.ok && result.value.segments).toEqual([
      { durationSec: 600, bpm: { kind: 'fixed', bpm: 118 } },
      { durationSec: 900, bpm: { kind: 'ramp', from: 124, to: 128 }, styles: ['deep house'] },
      { durationSec: 300, bpm: { kind: 'range', min: 120, max: 124 } },
    ]);
  });

  it('collects errors from every field', () => {
    const result = parse({
      bpm: '128',
      duration: '60',
      plan: '10m@12O',
      shape: 'zigzag',
      bpmTolerance: '40%',
      trim: 'mucho',
      seed: '-1',
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => e.field)).toEqual([
      'bpm',
      'duration',
      'plan',
      'shape',
      'bpmTolerance',
      'trim',
      'seed',
    ]);
    expect(result.errors[0]?.suggestion).toBe('124-132');
    expect(result.errors[1]?.suggestion).toBe('60m');
  });

  it('rejects reversed BPM ranges with a suggestion', () => {
    const result = parse({ bpm: '128-120' });
    expect(!result.ok && result.errors[0]?.suggestion).toBe(
      '128-120'.split('-').reverse().join('-'),
    );
  });

  it('labels object segment errors with their number', () => {
    const result = parse({
      plan: [
        { duration: '10m', bpm: 120 },
        { duration: 'x', bpm: 'abc' },
      ],
    });
    expect(!result.ok && result.errors.map((e) => e.message.slice(0, 7))).toEqual([
      'tramo 2',
      'tramo 2',
    ]);
  });
});
