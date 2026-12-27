import type { TrackAnalysis, TrackStructure } from '@batidj/analysis';
import {
  UnplayableError,
  type AudioDecoder,
  type DecodedAudio,
  type StructureAnalyzer,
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
  result?: TrackAnalysis | TrackStructure;
  error?: string;
}

/** Runs the analyses in a Web Worker so that the page and the player's clock never stall. */
export function workerAnalyzer(): { window: WindowAnalyzer; structure: StructureAnalyzer } {
  let worker: Worker | undefined;
  let nextId = 0;
  const pending = new Map<number, { resolve: (r: never) => void; reject: (e: Error) => void }>();
  const start = () => {
    const w = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (event: MessageEvent<Reply>) => {
      const { id, result, error } = event.data;
      const job = pending.get(id);
      pending.delete(id);
      if (result) job?.resolve(result as never);
      else job?.reject(new Error(error ?? 'analysis failed'));
    };
    w.onerror = () => {
      for (const job of pending.values()) job.reject(new Error('analysis worker failed'));
      pending.clear();
      worker = undefined;
    };
    return w;
  };
  const send = <T>(audio: DecodedAudio, request: object) =>
    new Promise<T>((resolve, reject) => {
      worker ??= start();
      const id = nextId++;
      pending.set(id, { resolve, reject });
      worker.postMessage(
        { id, ...audio, ...request },
        audio.channels.map((c) => c.buffer as ArrayBuffer),
      );
    });
  return {
    window: (audio, preferredBpm) =>
      send<TrackAnalysis>(audio, preferredBpm ? { preferredBpm } : {}),
    structure: (audio, options) => send<TrackStructure>(audio, { structure: options }),
  };
}
