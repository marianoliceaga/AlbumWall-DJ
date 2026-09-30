import { readFile, stat } from 'node:fs/promises';
import { analyzeAudio } from '@batidj/analysis';
import type { AudioAnalysisSummary } from '@batidj/core';
import type { Cache } from '../cache';

/** Decodes and analyzes one audio file. */
export type AudioAnalyzer = (path: string) => Promise<AudioAnalysisSummary>;

/** Tempo and key of a file: decodes it (MP3, FLAC, Ogg, WAV, AIFF, M4A…) and analyzes 90 s from the middle. */
export async function analyzeFile(
  path: string,
  now: () => Date = () => new Date(),
): Promise<AudioAnalysisSummary> {
  const { default: decode } = await import('audio-decode');
  const audio = await decode(await readFile(path));
  const result = analyzeAudio(audio.channelData, audio.sampleRate);
  return {
    ...(result.bpm ? { bpm: result.bpm } : {}),
    ...(result.key ? { key: result.key } : {}),
    bpmConfidence: Math.round(result.bpmConfidence * 100) / 100,
    keyConfidence: Math.round(result.keyConfidence * 100) / 100,
    analyzedAt: now().toISOString(),
  };
}

/** Analyses are kept per file version: editing or replacing the file makes them stale. */
export function analysisKey(path: string, info: { size: number; mtimeMs: number }): string {
  return `analysis:${path}:${info.size}:${info.mtimeMs}`;
}

/** Analyses already stored for this version of the file, if any. */
export async function storedAnalysis(
  cache: Cache,
  path: string,
): Promise<AudioAnalysisSummary | undefined> {
  return cache.get<AudioAnalysisSummary>(analysisKey(path, await stat(path)));
}

/**
 * The analysis of a local file, from `cache` when this version of it was analyzed before;
 * otherwise it is analyzed and stored (call `cache.flush()` afterwards to persist).
 */
export async function analyzeLocalFile(
  path: string,
  cache: Cache,
  analyze: AudioAnalyzer = analyzeFile,
  options: { force?: boolean } = {},
): Promise<{ analysis: AudioAnalysisSummary; cached: boolean }> {
  const key = analysisKey(path, await stat(path));
  const known = options.force ? undefined : cache.get<AudioAnalysisSummary>(key);
  if (known) return { analysis: known, cached: true };
  const analysis = await analyze(path);
  cache.set(key, analysis);
  return { analysis, cached: false };
}
