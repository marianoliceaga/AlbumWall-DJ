import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import type { AudioAnalysisSummary } from '@batidj/core';
import { archiveAnalysisKey, type AudioAnalyzer, type Cache } from '@batidj/sources';

/** Largest file downloaded for an analysis: about 12 minutes of FLAC. */
const MAX_BYTES = 150 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 120_000;

/** Response headers the browser needs to play and seek. */
const PASSED_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges'];

/** Opens a file of the Archive (or the requested range); undefined when it cannot be served. */
export async function openArchiveStream(
  url: string,
  range: string | undefined,
  signal: AbortSignal,
  fetchAudio: typeof fetch,
) {
  const res = await fetchAudio(url, { signal, ...(range ? { headers: { range } } : {}) }).catch(
    () => undefined,
  );
  if (!res?.ok || !res.body) return undefined;
  const headers: Record<string, string> = {};
  for (const name of PASSED_HEADERS) {
    const value = res.headers.get(name);
    if (value) headers[name] = value;
  }
  return {
    status: res.status,
    headers,
    stream: Readable.fromWeb(res.body as ReadableStream<Uint8Array>),
  };
}

/** Downloads a track to a temporary file, analyzes it and stores the result under its id. */
export async function analyzeArchiveTrack(
  id: string,
  url: string,
  cache: Cache,
  analyze: AudioAnalyzer,
  fetchAudio: typeof fetch,
): Promise<{ analysis: AudioAnalysisSummary; cached: boolean }> {
  const key = archiveAnalysisKey(id);
  const known = cache.get<AudioAnalysisSummary>(key);
  if (known) return { analysis: known, cached: true };
  const audio = await openArchiveStream(
    url,
    undefined,
    AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    fetchAudio,
  );
  if (!audio) throw new Error(`Cannot download ${url}`);
  const folder = await mkdtemp(join(tmpdir(), 'albumwall-archive-'));
  try {
    const path = join(folder, `track${extname(new URL(url).pathname)}`);
    let size = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        done(size > MAX_BYTES ? new Error('File too large') : null, chunk);
      },
    });
    await pipeline(audio.stream, limit, createWriteStream(path));
    const analysis = await analyze(path);
    cache.set(key, analysis);
    return { analysis, cached: false };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
