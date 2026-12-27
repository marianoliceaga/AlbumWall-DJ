// Domain model. Times are in seconds throughout core; milliseconds only exist at the Spotify boundary.
// See docs/architecture.md ("Modelo de dominio") for the design rationale.

export type BpmSpec =
  | { kind: 'fixed'; bpm: number }
  | { kind: 'ramp'; from: number; to: number }
  | { kind: 'range'; min: number; max: number };

export interface SegmentSpec {
  durationSec: number;
  bpm: BpmSpec;
  /** Overrides SessionSpec.styles for this segment when present. */
  styles?: string[];
}

export type CurveShape = 'asc' | 'flat' | 'desc' | 'wave';

export interface SessionSpec {
  /** Normalized style names; empty means "use the user's library". */
  styles: string[];
  /** Hard filter on effective BPM. */
  bpmRange?: { min: number; max: number };
  /** Total length for modes without segments. */
  durationSec?: number | 'infinite';
  segments?: SegmentSpec[];
  shape: CurveShape;
  bpmTolerancePct: number;
  allowHalfDouble: boolean;
  /** 0 disables trimming. */
  maxTrimSec: number;
  /**
   * Seconds each transition overlaps the next track (0 = back to back). The planner counts every
   * track as its length minus this, so segment boundaries stay right once fades are applied.
   */
  crossfadeSec: number;
  seed: number;
  /**
   * Playlist session: the tracks that are not `fallback` come from the chosen playlists. They are
   * not held to `bpmRange` (the curve still applies), and without a BPM the curve follows them.
   */
  playlist?: boolean;
}

/** Acceptable BPM band at a given instant, with the preferred value inside it. */
export interface TargetPoint {
  ideal: number;
  min: number;
  max: number;
}

export interface TargetCurve {
  /** Planning length; for infinite sessions, the planning horizon. */
  durationSec: number;
  infinite: boolean;
  /** Absolute cumulative segment end times; the last one equals durationSec. */
  boundariesSec: number[];
  at(tSec: number): TargetPoint;
  segmentAt(tSec: number): number;
}

type CamelotNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
/** Camelot wheel notation: A = minor, B = major. */
export type CamelotKey = `${CamelotNumber}${'A' | 'B'}`;

export type BpmSource =
  'manual' | 'audius' | 'tags' | 'getsongbpm' | 'deezer' | 'analysis' | 'synthetic';

/** Where a track comes from; decides how it is played (see providers.ts). */
export type ProviderId = 'synthetic' | 'audius' | 'archive' | 'local' | 'spotify';

export interface BpmInfo {
  bpm: number;
  key?: CamelotKey;
  source: BpmSource;
  /** 0..1 */
  confidence: number;
  /** Set when the value was corrected ×2 or ×½ using the style's typical tempo range. */
  octaveAdjusted?: boolean;
  /** ISO 8601 */
  resolvedAt: string;
}

export interface CandidateTrack {
  /** Unique across providers, prefixed with the provider ("audius:…", "local:…"). */
  id: string;
  provider: ProviderId;
  uri: string;
  title: string;
  artists: string[];
  durationSec: number;
  imageUrl?: string;
  /** Page of the track on its service, for attribution. */
  externalUrl?: string;
  /** Where the player fetches the audio; absent when the track cannot be played (synthetic). */
  streamUrl?: string;
  /** Styles of the searches that found this track, plus its own genre tags. */
  styles: string[];
  /** The source says nothing about its genre: a style filter must not leave it out. */
  genreUnknown?: boolean;
  /** A stand-in from outside the chosen playlists: planned only when no playlist track fits. */
  fallback?: boolean;
  /** Licence to show with the track ("CC BY 4.0"), when the source gives one. */
  license?: string;
  bpm?: BpmInfo;
}

export type TempoFactor = 0.5 | 1 | 2;

export interface PlanEntry {
  track: CandidateTrack;
  /** Start time within the session. */
  startSec: number;
  /** Play window inside the track; 0 and durationSec when untrimmed. */
  cueInSec: number;
  cueOutSec: number;
  effectiveBpm: number;
  tempoFactor: TempoFactor;
  targetBpm: number;
  deviationPct: number;
  segmentIndex: number;
  pinned: boolean;
}

export type PlanWarningCode =
  | 'relaxed'
  | 'incomplete'
  | 'boundary-off'
  | 'missing-bpm'
  | 'horizon'
  | 'short-segment'
  | 'ignored-option';

export interface PlanWarning {
  code: PlanWarningCode;
  /** User-facing, in Spanish. */
  message: string;
  segmentIndex?: number;
}

export interface SegmentSummary {
  requestedEndSec: number;
  actualEndSec: number;
  meanBpm: number;
}

export interface MixPlan {
  /** Planned length; for infinite sessions, the planning horizon. */
  durationSec: number;
  infinite: boolean;
  /** Overlap between consecutive tracks the plan was built for. */
  crossfadeSec: number;
  entries: PlanEntry[];
  segments: SegmentSummary[];
  warnings: PlanWarning[];
  /** Relaxation steps applied, in order (see RelaxationStep). */
  relaxations: string[];
  seed: number;
}
