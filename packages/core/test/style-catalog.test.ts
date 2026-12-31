import { describe, expect, it } from 'vitest';
import {
  correctOctave,
  genreFamily,
  neighborStyles,
  normalizeStyle,
  OTHER_FAMILY,
  STYLE_ROWS,
  STYLE_SUGGESTIONS,
  STYLE_TEMPO_RANGES,
  styleFamily,
} from '../src/index';

const all = STYLE_SUGGESTIONS.flatMap((g) => g.styles);

describe('style catalog', () => {
  it('groups the suggestions by family, the table first and «Otros» last', () => {
    expect(STYLE_SUGGESTIONS.map((g) => g.family)).toEqual([
      'House',
      'Minimal',
      'Disco y afines',
      'Techno',
      'Trance',
      'Breakbeats',
      'Electro',
      'UK Bass y Club',
      'Drum & Bass',
      'Hard Dance',
      'EDM y Crossover',
      'Latino y urbano',
      'Afro y global',
      'Hip-hop y R&B',
      'Pop',
      'Rock',
      'Punk, Emo y Post-punk',
      'Metal',
      'Synth y Dark Wave',
      'Soul y Funk',
      'Jazz y Blues',
      'Folk y Country',
      'Ambient y Downtempo',
      'IDM y Experimental',
      'Cumbia y Cuarteto',
      'Tropical y Caribe',
      'Folklore y Tango',
      'Regional mexicano',
      'Brasil',
      'Reggae y Ska',
      'Tango Electrónico',
      OTHER_FAMILY,
    ]);
  });

  it('has a family for each genre of the music library', () => {
    expect(styleFamily('House')).toBe('House');
    expect(styleFamily('Tech House')).toBe('House');
    expect(styleFamily('Minimal')).toBe('Minimal');
    expect(styleFamily('Minimal Techno')).toBe('Minimal');
    expect(styleFamily('Techno')).toBe('Techno');
    expect(styleFamily('Detroit Techno')).toBe('Techno');
    expect(styleFamily('Dark Techno')).toBe('Techno');
    expect(styleFamily('Industrial Techno')).toBe('Techno');
    expect(styleFamily('Breakbeats')).toBe('Breakbeats');
    expect(styleFamily('Breaks')).toBe('Breakbeats');
    expect(styleFamily('Electro')).toBe('Electro');
    expect(styleFamily('Nu Rave')).toBe('Electro');
    expect(styleFamily('Hip Hop')).toBe('Hip-hop y R&B');
    expect(styleFamily('Tango Electronico')).toBe('Tango Electrónico');
    expect(styleFamily('Electrotango')).toBe('Tango Electrónico');
    expect(styleFamily('Tango')).toBe('Folklore y Tango');
  });

  it('places the genres that tags and folders write', () => {
    expect(genreFamily('Electronic; Deep House')).toBe('House');
    expect(genreFamily('Hip-Hop/Rap')).toBe('Hip-hop y R&B');
    expect(genreFamily('Peak Techno 2024')).toBe('Techno');
    expect(genreFamily('Nu Metalcore Rock')).toBe('Metal');
    expect(genreFamily('Cumbia Santafesina')).toBe('Cumbia y Cuarteto');
    // Whole words only, and nothing for what says no genre.
    expect(genreFamily('Popurrí')).toBeUndefined();
    expect(genreFamily('Electronic')).toBeUndefined();
    expect(genreFamily('Varios 2020')).toBeUndefined();
  });

  it('lists every style once, whatever the spelling', () => {
    const keys = all.map(normalizeStyle);
    expect(new Set(keys).size).toBe(keys.length);
    // Spelled differently in the table and the extra list: kept where the table has them.
    expect(styleFamily('Synth Pop')).toBe('Pop');
    expect(styleFamily('Hip Hop')).toBe('Hip-hop y R&B');
    expect(styleFamily('Reggaeton')).toBe('Latino y urbano');
    expect(styleFamily('trap latino')).toBe('Latino y urbano');
    expect(styleFamily('Bachata')).toBe('Tropical y Caribe');
    expect(styleFamily('Lo-fi')).toBe(OTHER_FAMILY);
    expect(styleFamily('desconocido')).toBeUndefined();
  });

  it('splits styles written with several names', () => {
    const house = STYLE_SUGGESTIONS[0]?.styles ?? [];
    expect(house.slice(0, 5)).toEqual([
      'Organic House',
      'Downtempo House',
      'Deep House',
      'Afro House',
      'Afro Tech',
    ]);
    expect(all).toEqual(expect.arrayContaining(['RKT', 'Turreo', 'Cumbia villera', 'Forest Psy']));
    expect(all.some((s) => s.includes('/'))).toBe(false);
  });

  it('takes tempo ranges from the table', () => {
    expect(STYLE_TEMPO_RANGES['deep house']).toEqual([118, 124]);
    expect(STYLE_TEMPO_RANGES['afro tech']).toEqual([118, 124]);
    expect(STYLE_TEMPO_RANGES.amapiano).toEqual([110, 115]);
    expect(STYLE_TEMPO_RANGES.cachengue).toBeUndefined();
    // Half-time styles: a reading at the felt tempo is doubled to the table's range.
    expect(correctOctave(70, ['Dubstep'])).toEqual({ bpm: 140, adjusted: true });
    expect(correctOctave(87, ['Halftime'])).toEqual({ bpm: 174, adjusted: true });
  });

  it("turns the notes' bridges and a row's names into neighbours", () => {
    expect(neighborStyles('Guaracha')).toEqual(expect.arrayContaining(['aleteo', 'tech house']));
    expect(neighborStyles('Tech House')).toEqual(expect.arrayContaining(['guaracha']));
    expect(neighborStyles('Amapiano')).toEqual(expect.arrayContaining(['afrobeats', 'afro house']));
    expect(neighborStyles('Bass House')).toEqual(expect.arrayContaining(['uk garage', 'bassline']));
  });

  it('only links to styles it suggests', () => {
    const known = new Set(all.map(normalizeStyle));
    const links = STYLE_ROWS.flatMap((row) => row.links ?? []);
    expect(links.filter((l) => !known.has(normalizeStyle(l)))).toEqual([]);
  });
});
