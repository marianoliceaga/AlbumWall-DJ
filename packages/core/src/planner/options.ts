import type { PlanEntry } from '../types';

/** Relative weights of the placement cost terms (see docs/architecture.md, «Planificador»). */
export interface CostWeights {
  /** Distance to the target band, as (deviation / tolerance)². */
  bpm: number;
  /** Pull towards the ideal BPM inside a wide band. */
  ideal: number;
  /** Difference between the BPM change and the change the curve asks for. */
  jump: number;
  /** Camelot clash with the previous track. */
  key: number;
  /** Using a neighbouring style instead of a requested one. */
  style: number;
  /** Low confidence in the BPM value. */
  confidence: number;
  /** Segment boundary error, as (error / 90 s)². */
  boundary: number;
  /** Share of the maximum trim used. */
  trim: number;
  /** Seeded jitter so that different seeds give different sessions. */
  noise: number;
  /** A stand-in from outside the chosen playlists instead of a playlist track. */
  fallback: number;
  /** A playlist track of an artist heard a short while ago (other tracks may not repeat). */
  artist: number;
}

export const DEFAULT_WEIGHTS: CostWeights = {
  bpm: 1,
  ideal: 0.3,
  jump: 0.6,
  key: 0.4,
  style: 0.8,
  confidence: 0.3,
  boundary: 4,
  trim: 0.2,
  noise: 0.05,
  fallback: 10,
  artist: 3,
};

/** Boundary accuracy targets from PROMPT.md: ±90 s without trimming, ±10 s with it. */
export const BOUNDARY_TOLERANCE_SEC = 90;
export const TRIMMED_BOUNDARY_TOLERANCE_SEC = 10;

export interface PlannerOptions {
  weights?: Partial<CostWeights>;
  beamWidth?: number;
  childrenPerState?: number;
  /** Planning horizon for continuous sessions. */
  horizonSec?: number;
  /** Entries already played or playing; planning continues after them. */
  prefix?: readonly PlanEntry[];
  /** Tracks the user vetoed. */
  excludeIds?: readonly string[];
  /**
   * Future entries that must stay in the plan, in order and as close as possible to their start
   * times (pinned tracks, or every other track when swapping one). The gaps before them are planned
   * around them.
   */
  anchors?: readonly PlanEntry[];
}
