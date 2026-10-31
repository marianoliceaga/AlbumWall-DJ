import type { TrackAnalysis } from '@batidj/analysis';
import {
  UnplayableError,
  type AudioDecoder,
  type DecodedAudio,
  type WindowAnalyzer,
} from './analyzer';

/** Sample rate for analysis: rhythm needs no more (see RHYTHM_RATE). */
const ANALYSIS_RATE = 22050;

/** Downloads a whole track and lets the browser decode (and resample) it. */
export const decodeForAnalysis: AudioDecoder = async (url) => {
  let res: Response;
  try {
    res = await fetch(url);
  } catch (error) {
    throw new UnplayableError(`No se pudo descargar: ${String(error)}`);
  }
  if (!res.ok) throw new UnplayableError(`HTTP ${res.status}`);
  const context = new OfflineAudioContext(1, 1, ANALYSIS_RATE);
  const buffer = await context.decodeAudioData(await res.arrayBuffer());
  return {
    channels: Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c)),
    sampleRate: buffer.sampleRate,
  };
};

interface Reply {
  id: number;
  result?: TrackAnalysis;
  error?: string;
}

/** Runs analyzeAudio in a Web Worker so that the page and the player's clock never stall. */
export function workerAnalyzer(): WindowAnalyzer {
  let worker: Worker | undefined;
  let nextId = 0;
  const pending = new Map<
    number,
    { resolve: (r: TrackAnalysis) => void; reject: (e: Error) => void }
  >();
  const start = () => {
    const w = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (event: MessageEvent<Reply>) => {
      const { id, result, error } = event.data;
      const job = pending.get(id);
      pending.delete(id);
      if (result) job?.resolve(result);
      else job?.reject(new Error(error ?? 'analysis failed'));
    };
    w.onerror = () => {
      for (const job of pending.values()) job.reject(new Error('analysis worker failed'));
      pending.clear();
      worker = undefined;
    };
    return w;
  };
  return (audio: DecodedAudio, preferredBpm?: number) =>
    new Promise<TrackAnalysis>((resolve, reject) => {
      worker ??= start();
      const id = nextId++;
      pending.set(id, { resolve, reject });
      worker.postMessage(
        { id, ...audio, ...(preferredBpm ? { preferredBpm } : {}) },
        audio.channels.map((c) => c.buffer as ArrayBuffer),
      );
    });
}
