import { toMono } from './signal';

/** Where a track can take part in a crossfade: from where it starts sounding to where it stops. */
export interface MixPoints {
  /** First moment the track is audible (leading silence skipped). */
  inSec: number;
  /**
   * Last moment the track is still clearly audible: fade-outs and trailing silence come after it.
   * A crossfade that ends here blends two audible tracks instead of a fade-out with silence.
   */
  outSec: number;
  /** First moment the track plays at its full level: a track that starts with a bang has it near `inSec`. */
  loudSec: number;
  /**
   * Where the sound really stops (trailing silence skipped). Close to `outSec` when the track ends
   * cleanly instead of fading out.
   */
  endSec: number;
}

export interface MixPointOptions {
  /** Level, relative to the track's body, at which the track counts as started. */
  inDb?: number;
  /** Level, relative to the track's body, below which the track counts as fading out. */
  outDb?: number;
}

const WINDOW_SEC = 0.5;
/** Windows averaged when looking for the end, so a single quiet beat does not end the track. */
const SMOOTH_WINDOWS = 4;
/** Shortest stretch between both points for them to be trusted. */
const MIN_PLAYABLE_SEC = 30;

/**
 * Finds where a track starts and stops being audible, from its loudness every half second. The
 * reference is the track's typical level (70th percentile of the windows), so quiet intros, breaks
 * and outros do not move it. Undefined for silence or very short audio.
 */
export function mixPoints(
  channels: readonly Float32Array[],
  sampleRate: number,
  options: MixPointOptions = {},
): MixPoints | undefined {
  const { inDb = -30, outDb = -12 } = options;
  const mono = toMono(channels);
  const size = Math.max(1, Math.round(WINDOW_SEC * sampleRate));
  const count = Math.floor(mono.length / size);
  if (count * WINDOW_SEC < MIN_PLAYABLE_SEC) return undefined;
  const rms = new Float64Array(count);
  for (let w = 0; w < count; w++) {
    let sum = 0;
    for (let i = w * size; i < (w + 1) * size; i++) sum += (mono[i] as number) ** 2;
    rms[w] = Math.sqrt(sum / size);
  }
  const reference = [...rms].sort((a, b) => a - b)[Math.floor(count * 0.7)] as number;
  if (reference <= 1e-6) return undefined;

  const startLevel = reference * 10 ** (inDb / 20);
  const first = rms.findIndex((v) => v >= startLevel);

  const endLevel = reference * 10 ** (outDb / 20);
  const loud = rms.findIndex((v) => v >= endLevel);
  let sounding = count - 1;
  while (sounding > 0 && (rms[sounding] as number) < startLevel) sounding--;
  let last = -1;
  for (let w = count - 1; w >= 0 && last < 0; w--) {
    let sum = 0;
    let n = 0;
    for (let k = Math.max(0, w - SMOOTH_WINDOWS + 1); k <= w; k++, n++) sum += rms[k] as number;
    if (sum / n >= endLevel) last = w;
  }
  if (first < 0 || last < 0) return undefined;
  // The smoothing lags behind: don't let it carry the end into silence.
  while (last > first && (rms[last] as number) < endLevel / 4) last--;
  const inSec = first * WINDOW_SEC;
  const outSec = (last + 1) * WINDOW_SEC;
  if (outSec - inSec < MIN_PLAYABLE_SEC) return undefined;
  return {
    inSec,
    outSec,
    loudSec: Math.max(inSec, loud * WINDOW_SEC),
    endSec: Math.max(outSec, (sounding + 1) * WINDOW_SEC),
  };
}
