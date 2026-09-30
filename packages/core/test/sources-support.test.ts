import { describe, expect, it } from 'vitest';
import {
  bpmWindowsFor,
  correctOctave,
  parseAnyKey,
  parseKeyName,
  parseSessionInput,
  PROVIDER_POLICIES,
  stylesOf,
  type SessionInput,
} from '../src/index';

function spec(input: SessionInput) {
  const parsed = parseSessionInput(input, { seed: 1 });
  if (!parsed.ok) throw new Error('bad spec');
  return parsed.value;
}

describe('parseAnyKey', () => {
  it('reads Camelot, Open Key and key names in words', () => {
    expect([
      '8A',
      '08a',
      '12B',
      '1m',
      '6d',
      'A minor',
      'G flat minor',
      'C sharp major',
      'Abm',
      'Am',
      'AM',
    ]).toEqual(expect.any(Array));
    expect(
      [
        '8A',
        '08a',
        '12B',
        '1m',
        '6d',
        'A minor',
        'G flat minor',
        'C sharp major',
        'Abm',
        'Am',
        'AM',
      ].map(parseAnyKey),
    ).toEqual(['8A', '8A', '12B', '8A', '1B', '8A', '11A', '3B', '1A', '8A', '11B']);
    expect(parseAnyKey('13A')).toBeUndefined();
    expect(parseAnyKey('o')).toBeUndefined();
    expect(parseKeyName('E flat major')).toBe('5B');
  });
});

describe('correctOctave', () => {
  it('doubles or halves values outside the style range', () => {
    expect(correctOctave(64.9, ['techno'])).toEqual({ bpm: 129.8, adjusted: true });
    expect(correctOctave(87, ['drum and bass'])).toEqual({ bpm: 174, adjusted: true });
    expect(correctOctave(190, ['reggaeton'])).toEqual({ bpm: 95, adjusted: true });
    expect(correctOctave(128, ['Techno'])).toEqual({ bpm: 128, adjusted: false });
  });

  it('leaves values alone when no style is known or nothing fits', () => {
    expect(correctOctave(64, ['desconocido'])).toEqual({ bpm: 64, adjusted: false });
    expect(correctOctave(105, ['techno'])).toEqual({ bpm: 105, adjusted: false });
  });
});

describe('bpmWindowsFor', () => {
  it('covers each segment with the widest tolerance and merges overlaps', () => {
    expect(bpmWindowsFor(spec({ plan: '10m@118, 20m@122, 5m@170' }))).toEqual([
      { min: 108.5, max: 131.8 },
      { min: 156.4, max: 183.6 },
    ]);
  });

  it('clips to the global range and skips styles-only sessions', () => {
    expect(bpmWindowsFor(spec({ bpm: '125-132', styles: 'techno' }))).toEqual([
      { min: 125, max: 132 },
    ]);
    expect(bpmWindowsFor(spec({ styles: 'techno' }))).toBeUndefined();
  });
});

describe('stylesOf and provider policies', () => {
  it('collects global and per-segment styles', () => {
    expect(
      stylesOf(spec({ styles: 'house', plan: '5m@120[nu disco, house], 5m@122[techno]' })),
    ).toEqual(['house', 'nu disco', 'techno']);
  });

  it('only forbids overlap for Spotify', () => {
    expect(PROVIDER_POLICIES.spotify.allowsOverlap).toBe(false);
    expect(PROVIDER_POLICIES.audius.allowsOverlap).toBe(true);
    expect(PROVIDER_POLICIES.local.allowsOverlap).toBe(true);
  });
});
