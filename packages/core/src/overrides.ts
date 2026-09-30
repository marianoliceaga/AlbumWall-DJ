import type { CamelotKey, CandidateTrack } from './types';

/** A tempo (and optionally key) the user set by hand for one track. */
export interface BpmOverride {
  bpm: number;
  key?: CamelotKey;
}

export type BpmOverrides = Record<string, BpmOverride>;

/** Tracks with the user's corrections applied: manual values win over any source, at full confidence. */
export function applyOverrides(
  tracks: readonly CandidateTrack[],
  overrides: BpmOverrides,
  resolvedAt: string = new Date().toISOString(),
): CandidateTrack[] {
  return tracks.map((track) => {
    const override = overrides[track.id];
    if (!override) return track;
    const key = override.key ?? track.bpm?.key;
    return {
      ...track,
      bpm: {
        bpm: override.bpm,
        ...(key ? { key } : {}),
        source: 'manual',
        confidence: 1,
        resolvedAt,
      },
    };
  });
}
