import { alignPatterns, PATTERN_STEPS } from '@batidj/analysis';

/** Where the beats of a track fall, measured on part of it. */
export interface BeatGrid {
  /** Tempo of the track itself (at playback rate 1). */
  bpm: number;
  /** Time of one beat, in seconds into the track. */
  beatSec: number;
  /** The stretch of the track the grid was measured on; it holds a little beyond. */
  fromSec: number;
  toSec: number;
  /** Rhythm fingerprint (see beatPattern) to tell beats from off-beats between two tracks. */
  pattern?: number[];
}

/** Largest tempo change applied to line up two tracks (DJ pitch faders usually go to ±8 %). */
export const MAX_RATE_CHANGE = 0.08;
/** How far outside its measured stretch a grid is still trusted. */
export const GRID_MARGIN_SEC = 10;

export function gridCovers(grid: BeatGrid, positionSec: number): boolean {
  return (
    positionSec >= grid.fromSec - GRID_MARGIN_SEC && positionSec <= grid.toSec + GRID_MARGIN_SEC
  );
}

/**
 * The grid moved half a beat when the bars of the whole track say that it sat on the off-beats
 * (a window alone cannot always tell), so that phrases can be counted on it.
 */
export function alignToBars(
  grid: BeatGrid,
  bars: { bpm: number; downbeatSec: number } | undefined,
): BeatGrid {
  if (!bars || Math.abs(bars.bpm - grid.bpm) / grid.bpm > 0.005) return grid;
  const off = wrapBeats((grid.beatSec - bars.downbeatSec) / (60 / bars.bpm));
  if (Math.abs(off) < 0.35) return grid;
  const { pattern } = grid;
  const half = PATTERN_STEPS / 2;
  return {
    ...grid,
    beatSec: grid.beatSec + 30 / grid.bpm,
    // Each band's sixteen steps start half a beat later too.
    ...(pattern
      ? {
          pattern: pattern.map((_, i) => {
            const step = i % PATTERN_STEPS;
            return pattern[i - step + ((step + half) % PATTERN_STEPS)] as number;
          }),
        }
      : {}),
  };
}

/** Wraps a phase difference to [-0.5, 0.5) beats. */
export function wrapBeats(beats: number): number {
  return beats - Math.floor(beats + 0.5);
}

/** A matched pair: how the incoming track must play for its beats to land on the outgoing's. */
export interface BeatMatch {
  /** Playback rate for the incoming track. */
  rate: number;
  /** Incoming beat period in its own media seconds (a half-time track counts half beats). */
  periodSec: number;
  /** Incoming grid anchor, moved half a beat when its rhythm pattern says the grid sat on off-beats. */
  anchorSec: number;
}

/**
 * Tempo match between the outgoing track (playing at `outRate`) and the incoming one: the rate the
 * incoming needs, allowing half and double time. Undefined when that takes more than MAX_RATE_CHANGE.
 */
export function matchBeats(
  out: BeatGrid,
  outRate: number,
  incoming: BeatGrid,
): BeatMatch | undefined {
  const outBpm = out.bpm * outRate;
  let best: { rate: number; multiple: number } | undefined;
  for (const multiple of [1, 2, 0.5]) {
    const rate = outBpm / (incoming.bpm * multiple);
    if (!best || Math.abs(rate - 1) < Math.abs(best.rate - 1)) best = { rate, multiple };
  }
  if (!best || Math.abs(best.rate - 1) > MAX_RATE_CHANGE) return undefined;
  const periodSec = 60 / (incoming.bpm * best.multiple);
  let shiftBeats = 0;
  if (best.multiple === 1 && out.pattern && incoming.pattern) {
    const aligned = alignPatterns(out.pattern, incoming.pattern);
    if (aligned.margin >= 0.1) shiftBeats = aligned.shiftBeats;
  }
  return { rate: best.rate, periodSec, anchorSec: incoming.beatSec + shiftBeats * periodSec };
}

/**
 * How far the incoming beats are ahead (positive) or behind the outgoing ones, in wall-clock
 * seconds, given both media positions.
 */
export function phaseErrorSec(
  out: BeatGrid,
  outRate: number,
  outPositionSec: number,
  match: BeatMatch,
  inPositionSec: number,
): number {
  const outPeriod = 60 / out.bpm;
  const outPhase = (outPositionSec - out.beatSec) / outPeriod;
  const inPhase = (inPositionSec - match.anchorSec) / match.periodSec;
  return wrapBeats(inPhase - outPhase) * (outPeriod / outRate);
}

/** First position at or after `fromSec` where the incoming track is in phase with the outgoing one. */
export function alignedStart(
  out: BeatGrid,
  outPositionSec: number,
  match: BeatMatch,
  fromSec: number,
): number {
  const outPhase = (outPositionSec - out.beatSec) / (60 / out.bpm);
  const frac = outPhase - Math.floor(outPhase);
  const k = Math.ceil((fromSec - match.anchorSec) / match.periodSec - frac - 1e-9);
  return match.anchorSec + (k + frac) * match.periodSec;
}
