import { analyzeAudio, analyzeStructure, type StructureOptions } from '@batidj/analysis';

interface Request {
  id: number;
  channels: Float32Array[];
  sampleRate: number;
  preferredBpm?: number;
  /** Present to analyze a whole track's structure instead of the beat of a stretch. */
  structure?: StructureOptions;
}

/** Beat of one stretch of audio, or structure of a whole track (see analyzer.ts). */
self.onmessage = (event: MessageEvent<Request>) => {
  const { id, channels, sampleRate, preferredBpm, structure } = event.data;
  try {
    if (structure) {
      self.postMessage({ id, result: analyzeStructure(channels, sampleRate, structure) });
      return;
    }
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
