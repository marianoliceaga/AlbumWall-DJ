import { camelotFromPitchClass } from '../camelot';
import { createRng, pick, randomInt, type Rng } from '../random';
import type { CandidateTrack } from '../types';

export interface SyntheticStyle {
  count: number;
  bpm: readonly [number, number];
  durationSec: readonly [number, number];
  artists: number;
  /** Share of tracks whose BPM is reported at half tempo (e.g. 87 for a 174 BPM track). */
  halfReported?: number;
  /** Other style tags a share of the tracks also carry. */
  alsoTagged?: { style: string; share: number };
}

/** Default mix: ≈500 tracks, including a scarce style (vallenato) to exercise relaxations. */
export const SYNTHETIC_STYLES: Record<string, SyntheticStyle> = {
  techno: { count: 100, bpm: [124, 140], durationSec: [330, 480], artists: 25 },
  house: { count: 90, bpm: [116, 128], durationSec: [300, 420], artists: 22 },
  'nu disco': { count: 60, bpm: [110, 124], durationSec: [270, 390], artists: 15 },
  'tech house': {
    count: 50,
    bpm: [122, 130],
    durationSec: [300, 420],
    artists: 12,
    alsoTagged: { style: 'house', share: 0.3 },
  },
  'deep house': { count: 40, bpm: [115, 124], durationSec: [330, 450], artists: 10 },
  'drum and bass': {
    count: 60,
    bpm: [168, 178],
    durationSec: [240, 360],
    artists: 15,
    halfReported: 0.3,
  },
  reggaeton: { count: 40, bpm: [88, 100], durationSec: [170, 230], artists: 10 },
  'hip hop': { count: 30, bpm: [80, 100], durationSec: [180, 260], artists: 10 },
  pop: { count: 22, bpm: [95, 128], durationSec: [180, 240], artists: 8 },
  vallenato: { count: 8, bpm: [138, 162], durationSec: [200, 280], artists: 3 },
};

const WORDS_A = [
  'Midnight',
  'Electric',
  'Golden',
  'Hidden',
  'Velvet',
  'Neon',
  'Silent',
  'Solar',
  'Lunar',
  'Crystal',
  'Endless',
  'Broken',
  'Distant',
  'Wild',
  'Deep',
  'Frozen',
  'Burning',
  'Paper',
  'Silver',
  'Northern',
];
const WORDS_B = [
  'Signal',
  'Harbor',
  'Garden',
  'Motion',
  'Circuit',
  'River',
  'Echo',
  'Horizon',
  'Pulse',
  'Mirror',
  'Avenue',
  'Desert',
  'Current',
  'Window',
  'Engine',
  'Shadow',
  'Season',
  'Orbit',
  'Machine',
  'Island',
];
const SYLLABLES = [
  'ka',
  'lo',
  'mi',
  'ra',
  'ven',
  'do',
  'sa',
  'tin',
  'mar',
  'el',
  'no',
  'ri',
  'zo',
  'ba',
  'lu',
];

function name(rng: Rng, parts: number): string {
  let out = '';
  for (let i = 0; i < parts; i++) out += pick(rng, SYLLABLES);
  return out.charAt(0).toUpperCase() + out.slice(1);
}

function slug(text: string): string {
  return text.replace(/\s+/g, '-');
}

export interface SyntheticCatalogOptions {
  seed?: number;
  styles?: Record<string, SyntheticStyle>;
  /** Share of tracks with a known key. */
  keyedShare?: number;
}

/**
 * Deterministic catalog for tests and for `batidj plan --catalog synthetic`. Every track has a
 * BPM (source "synthetic"); ids look like "syn:<style>:<n>".
 */
export function generateSyntheticCatalog(options: SyntheticCatalogOptions = {}): CandidateTrack[] {
  const rng = createRng(options.seed ?? 1);
  const styles = options.styles ?? SYNTHETIC_STYLES;
  const keyedShare = options.keyedShare ?? 0.8;
  const tracks: CandidateTrack[] = [];

  for (const [style, def] of Object.entries(styles)) {
    const artists = Array.from({ length: def.artists }, () => `${name(rng, 2)} ${name(rng, 2)}`);
    for (let i = 0; i < def.count; i++) {
      const actualBpm = Math.round((def.bpm[0] + rng() * (def.bpm[1] - def.bpm[0])) * 2) / 2;
      const reportedBpm = rng() < (def.halfReported ?? 0) ? actualBpm / 2 : actualBpm;
      const key =
        rng() < keyedShare ? camelotFromPitchClass(randomInt(rng, 0, 11), rng() < 0.6) : undefined;
      const trackStyles = [style];
      if (def.alsoTagged && rng() < def.alsoTagged.share) trackStyles.push(def.alsoTagged.style);
      const id = `syn:${slug(style)}:${i + 1}`;
      tracks.push({
        id,
        provider: 'synthetic',
        uri: `synthetic:track:${slug(style)}:${i + 1}`,
        title: `${pick(rng, WORDS_A)} ${pick(rng, WORDS_B)}`,
        artists: [artists[i % artists.length] as string],
        durationSec: randomInt(rng, def.durationSec[0], def.durationSec[1]),
        styles: trackStyles,
        bpm: {
          bpm: reportedBpm,
          ...(key ? { key } : {}),
          source: 'synthetic',
          confidence: Math.round((0.6 + rng() * 0.4) * 100) / 100,
          resolvedAt: '2026-01-01T00:00:00.000Z',
        },
      });
    }
  }
  return tracks;
}
