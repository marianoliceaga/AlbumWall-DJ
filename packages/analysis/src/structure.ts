import { beatPhase, downbeatOffset } from './downbeat';
import { firstDrop } from './drop';
import { onsetEnvelope, RHYTHM_RATE } from './onset';
import { findPhrases, type BarGrid, type Phrase } from './phrases';
import { resample, toMono } from './signal';
import { estimateTempo } from './tempo';

/** How a whole track is built, for placing its transitions. */
export interface TrackStructure {
  /** Its phrases, in order; empty when it is too short to tell. */
  phrases: Phrase[];
  /** Its first drop: the first full kick after a build-up or breakdown. */
  dropSec?: number;
  /** Its bars, when it has a clear beat. */
  bars?: BarGrid;
}

export interface StructureOptions {
  /** Tempo known from elsewhere: the track's own is looked for around it. */
  bpm?: number;
  /** The part that plays. */
  fromSec?: number;
  toSec?: number;
}

/** Below this the beat is not clear enough to count bars on. */
const MIN_CONFIDENCE = 0.2;

export function analyzeStructure(
  channels: readonly Float32Array[],
  sampleRate: number,
  options: StructureOptions = {},
): TrackStructure {
  const mono = resample(toMono(channels), sampleRate, RHYTHM_RATE);
  const env = onsetEnvelope(mono, RHYTHM_RATE);
  const { bpm } = options;
  const tempo = estimateTempo(
    env,
    bpm ? { preferredBpm: bpm, minBpm: bpm * 0.96, maxBpm: bpm * 1.04 } : {},
  );
  let bars: BarGrid | undefined;
  if (tempo && tempo.confidence >= MIN_CONFIDENCE) {
    const phase = beatPhase(mono, RHYTHM_RATE, env, tempo.bpm);
    const offset = downbeatOffset(mono, RHYTHM_RATE, tempo.bpm, phase);
    bars = { bpm: tempo.bpm, downbeatSec: phase + (offset * 60) / tempo.bpm };
  }
  const dropSec = firstDrop(
    mono,
    RHYTHM_RATE,
    options.fromSec ?? 0,
    Math.min(options.toSec ?? Number.POSITIVE_INFINITY, mono.length / RHYTHM_RATE),
  );
  return {
    phrases: findPhrases(mono, RHYTHM_RATE, bars),
    ...(dropSec !== undefined ? { dropSec } : {}),
    ...(bars ? { bars } : {}),
  };
}
