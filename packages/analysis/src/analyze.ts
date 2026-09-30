import type { CamelotKey } from '@batidj/core';
import { estimateKey } from './key';
import { KEY_RATE, onsetEnvelope, RHYTHM_RATE } from './onset';
import { beatPattern } from './pattern';
import { resample, slice, toMono } from './signal';
import { estimateTempo, type TempoOptions } from './tempo';

export interface TrackAnalysis {
  bpm?: number;
  /**
   * Time of a beat inside the analyzed window, from the start of the track: the anchor of the beat
   * grid. Beats elsewhere are anchor + n × 60 / bpm; the closer to the anchor, the more precise.
   */
  beatSec?: number;
  /** The grid reduced to its first beat at or after the start of the track. */
  firstBeatSec?: number;
  /** Rhythm fingerprint relative to the grid (see beatPattern); used to line up two tracks. */
  pattern?: number[];
  bpmConfidence: number;
  key?: CamelotKey;
  keyConfidence: number;
  /** Part of the track that was analyzed. */
  windowStartSec: number;
  windowSec: number;
}

export interface AnalyzeOptions extends TempoOptions {
  /** Seconds analyzed; the middle of the track by default (intros and outros are often sparse). */
  windowSec?: number;
  startSec?: number;
}

/** Tempo, beat grid and key of decoded audio (one Float32Array per channel). */
export function analyzeAudio(
  channels: readonly Float32Array[],
  sampleRate: number,
  options: AnalyzeOptions = {},
): TrackAnalysis {
  const duration = (channels[0]?.length ?? 0) / sampleRate;
  const windowStartSec = Math.min(
    duration,
    options.startSec ?? Math.max(0, (duration - (options.windowSec ?? 90)) / 2),
  );
  const windowSec = Math.min(options.windowSec ?? 90, duration - windowStartSec);
  const window = toMono(channels.map((c) => slice(c, sampleRate, windowStartSec, windowSec)));
  const rhythm = resample(window, sampleRate, RHYTHM_RATE);
  const env = onsetEnvelope(rhythm, RHYTHM_RATE);
  const tempo = estimateTempo(env, options);
  const key = estimateKey(resample(rhythm, RHYTHM_RATE, KEY_RATE), KEY_RATE);
  const result: TrackAnalysis = {
    bpmConfidence: tempo?.confidence ?? 0,
    keyConfidence: key?.confidence ?? 0,
    windowStartSec,
    windowSec,
  };
  if (tempo) {
    const period = 60 / tempo.bpm;
    result.bpm = tempo.bpm;
    result.beatSec = windowStartSec + tempo.beatSec;
    result.pattern = beatPattern(env, tempo.bpm, tempo.beatSec).map(
      (v) => Math.round(v * 1e4) / 1e4,
    );
    result.firstBeatSec = (((windowStartSec + tempo.firstBeatSec) % period) + period) % period;
  }
  if (key) result.key = key.key;
  return result;
}
