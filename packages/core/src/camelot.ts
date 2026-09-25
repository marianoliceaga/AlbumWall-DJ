import type { CamelotKey } from './types';

const PITCH_CLASSES: Record<string, number> = {
  C: 0,
  'B#': 0,
  'C#': 1,
  DB: 1,
  D: 2,
  'D#': 3,
  EB: 3,
  E: 4,
  FB: 4,
  F: 5,
  'E#': 5,
  'F#': 6,
  GB: 6,
  G: 7,
  'G#': 8,
  AB: 8,
  A: 9,
  'A#': 10,
  BB: 10,
  B: 11,
  CB: 11,
};

function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

function toKey(n: number, letter: 'A' | 'B'): CamelotKey {
  return `${n}${letter}` as CamelotKey;
}

/** Camelot key for a pitch class (0 = C) and mode. Moving a fifth up adds one to the number. */
export function camelotFromPitchClass(pitchClass: number, minor: boolean): CamelotKey {
  const k = minor ? mod((pitchClass - 9) * 7, 12) : mod(pitchClass * 7, 12);
  return toKey(mod(k + 7, 12) + 1, minor ? 'A' : 'B');
}

/**
 * Parses key names such as "Em", "F#m", "Bb", "Dbm", "A♭ major", "C minor".
 * Returns undefined when the text is not a recognizable key.
 */
export function parseKeyName(text: string): CamelotKey | undefined {
  const m = /^\s*([A-Ga-g])\s*([#♯b♭]?)\s*(m|min|minor|maj|major)?\s*$/.exec(text);
  if (!m) return undefined;
  const [, letter = '', accidental = '', mode = ''] = m;
  const acc =
    accidental === '♯' ? '#' : accidental === '♭' || accidental === 'b' ? 'B' : accidental;
  const pc = PITCH_CLASSES[letter.toUpperCase() + acc];
  if (pc === undefined) return undefined;
  const minor = mode === 'm' || mode === 'min' || mode === 'minor';
  return camelotFromPitchClass(pc, minor);
}

/** Open Key notation ("1m" = A minor, "1d" = C major) to Camelot ("8A", "8B"). */
export function openKeyToCamelot(text: string): CamelotKey | undefined {
  const m = /^\s*(\d{1,2})\s*([md])\s*$/i.exec(text);
  if (!m) return undefined;
  const n = Number(m[1]);
  if (n < 1 || n > 12) return undefined;
  return toKey(mod(n + 6, 12) + 1, m[2]?.toLowerCase() === 'm' ? 'A' : 'B');
}

export function isCamelotKey(text: string): text is CamelotKey {
  return /^(?:[1-9]|1[0-2])[AB]$/.test(text);
}

/**
 * Steps between two keys on the Camelot wheel: 0 same key, 1 adjacent number or relative
 * major/minor, 2 and up increasingly clashing.
 */
export function camelotDistance(a: CamelotKey, b: CamelotKey): number {
  const na = Number.parseInt(a, 10);
  const nb = Number.parseInt(b, 10);
  const diff = Math.abs(na - nb);
  const around = Math.min(diff, 12 - diff);
  return around + (a.endsWith('A') === b.endsWith('A') ? 0 : 1);
}

/** Mixing cost in [0, 1] for a key change. */
export function keyTransitionCost(a: CamelotKey, b: CamelotKey): number {
  return [0, 0.25, 0.6][camelotDistance(a, b)] ?? 1;
}
