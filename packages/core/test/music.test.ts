import { describe, expect, it } from 'vitest';
import {
  bandDeviationPct,
  camelotDistance,
  correctOctave,
  createRng,
  keyTransitionCost,
  neighborStyles,
  normalizeStyle,
  openKeyToCamelot,
  parseKeyName,
  parseStyleList,
  pickEffectiveBpm,
  shuffled,
} from '../src/index';

describe('Camelot', () => {
  it('parses key names in several spellings', () => {
    expect([
      'Am',
      'C',
      'Em',
      'G',
      'F#m',
      'Gb',
      'Bbm',
      'A♭ major',
      'c minor',
      'B',
      'Dbm',
      'E#',
    ]).toEqual(['Am', 'C', 'Em', 'G', 'F#m', 'Gb', 'Bbm', 'A♭ major', 'c minor', 'B', 'Dbm', 'E#']);
    expect(
      ['Am', 'C', 'Em', 'G', 'F#m', 'Gb', 'Bbm', 'A♭ major', 'c minor', 'B', 'Dbm', 'E#'].map(
        parseKeyName,
      ),
    ).toEqual(['8A', '8B', '9A', '9B', '11A', '2B', '3A', '4B', '5A', '1B', '12A', '7B']);
    expect(parseKeyName('H')).toBeUndefined();
    expect(parseKeyName('Cm7')).toBeUndefined();
  });

  it('converts Open Key notation', () => {
    expect(['1m', '2m', '1d', '12d', '6m'].map(openKeyToCamelot)).toEqual([
      '8A',
      '9A',
      '8B',
      '7B',
      '1A',
    ]);
    expect(openKeyToCamelot('13m')).toBeUndefined();
  });

  it('measures distance around the wheel', () => {
    expect(camelotDistance('8A', '8A')).toBe(0);
    expect(camelotDistance('8A', '9A')).toBe(1);
    expect(camelotDistance('8A', '8B')).toBe(1);
    expect(camelotDistance('12A', '1A')).toBe(1);
    expect(camelotDistance('8A', '9B')).toBe(2);
    expect(camelotDistance('1B', '7B')).toBe(6);
    expect([0, 1, 2, 3].map((n) => keyTransitionCost('8A', `${8 + n}A` as '8A'))).toEqual([
      0, 0.25, 0.6, 1,
    ]);
  });
});

describe('tempo', () => {
  const at128 = { ideal: 128, min: 128, max: 128 };

  it('measures distance to the band', () => {
    expect(bandDeviationPct(125, { ideal: 125, min: 120, max: 130 })).toBe(0);
    expect(bandDeviationPct(132.6, { ideal: 125, min: 120, max: 130 })).toBeCloseTo(2);
    expect(bandDeviationPct(117.6, { ideal: 125, min: 120, max: 130 })).toBeCloseTo(2);
  });

  it('hears tracks at double or half time when allowed', () => {
    expect(pickEffectiveBpm(64, at128, true)).toEqual({ effectiveBpm: 128, tempoFactor: 2 });
    expect(pickEffectiveBpm(87, { ideal: 174, min: 174, max: 174 }, true)).toEqual({
      effectiveBpm: 174,
      tempoFactor: 2,
    });
    expect(pickEffectiveBpm(174, { ideal: 87, min: 87, max: 87 }, true)).toEqual({
      effectiveBpm: 87,
      tempoFactor: 0.5,
    });
    expect(pickEffectiveBpm(64, at128, false)).toEqual({ effectiveBpm: 64, tempoFactor: 1 });
    expect(pickEffectiveBpm(127, at128, true)).toEqual({ effectiveBpm: 127, tempoFactor: 1 });
  });
});

describe('styles', () => {
  it('normalizes accents, case, separators and aliases', () => {
    expect(
      [
        'Reggaetón',
        'Drum & Bass',
        'DnB',
        'nu-disco',
        '  Deep   House ',
        'Hip-Hop',
        'techhouse',
      ].map(normalizeStyle),
    ).toEqual([
      'reggaeton',
      'drum and bass',
      'drum and bass',
      'nu disco',
      'deep house',
      'hip hop',
      'tech house',
    ]);
  });

  it('splits and dedupes lists', () => {
    expect(parseStyleList('House, deep house,HOUSE, ,Nu Disco')).toEqual([
      'house',
      'deep house',
      'nu disco',
    ]);
  });

  it('knows symmetric neighbours', () => {
    expect(neighborStyles('vallenato')).toEqual(['cumbia', 'cumbia colombiana']);
    expect(neighborStyles('cumbia')).toContain('vallenato');
    expect(neighborStyles('Cumbia Villera')).toEqual([
      'cumbia',
      'cumbia argentina',
      'rkt',
      'turreo',
    ]);
    expect(neighborStyles('desconocido')).toEqual([]);
  });

  it('resolves typos and alternative names of the suggested styles', () => {
    expect(
      ['Regggaeton', 'Hipnotic Techno', 'Latin Trap', 'Hip-Hop', 'Trap Latino'].map(normalizeStyle),
    ).toEqual(['reggaeton', 'hypnotic techno', 'trap latino', 'hip hop', 'trap latino']);
  });

  it('settles half-tempo trap and cumbia readings', () => {
    expect(correctOctave(70, ['trap'])).toEqual({ bpm: 140, adjusted: true });
    expect(correctOctave(190, ['cumbia villera'])).toEqual({ bpm: 95, adjusted: true });
    expect(correctOctave(70, ['acid techno'])).toEqual({ bpm: 140, adjusted: true });
  });
});

describe('random', () => {
  it('is deterministic per seed', () => {
    const a = createRng(5);
    const b = createRng(5);
    const c = createRng(6);
    const seqA = [a(), a(), a()];
    expect([b(), b(), b()]).toEqual(seqA);
    expect([c(), c(), c()]).not.toEqual(seqA);
    expect(seqA.every((x) => x >= 0 && x < 1)).toBe(true);
  });

  it('shuffles without losing items', () => {
    const items = Array.from({ length: 20 }, (_, i) => i);
    const out = shuffled(createRng(1), items);
    expect(out).not.toEqual(items);
    expect([...out].sort((x, y) => x - y)).toEqual(items);
  });
});
