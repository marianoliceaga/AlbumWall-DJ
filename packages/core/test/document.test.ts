import { describe, expect, it } from 'vitest';
import { parseSessionInput, parseSpecDocument } from '../src/index';

describe('parseSpecDocument', () => {
  it('reads YAML with segment objects', () => {
    const doc = parseSpecDocument(
      [
        'styles: [house, nu disco]',
        'bpm: 115-130',
        'plan:',
        '  - { duration: 10m, bpm: 118 }',
        '  - duration: 15m',
        '    bpm: 124>128',
        '    styles: deep house',
        'trim: 45s',
        'seed: 42',
      ].join('\n'),
    );
    expect(doc.ok).toBe(true);
    if (!doc.ok) return;
    const spec = parseSessionInput(doc.value, { seed: 1 });
    expect(spec.ok && spec.value).toMatchObject({
      styles: ['house', 'nu disco'],
      bpmRange: { min: 115, max: 130 },
      segments: [
        { durationSec: 600, bpm: { kind: 'fixed', bpm: 118 } },
        { durationSec: 900, bpm: { kind: 'ramp', from: 124, to: 128 }, styles: ['deep house'] },
      ],
      maxTrimSec: 45,
      seed: 42,
    });
  });

  it('reads JSON', () => {
    const doc = parseSpecDocument(
      '{"styles": "techno", "bpm": {"min": 125, "max": 132}, "duration": "60m"}',
    );
    expect(doc).toEqual({
      ok: true,
      value: { styles: 'techno', bpm: { min: 125, max: 132 }, duration: '60m' },
    });
  });

  it('explains unknown fields and wrong types in Spanish', () => {
    const doc = parseSpecDocument('styles: techno\ntempo: 128\nduration: 60');
    expect(!doc.ok && doc.errors.map((e) => e.message)).toEqual([
      '«duration»: tipo no válido (se esperaba string).',
      'el documento: campo desconocido «tempo».',
    ]);
  });

  it('reports syntax errors and empty files', () => {
    expect(!parseSpecDocument('{"styles": ').ok).toBe(true);
    const empty = parseSpecDocument('');
    expect(!empty.ok && empty.errors[0]?.message).toBe('el fichero está vacío.');
  });
});
