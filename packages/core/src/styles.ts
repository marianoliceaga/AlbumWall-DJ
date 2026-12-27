import { OTHER_FAMILY, OTHER_STYLES, STYLE_ROWS } from './style-catalog';

const ALIASES: Record<string, string> = {
  dnb: 'drum and bass',
  'd and b': 'drum and bass',
  'drum n bass': 'drum and bass',
  drumandbass: 'drum and bass',
  hiphop: 'hip hop',
  techhouse: 'tech house',
  deephouse: 'deep house',
  nudisco: 'nu disco',
  'nu-disco': 'nu disco',
  reggaetón: 'reggaeton',
  regueton: 'reggaeton',
  reguetton: 'reggaeton',
  regaeton: 'reggaeton',
  regggaeton: 'reggaeton',
  'latin trap': 'trap latino',
  'hipnotic techno': 'hypnotic techno',
  'minimal tech': 'minimal techno',
  synthpop: 'synth pop',
};

/** Lowercase, accent-free, single-spaced style name with common aliases resolved. */
export function normalizeStyle(style: string): string {
  const base = style
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[-_/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return ALIASES[base] ?? ALIASES[base.replace(/ /g, '')] ?? base;
}

/** Splits a comma-separated list, normalizes and dedupes, keeping order. */
export function parseStyleList(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(',')) {
    const style = normalizeStyle(part);
    if (style && !out.includes(style)) out.push(style);
  }
  return out;
}

/** Tempo ranges for styles the catalog has no range for (or does not list). */
const BASE_TEMPO_RANGES: Record<string, readonly [number, number]> = {
  house: [118, 130],
  'deep house': [115, 125],
  'tech house': [122, 130],
  techno: [125, 150],
  minimal: [120, 130],
  'minimal techno': [120, 132],
  'melodic techno': [118, 128],
  'hypnotic techno': [125, 140],
  'acid techno': [130, 150],
  'progressive house': [120, 128],
  'tribal house': [120, 130],
  'acid house': [118, 128],
  'afro house': [115, 125],
  trance: [128, 142],
  'drum and bass': [160, 180],
  dubstep: [135, 145],
  'hip hop': [80, 100],
  rap: [80, 100],
  trap: [130, 160],
  reggaeton: [88, 100],
  'nu disco': [110, 124],
  disco: [110, 130],
  pop: [95, 130],
  cumbia: [85, 110],
  'cumbia villera': [85, 105],
  'cumbia argentina': [85, 105],
  'cumbia colombiana': [80, 110],
  merengue: [120, 160],
  funk: [95, 125],
  vallenato: [130, 165],
  salsa: [150, 210],
};

/**
 * Typical tempo range per style, used to settle ×2/×½ disagreements between BPM sources
 * and to shape the synthetic catalog: the style catalog's ranges, over the base ones.
 * Configurable by passing a different table.
 */
export const STYLE_TEMPO_RANGES: Record<string, readonly [number, number]> = {
  ...BASE_TEMPO_RANGES,
  ...Object.fromEntries(
    STYLE_ROWS.flatMap(({ bpm, names }) =>
      bpm ? names.map((name) => [normalizeStyle(name), bpm] as const) : [],
    ),
  ),
};

/** Styles close enough to stand in for each other when candidates are scarce (symmetric). */
const BASE_NEIGHBOR_PAIRS: readonly (readonly [string, string])[] = [
  ['house', 'deep house'],
  ['house', 'tech house'],
  ['house', 'nu disco'],
  ['nu disco', 'disco'],
  ['techno', 'tech house'],
  ['techno', 'minimal'],
  ['tech house', 'minimal'],
  ['trance', 'techno'],
  ['drum and bass', 'jungle'],
  ['dubstep', 'drum and bass'],
  ['hip hop', 'reggaeton'],
  ['reggaeton', 'dembow'],
  ['vallenato', 'cumbia'],
  ['cumbia', 'salsa'],
  ['pop', 'nu disco'],
  ['techno', 'melodic techno'],
  ['techno', 'minimal techno'],
  ['minimal', 'minimal techno'],
  ['techno', 'hypnotic techno'],
  ['techno', 'acid techno'],
  ['acid techno', 'acid house'],
  ['house', 'progressive house'],
  ['house', 'tribal house'],
  ['house', 'acid house'],
  ['house', 'afro house'],
  ['progressive house', 'melodic techno'],
  ['hip hop', 'rap'],
  ['hip hop', 'trap'],
  ['trap', 'trap latino'],
  ['reggaeton', 'trap latino'],
  ['cumbia', 'cumbia villera'],
  ['cumbia', 'cumbia argentina'],
  ['cumbia', 'cumbia colombiana'],
  ['cumbia villera', 'cumbia argentina'],
  ['cumbia colombiana', 'vallenato'],
  ['salsa', 'merengue'],
  ['funk', 'disco'],
  ['pop', 'rock'],
];

/**
 * Plus, from the catalog: the names of one row (variants of one style) and the styles a row's note
 * says it mixes into.
 */
const NEIGHBOR_PAIRS: readonly (readonly [string, string])[] = [
  ...BASE_NEIGHBOR_PAIRS,
  ...STYLE_ROWS.flatMap((row) => {
    const names = row.names.map(normalizeStyle);
    const pairs: [string, string][] = [];
    names.forEach((a, i) => names.slice(i + 1).forEach((b) => pairs.push([a, b])));
    for (const link of row.links ?? [])
      for (const a of names) pairs.push([a, normalizeStyle(link)]);
    return pairs;
  }),
];

export function neighborStyles(style: string): string[] {
  const s = normalizeStyle(style);
  const out: string[] = [];
  for (const [a, b] of NEIGHBOR_PAIRS) {
    const other = a === s ? b : b === s ? a : undefined;
    if (other !== undefined && other !== s && !out.includes(other)) out.push(other);
  }
  return out;
}

/** Suggestions for the styles field, grouped by family; each style appears once. */
export interface StyleGroup {
  family: string;
  styles: readonly string[];
}

const FAMILY_OF = new Map<string, string>();

export const STYLE_SUGGESTIONS: readonly StyleGroup[] = (() => {
  const groups = new Map<string, string[]>();
  const add = (family: string, name: string) => {
    const key = normalizeStyle(name);
    if (FAMILY_OF.has(key)) return;
    FAMILY_OF.set(key, family);
    groups.set(family, [...(groups.get(family) ?? []), name]);
  };
  for (const row of STYLE_ROWS) for (const name of row.names) add(row.family, name);
  for (const name of OTHER_STYLES) add(OTHER_FAMILY, name);
  return [...groups].map(([family, styles]) => ({ family, styles }));
})();

/** Family a style belongs to in the suggestions, if it is one of them. */
export function styleFamily(style: string): string | undefined {
  return FAMILY_OF.get(normalizeStyle(style));
}

/**
 * Key words for genres the catalog does not spell out, checked in this order (the first one found
 * wins): some words only decide after more specific ones ("dark techno" before "minimal").
 */
const FAMILY_KEYWORDS: readonly (readonly [family: string, words: string])[] = [
  ['Tango Electrónico', 'electrotango|neotango|electro tango|tango electronico|electronic tango'],
  ['Metal', 'metal|metalcore|deathcore|djent|grindcore'],
  ['Punk, Emo y Post-punk', 'punk|emo|screamo|post hardcore|new wave|goth'],
  ['Drum & Bass', 'drum and bass|jungle|neurofunk|liquid funk'],
  ['UK Bass y Club', 'dubstep|garage|grime|bassline|uk funky'],
  ['Hard Dance', 'hardstyle|hardcore|gabber|hard house|jumpstyle'],
  ['Trance', 'trance|psytrance|psy|goa'],
  ['Cumbia y Cuarteto', 'cumbia|cuarteto|chicha'],
  [
    'Latino y urbano',
    'reggaeton|perreo|dembow|guaracha|rkt|trap latino|baile funk|funk carioca|urbano|latin|latino',
  ],
  [
    'Tropical y Caribe',
    'salsa|bachata|merengue|son cubano|mambo|bolero|timba|vallenato|champeta|tropical',
  ],
  [
    'Regional mexicano',
    'ranchera|norteno|banda|corridos|corrido|sierreno|mariachi|regional mexicano|grupero',
  ],
  ['Folklore y Tango', 'tango|milonga|chamame|chacarera|zamba|folklore|trova'],
  ['Brasil', 'samba|bossa nova|mpb|pagode|forro|sertanejo|axe|brazilian'],
  [
    'Synth y Dark Wave',
    'synthwave|darkwave|coldwave|ebm|vaporwave|retrowave|outrun|darksynth|witch house',
  ],
  ['Techno', 'dark techno|industrial'],
  ['Minimal', 'minimal|microhouse'],
  ['Techno', 'techno'],
  ['House', 'house'],
  ['Disco y afines', 'disco|italo|indie dance|boogie'],
  ['Breakbeats', 'breakbeat|breakbeats|breaks|big beat'],
  ['Electro', 'electro|electroclash|nu rave'],
  ['EDM y Crossover', 'edm|big room|future bass|eurodance|moombahton|phonk'],
  [
    'Ambient y Downtempo',
    'ambient|downtempo|chillout|chill out|trip hop|lounge|new age|lo fi beats',
  ],
  ['IDM y Experimental', 'idm|glitch|experimental|noise|avant garde|chiptune'],
  ['Reggae y Ska', 'reggae|ska|dub|rocksteady|ragga'],
  [
    'Afro y global',
    'afrobeats|afrobeat|afro|amapiano|dancehall|kizomba|zouk|soca|kuduro|highlife|world',
  ],
  ['Hip-hop y R&B', 'hip hop|rap|trap|drill|r and b|rnb'],
  ['Soul y Funk', 'soul|funk|gospel|motown'],
  ['Jazz y Blues', 'jazz|blues|swing|bebop'],
  ['Folk y Country', 'folk|country|bluegrass|americana|singer songwriter'],
  ['Rock', 'rock|grunge|shoegaze|britpop|alternative|indie'],
  ['Pop', 'pop|synth pop|electropop|dance pop|k pop|j pop'],
  ['EDM y Crossover', 'dance'],
];

/**
 * Family of a genre as tags and folders write it ("Hip-Hop/Rap", "Electronic; Deep House",
 * "Peak Time Techno 2024"): a style of the catalog in any part of the text, else key words.
 * Undefined when neither places it ("Electronic", "Varios").
 */
export function genreFamily(genre: string): string | undefined {
  const parts = [genre, ...genre.split(/[,;/|]/)].map(normalizeStyle).filter(Boolean);
  for (const part of parts) {
    const family = FAMILY_OF.get(part);
    if (family && family !== OTHER_FAMILY) return family;
  }
  for (const part of parts) {
    for (const [family, words] of FAMILY_KEYWORDS)
      if (words.split('|').some((word) => ` ${part} `.includes(` ${word} `))) return family;
  }
  return undefined;
}

/**
 * Settles ×2/×½ BPM detection errors: if the value falls outside every given style's typical range
 * but its double or half falls inside one, returns that. Unknown styles leave the value as is.
 */
export function correctOctave(
  bpm: number,
  styles: readonly string[],
  ranges: Record<string, readonly [number, number]> = STYLE_TEMPO_RANGES,
): { bpm: number; adjusted: boolean } {
  const known = styles.map((s) => ranges[normalizeStyle(s)]).filter((r) => r !== undefined);
  const fits = (value: number) => known.some(([lo, hi]) => value >= lo && value <= hi);
  if (known.length === 0 || fits(bpm)) return { bpm, adjusted: false };
  for (const candidate of [bpm * 2, bpm / 2]) {
    if (fits(candidate)) return { bpm: candidate, adjusted: true };
  }
  return { bpm, adjusted: false };
}
