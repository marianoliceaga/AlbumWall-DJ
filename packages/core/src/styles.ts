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

/**
 * Typical tempo range per style, used to settle ×2/×½ disagreements between BPM sources
 * and to shape the synthetic catalog. Configurable by passing a different table.
 */
export const STYLE_TEMPO_RANGES: Record<string, readonly [number, number]> = {
  house: [118, 130],
  'deep house': [115, 125],
  'tech house': [122, 130],
  techno: [125, 150],
  minimal: [120, 130],
  trance: [128, 142],
  'drum and bass': [160, 180],
  dubstep: [135, 145],
  'hip hop': [80, 100],
  reggaeton: [88, 100],
  'nu disco': [110, 124],
  disco: [110, 130],
  pop: [95, 130],
  cumbia: [85, 110],
  vallenato: [130, 165],
  salsa: [150, 210],
};

/** Styles close enough to stand in for each other when candidates are scarce (symmetric). */
const NEIGHBOR_PAIRS: readonly (readonly [string, string])[] = [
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
];

export function neighborStyles(style: string): string[] {
  const s = normalizeStyle(style);
  const out: string[] = [];
  for (const [a, b] of NEIGHBOR_PAIRS) {
    if (a === s) out.push(b);
    else if (b === s) out.push(a);
  }
  return out;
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
