import { stft } from './fft';

/** Rate for rhythm analysis: keeps hi-hats (up to ~11 kHz), which help tell beats from off-beats. */
export const RHYTHM_RATE = 22050;
/** Rate for key analysis: enough for pitch classes up to ~2 kHz. */
export const KEY_RATE = 11025;

export interface OnsetEnvelope {
  /** Onset strength per frame over the whole spectrum, normalized to a maximum of 1. */
  values: Float64Array;
  /** The same per band: bass (kicks, bass lines), mids (snares, claps, synths), highs (hi-hats). */
  bands: [Float64Array, Float64Array, Float64Array];
  /** Frames per second. */
  fps: number;
  /** Time of frame 0 relative to the start of the analyzed samples. */
  offsetSec: number;
}

const FRAME = 1024;
const HOP = 256;
const BAND_EDGES = [0, 180, 2000, Number.POSITIVE_INFINITY];

/**
 * Spectral flux: how much log-magnitude rises from one frame to the next, summed over bins (and
 * per band). Peaks mark note and drum attacks. A one-second moving average is subtracted so that
 * only local attacks remain.
 */
export function onsetEnvelope(samples: Float32Array, rate: number = RHYTHM_RATE): OnsetEnvelope {
  const bins = FRAME / 2;
  const bandOf = new Uint8Array(bins + 1);
  for (let k = 0; k <= bins; k++) {
    const f = (k * rate) / FRAME;
    bandOf[k] = BAND_EDGES.findIndex((edge, i) => f >= edge && f < (BAND_EDGES[i + 1] as number));
  }
  const frames = Math.max(0, Math.floor((samples.length - FRAME) / HOP) + 1);
  const flux = new Float64Array(frames);
  const bandFlux = [
    new Float64Array(frames),
    new Float64Array(frames),
    new Float64Array(frames),
  ] as const;
  let previous: Float64Array | undefined;
  stft(samples, FRAME, HOP, (i, mags) => {
    const current = new Float64Array(bins + 1);
    let sum = 0;
    for (let k = 1; k <= bins; k++) {
      const v = Math.log1p(1000 * (mags[k] as number));
      current[k] = v;
      if (previous) {
        const rise = Math.max(0, v - (previous[k] as number));
        sum += rise;
        const band = bandFlux[bandOf[k] as number];
        if (band) band[i] = (band[i] as number) + rise;
      }
    }
    flux[i] = sum;
    previous = current;
  });
  const fps = rate / HOP;
  return {
    values: detrend(flux, fps),
    bands: [detrend(bandFlux[0], fps), detrend(bandFlux[1], fps), detrend(bandFlux[2], fps)],
    fps,
    offsetSec: FRAME / 2 / rate,
  };
}

/** Subtracts a one-second moving average, keeps the positive part and normalizes to 1. */
function detrend(flux: Float64Array, fps: number): Float64Array {
  const frames = flux.length;
  const half = Math.round(fps / 2);
  const values = new Float64Array(frames);
  let running = 0;
  let lo = 0;
  let hi = -1;
  let max = 0;
  for (let i = 0; i < frames; i++) {
    while (hi < Math.min(frames - 1, i + half)) running += flux[++hi] as number;
    while (lo < i - half) running -= flux[lo++] as number;
    const v = Math.max(0, (flux[i] as number) - running / (hi - lo + 1));
    values[i] = v;
    if (v > max) max = v;
  }
  if (max > 0) for (let i = 0; i < frames; i++) values[i] = (values[i] as number) / max;
  return values;
}
