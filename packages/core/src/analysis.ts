import { correctOctave } from './styles';
import type { CamelotKey, CandidateTrack } from './types';

/** What AlbumWall-DJ keeps from analyzing a track's audio (beat grids are recomputed by the player). */
export interface AudioAnalysisSummary {
  bpm?: number;
  key?: CamelotKey;
  /** 0..1: how clearly the beat stood out. */
  bpmConfidence: number;
  /** 0..1: margin of the key over the runner-up. */
  keyConfidence: number;
  /** ISO 8601 */
  analyzedAt: string;
}

/** Below this the detected key is more a guess than a reading, so it is not used. */
export const MIN_KEY_CONFIDENCE = 0.15;

/**
 * Fills in what a track's metadata lacks (BPM, key or both) from an audio analysis. Tags and the
 * source's own values always win; the analyzed tempo is moved an octave when the track's styles
 * say so (analysis can land on half or double time).
 */
export function withAnalysis(
  track: CandidateTrack,
  analysis: AudioAnalysisSummary,
): CandidateTrack {
  const key =
    analysis.key && analysis.keyConfidence >= MIN_KEY_CONFIDENCE ? analysis.key : undefined;
  if (track.bpm) {
    if (track.bpm.key || !key) return track;
    return { ...track, bpm: { ...track.bpm, key } };
  }
  if (!analysis.bpm) return track;
  const corrected = correctOctave(analysis.bpm, track.styles);
  const confidence = (0.5 + 0.3 * analysis.bpmConfidence) * (corrected.adjusted ? 0.8 : 1);
  return {
    ...track,
    bpm: {
      bpm: Math.round(corrected.bpm * 100) / 100,
      ...(key ? { key } : {}),
      source: 'analysis',
      confidence: Math.round(confidence * 100) / 100,
      ...(corrected.adjusted ? { octaveAdjusted: true } : {}),
      resolvedAt: analysis.analyzedAt,
    },
  };
}
