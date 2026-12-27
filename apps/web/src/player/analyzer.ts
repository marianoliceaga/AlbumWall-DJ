import {
  integratedLoudness,
  mixPoints,
  type MixPoints,
  toMono,
  type StructureOptions,
  type TrackAnalysis,
  type TrackStructure,
} from '@batidj/analysis';
import type { TimelineItem } from '@batidj/core';
import { alignToBars, type BeatGrid } from './beats';
import type { BeatSource } from './engine';

/** Seconds analyzed at each end of a track: where its transitions happen. */
export const WINDOW_SEC = 40;
/** The same at the end of a track whose phrases are known: it may leave earlier, on one of them. */
export const PHRASE_WINDOW_SEC = 70;
/** Grids whose beat is less clear than this are not trusted for mixing. */
export const MIN_BEAT_CONFIDENCE = 0.2;
/** Largest disagreement with the catalog's BPM (after half/double) for a grid to count. */
export const MAX_BPM_DISAGREEMENT = 0.04;

export interface DecodedAudio {
  channels: Float32Array[];
  sampleRate: number;
}

/**
 * The audio could not be fetched at all (network error or an HTTP error status): unlike a decoding
 * problem, it means the player will not be able to play it either.
 */
export class UnplayableError extends Error {
  override readonly name = 'UnplayableError';
}

/** Fetches and decodes a track (at a low sample rate: enough for rhythm). */
export type AudioDecoder = (url: string) => Promise<DecodedAudio>;
/** Analyzes a stretch of audio, off the main thread in the browser. */
export type WindowAnalyzer = (audio: DecodedAudio, preferredBpm?: number) => Promise<TrackAnalysis>;
/** Finds the phrases and the first drop of a whole track, off the main thread in the browser. */
export type StructureAnalyzer = (
  audio: DecodedAudio,
  options: StructureOptions,
) => Promise<TrackStructure>;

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
 * What the player learns about each prepared entry: where it is audible (so crossfades skip
 * fade-outs and silence), how loud it is (to level it) and its beat grids at both ends. Entries are fetched, decoded and analyzed
 * one at a time; failures leave an entry with nothing (its transitions follow the plan).
 */
export class AnalyzingBeatSource implements BeatSource {
  private readonly grids = new Map<string, { in?: BeatGrid; out?: BeatGrid }>();
  private readonly points = new Map<string, MixPoints>();
  private readonly loudnesses = new Map<string, number>();
  private readonly structures = new Map<string, TrackStructure>();
  private readonly unplayables = new Set<string>();
  private readonly requested = new Set<string>();
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly decode: AudioDecoder,
    private readonly analyze: WindowAnalyzer,
    private readonly analyzeStructure?: StructureAnalyzer,
  ) {}

  grid(item: TimelineItem, part: 'in' | 'out'): BeatGrid | undefined {
    return this.grids.get(keyOf(item))?.[part];
  }

  cues(item: TimelineItem): MixPoints | undefined {
    return this.points.get(keyOf(item));
  }

  loudness(item: TimelineItem): number | undefined {
    return this.loudnesses.get(keyOf(item));
  }

  structure(item: TimelineItem): TrackStructure | undefined {
    return this.structures.get(keyOf(item));
  }

  unplayable(item: TimelineItem): boolean {
    return this.unplayables.has(keyOf(item));
  }

  prepare(item: TimelineItem): void {
    const key = keyOf(item);
    const url = item.entry.track.streamUrl;
    if (!url || this.requested.has(key)) return;
    this.requested.add(key);
    this.queue = this.queue
      .then(() => this.run(key, item, url))
      .catch((error: unknown) => {
        if (error instanceof UnplayableError) this.unplayables.add(key);
      });
  }

  /** Resolves once everything prepared so far has been analyzed (for tests). */
  idle(): Promise<void> {
    return this.queue;
  }

  private async run(key: string, item: TimelineItem, url: string): Promise<void> {
    const audio = await this.decode(url);
    const duration = (audio.channels[0]?.length ?? 0) / audio.sampleRate;
    const points = mixPoints(audio.channels, audio.sampleRate);
    if (points) this.points.set(key, points);
    // Over the part that plays (its cue points), for the track's leveling.
    const from = Math.floor(item.entry.cueInSec * audio.sampleRate);
    const to = Math.floor(Math.min(item.entry.cueOutSec, duration) * audio.sampleRate);
    const played = audio.channels.map((c) => c.subarray(from, to));
    const lufs = integratedLoudness(played, audio.sampleRate);
    if (lufs !== undefined) this.loudnesses.set(key, lufs);
    // The grids are measured where the transitions will happen: at the audible start and end.
    const start = Math.max(item.entry.cueInSec, points?.inSec ?? 0);
    const end = Math.min(
      item.entry.cueOutSec,
      duration,
      points?.outSec ?? Number.POSITIVE_INFINITY,
    );
    const seconds = Math.min(WINDOW_SEC, end - start);
    if (seconds <= 0) return;
    const catalogBpm = item.entry.track.bpm?.bpm;
    const at = async (fromSec: number, length = seconds) =>
      gridFrom(await this.analyze(slice(audio, fromSec, length), catalogBpm), fromSec, catalogBpm);
    const grids: { in?: BeatGrid; out?: BeatGrid } = {};
    const inGrid = await at(start);
    if (inGrid) grids.in = inGrid;
    const outGrid = await at(Math.max(start, end - seconds));
    if (outGrid) grids.out = outGrid;
    this.grids.set(key, grids);
    if (!this.analyzeStructure) return;

    // Then the whole track, which takes longer: its phrases, its first drop and its bars.
    const mono = { channels: [toMono(audio.channels).slice()], sampleRate: audio.sampleRate };
    const structure = await this.analyzeStructure(mono, {
      ...(catalogBpm ? { bpm: grids.out?.bpm ?? grids.in?.bpm ?? catalogBpm } : {}),
      fromSec: start,
      toSec: end,
    });
    const longer = Math.min(PHRASE_WINDOW_SEC, end - start);
    // A long stretch may hold a breakdown that hides the beat: the shorter one stays then.
    const longGrid = longer > seconds ? await at(end - longer, longer) : undefined;
    const out = longGrid ?? grids.out;
    this.grids.set(key, {
      ...(grids.in ? { in: alignToBars(grids.in, structure.bars) } : {}),
      ...(out ? { out: alignToBars(out, structure.bars) } : {}),
    });
    this.structures.set(key, structure);
  }
}
