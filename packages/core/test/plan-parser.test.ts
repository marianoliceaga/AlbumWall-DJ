import { describe, expect, it } from 'vitest';
import { formatSpecError, parsePlan, type SpecError } from '../src/index';

function errorsOf(text: string): SpecError[] {
  const result = parsePlan(text);
  if (result.ok) throw new Error(`expected errors for ${text}`);
  return result.errors;
}

describe('parsePlan', () => {
  it('parses fixed, ramp and range segments with every duration unit', () => {
    const result = parsePlan('10m@118, 90s@120, 1h@122, 7:30@124>128, 2min@120-124, 1.5h@126');
    expect(result).toEqual({
      ok: true,
      value: [
        { durationSec: 600, bpm: { kind: 'fixed', bpm: 118 } },
        { durationSec: 90, bpm: { kind: 'fixed', bpm: 120 } },
        { durationSec: 3600, bpm: { kind: 'fixed', bpm: 122 } },
        { durationSec: 450, bpm: { kind: 'ramp', from: 124, to: 128 } },
        { durationSec: 120, bpm: { kind: 'range', min: 120, max: 124 } },
        { durationSec: 5400, bpm: { kind: 'fixed', bpm: 126 } },
      ],
    });
  });

  it('accepts spaces, arrow variants, en dashes and decimal BPM', () => {
    const result = parsePlan('  10 m @ 124 -> 128 ,5m@120 → 122.5, 3m@118 – 121  ');
    expect(result.ok && result.value.map((s) => s.bpm)).toEqual([
      { kind: 'ramp', from: 124, to: 128 },
      { kind: 'ramp', from: 120, to: 122.5 },
      { kind: 'range', min: 118, max: 121 },
    ]);
  });

  it('treats a ramp with equal ends as a fixed tempo', () => {
    const result = parsePlan('10m@124>124');
    expect(result.ok && result.value[0]?.bpm).toEqual({ kind: 'fixed', bpm: 124 });
  });

  it('reads per-segment styles, commas included, and normalizes them', () => {
    const result = parsePlan('5m@120-124[Nu-Disco, Deep House], 10m@122');
    expect(result.ok && result.value).toEqual([
      {
        durationSec: 300,
        bpm: { kind: 'range', min: 120, max: 124 },
        styles: ['nu disco', 'deep house'],
      },
      { durationSec: 600, bpm: { kind: 'fixed', bpm: 122 } },
    ]);
  });

  it('suggests the digit when a letter O was typed for a zero', () => {
    const [error] = errorsOf('10m@118, 15m@12O');
    expect(error).toMatchObject({ field: 'plan', position: 13, length: 3, suggestion: '120' });
    expect(formatSpecError(error as SpecError, '10m@118, 15m@12O')).toBe(
      [
        '--plan: 10m@118, 15m@12O',
        '                     ^^^',
        'Posición 14: se esperaba un número de BPM. ¿Quisiste decir «120»?',
      ].join('\n'),
    );
  });

  it('suggests fixes for typos in durations, missing units and missing @', () => {
    expect(errorsOf('1Om@120')[0]).toMatchObject({ position: 0, suggestion: '10m' });
    expect(errorsOf('10@120')[0]).toMatchObject({ position: 0, suggestion: '10m' });
    expect(errorsOf('10m 120')[0]).toMatchObject({ position: 4, suggestion: '10m@120' });
  });

  it('rejects reversed ranges, out-of-range BPM and bad separators', () => {
    expect(errorsOf('10m@124-120')[0]).toMatchObject({ suggestion: '120-124' });
    expect(errorsOf('10m@300')[0]?.message).toContain('fuera del rango admitido');
    expect(errorsOf('10m@120 5m@122')[0]?.message).toContain('se separan con comas');
    expect(errorsOf('0m@120')[0]?.message).toContain('mayor que 0');
  });

  it('reports unclosed and empty style lists', () => {
    expect(errorsOf('10m@120[house')[0]?.message).toContain('falta «]»');
    expect(errorsOf('10m@120[ , ]')[0]?.message).toContain('vacía');
  });

  it('collects one error per broken segment and keeps parsing', () => {
    const errors = errorsOf('10m@12O, 5m@120, 3@118[house, techno], 5m@abc');
    expect(errors.map((e) => e.position)).toEqual([4, 17, 42]);
  });

  it('rejects an empty plan', () => {
    expect(errorsOf('   ')[0]?.message).toBe('el plan está vacío.');
  });
});
