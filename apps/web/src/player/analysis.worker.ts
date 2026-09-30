import { analyzeAudio } from '@batidj/analysis';

interface Request {
  id: number;
  channels: Float32Array[];
  sampleRate: number;
  preferredBpm?: number;
}

/** Tempo, beat grid and rhythm pattern of one stretch of audio (see analyzer.ts). */
self.onmessage = (event: MessageEvent<Request>) => {
  const { id, channels, sampleRate, preferredBpm } = event.data;
  try {
    const seconds = (channels[0]?.length ?? 0) / sampleRate;
    const result = analyzeAudio(channels, sampleRate, {
      startSec: 0,
      windowSec: seconds,
      ...(preferredBpm ? { preferredBpm } : {}),
    });
    self.postMessage({ id, result });
  } catch (error) {
    self.postMessage({ id, error: String(error) });
  }
};
