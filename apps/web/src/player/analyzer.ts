import type { TrackAnalysis } from '@batidj/analysis';
import type { TimelineItem } from '@batidj/core';
import type { BeatGrid } from './beats';
import type { BeatSource } from './engine';

/** Seconds analyzed at each end of a track: where its transitions happen. */
export const WINDOW_SEC = 30;
/** Grids whose beat is less clear than this are not trusted for mixing. */
export const MIN_BEAT_CONFIDENCE = 0.2;
/** Largest disagreement with the catalog's BPM (after half/double) for a grid to count. */
export const MAX_BPM_DISAGREEMENT = 0.04;

export interface DecodedAudio {
  channels: Float32Array[];
  sampleRate: number;
}

/** Fetches and decodes a track (at a low sample rate: enough for rhythm). */
export type AudioDecoder = (url: string) => Promise<DecodedAudio>;
/** Analyzes a stretch of audio, off the main thread in the browser. */
export type WindowAnalyzer = (audio: DecodedAudio, preferredBpm?: number) => Promise<TrackAnalysis>;

/**
 * A grid from an analysis of the stretch starting at `offsetSec`, checked against the catalog's
 * tempo: a result an octave away is scaled (without its rhythm pattern, which no longer fits), and
 * anything else is dropped.
 */
export function gridFrom(
  result: TrackAnalysis,
  offsetSec: number,
  catalogBpm?: number,
): BeatGrid | undefined {
  if (!result.bpm || result.beatSec === undefined) return undefined;
  if (result.bpmConfidence < MIN_BEAT_CONFIDENCE) return undefined;
  let bpm = result.bpm;
  let scaled = false;
  if (catalogBpm) {
    const fit = [1, 2, 0.5].find(
      (m) => Math.abs((result.bpm as number) * m - catalogBpm) / catalogBpm <= MAX_BPM_DISAGREEMENT,
    );
    if (fit === undefined) return undefined;
    bpm = result.bpm * fit;
    scaled = fit !== 1;
  }
  return {
    bpm,
    beatSec: offsetSec + result.beatSec,
    fromSec: offsetSec + result.windowStartSec,
    toSec: offsetSec + result.windowStartSec + result.windowSec,
    ...(result.pattern && !scaled ? { pattern: result.pattern } : {}),
  };
}

function keyOf(item: TimelineItem): string {
  const { track, cueInSec, cueOutSec } = item.entry;
  return `${track.id}|${cueInSec}|${cueOutSec}`;
}

function slice(audio: DecodedAudio, fromSec: number, seconds: number): DecodedAudio {
  const start = Math.max(0, Math.floor(fromSec * audio.sampleRate));
  const end = start + Math.floor(seconds * audio.sampleRate);
  return { channels: audio.channels.map((c) => c.slice(start, end)), sampleRate: audio.sampleRate };
}

/**
 * Beat grids for the player: each prepared entry is fetched, decoded and analyzed at both ends,
 * one track at a time. Failures just leave the entry without grids (its transitions are plain
 * crossfades).
 */
export class AnalyzingBeatSource implements BeatSource {
  private readonly grids = new Map<string, { in?: BeatGrid; out?: BeatGrid }>();
  private readonly requested = new Set<string>();
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly decode: AudioDecoder,
    private readonly analyze: WindowAnalyzer,
  ) {}

  grid(item: TimelineItem, part: 'in' | 'out'): BeatGrid | undefined {
    return this.grids.get(keyOf(item))?.[part];
  }

  prepare(item: TimelineItem): void {
    const key = keyOf(item);
    const url = item.entry.track.streamUrl;
    if (!url || this.requested.has(key)) return;
    this.requested.add(key);
    this.queue = this.queue.then(() => this.run(key, item, url)).catch(() => {});
  }

  /** Resolves once everything prepared so far has been analyzed (for tests). */
  idle(): Promise<void> {
    return this.queue;
  }

  private async run(key: string, item: TimelineItem, url: string): Promise<void> {
    const audio = await this.decode(url);
    const duration = (audio.channels[0]?.length ?? 0) / audio.sampleRate;
    const { cueInSec, cueOutSec } = item.entry;
    const end = Math.min(cueOutSec, duration);
    const seconds = Math.min(WINDOW_SEC, end - cueInSec);
    if (seconds <= 0) return;
    const catalogBpm = item.entry.track.bpm?.bpm;
    const at = async (fromSec: number) =>
      gridFrom(await this.analyze(slice(audio, fromSec, seconds), catalogBpm), fromSec, catalogBpm);
    const grids: { in?: BeatGrid; out?: BeatGrid } = {};
    const inGrid = await at(cueInSec);
    if (inGrid) grids.in = inGrid;
    const outGrid = await at(Math.max(cueInSec, end - seconds));
    if (outGrid) grids.out = outGrid;
    this.grids.set(key, grids);
  }
}
