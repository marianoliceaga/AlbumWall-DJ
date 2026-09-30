import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AudioAnalysisSummary } from '@batidj/core';
import { describe, expect, it } from 'vitest';
import {
  analyzeFile,
  analyzeLocalFile,
  LocalLibraryProvider,
  MemoryCache,
  storedAnalysis,
} from '../src/index';
import { kickWav } from './wav';

const AT = '2026-09-30T12:00:00.000Z';

async function folder(files: Record<string, Buffer | string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'batidj-analysis-'));
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(join(root, rel, '..'), { recursive: true });
    await writeFile(join(root, rel), content);
  }
  return root;
}

describe('analyzeFile', () => {
  it('decodes a file and finds its tempo', async () => {
    const root = await folder({ 'beat.wav': kickWav(124, 20) });
    const result = await analyzeFile(join(root, 'beat.wav'), () => new Date(AT));
    expect(Math.abs((result.bpm as number) - 124)).toBeLessThan(0.15);
    expect(result.bpmConfidence).toBeGreaterThan(0.5);
    expect(result.analyzedAt).toBe(AT);
  });

  it('rejects files that are not audio', async () => {
    const root = await folder({ 'fake.mp3': 'not audio at all' });
    await expect(analyzeFile(join(root, 'fake.mp3'))).rejects.toThrow();
  });
});

describe('analyzeLocalFile', () => {
  it('analyzes each version of a file once', async () => {
    const root = await folder({ 'a.wav': 'v1' });
    const path = join(root, 'a.wav');
    const cache = new MemoryCache();
    let calls = 0;
    const analyze = async (): Promise<AudioAnalysisSummary> => {
      calls++;
      return { bpm: 120 + calls, bpmConfidence: 0.9, keyConfidence: 0, analyzedAt: AT };
    };
    expect(await analyzeLocalFile(path, cache, analyze)).toMatchObject({
      cached: false,
      analysis: { bpm: 121 },
    });
    expect(await analyzeLocalFile(path, cache, analyze)).toMatchObject({
      cached: true,
      analysis: { bpm: 121 },
    });
    expect(await storedAnalysis(cache, path)).toMatchObject({ bpm: 121 });
    await writeFile(path, 'version 2');
    expect(await storedAnalysis(cache, path)).toBeUndefined();
    expect(await analyzeLocalFile(path, cache, analyze)).toMatchObject({
      cached: false,
      analysis: { bpm: 122 },
    });
    expect(await analyzeLocalFile(path, cache, analyze, { force: true })).toMatchObject({
      analysis: { bpm: 123 },
    });
    expect(calls).toBe(3);
  });
});

describe('LocalLibraryProvider with analyses', () => {
  it('fills in the tempo the tags lack', async () => {
    const root = await folder({ 'Techno/a.wav': 'a', 'Techno/b.wav': 'b' });
    const analyses = new MemoryCache();
    await analyzeLocalFile(join(root, 'Techno/a.wav'), analyses, async () => ({
      bpm: 64,
      key: '8A',
      bpmConfidence: 0.9,
      keyConfidence: 0.4,
      analyzedAt: AT,
    }));
    const provider = new LocalLibraryProvider(root, {
      analyses,
      readMetadata: async () => ({ genres: [], durationSec: 300 }),
    });
    const { tracks, notes } = await provider.fetchCandidates({ styles: [], allowHalfDouble: true });
    const a = tracks.find((t) => t.id === 'local:Techno/a.wav');
    expect(a?.bpm).toMatchObject({ bpm: 128, key: '8A', source: 'analysis', octaveAdjusted: true });
    expect(tracks.find((t) => t.id === 'local:Techno/b.wav')?.bpm).toBeUndefined();
    expect(notes).toContain('Archivos locales: 1 pistas con el BPM calculado del audio.');
    expect(notes.some((n) => n.includes('batidj analyze'))).toBe(true);
  });
});
