/** Averages channels into one. */
export function toMono(channels: readonly Float32Array[]): Float32Array {
  const first = channels[0];
  if (!first) return new Float32Array(0);
  if (channels.length === 1) return first;
  const out = new Float32Array(first.length);
  for (const ch of channels)
    for (let i = 0; i < out.length; i++) out[i] = (out[i] as number) + (ch[i] ?? 0);
  for (let i = 0; i < out.length; i++) out[i] = (out[i] as number) / channels.length;
  return out;
}

/**
 * Downsamples by averaging each output sample's span of input (a box low-pass, enough for rhythm
 * and pitch-class analysis) and interpolating between spans.
 */
export function resample(samples: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return samples;
  const ratio = fromRate / toRate;
  const length = Math.floor(samples.length / ratio);
  const out = new Float32Array(length);
  const span = Math.max(1, Math.round(ratio));
  for (let i = 0; i < length; i++) {
    const center = Math.floor(i * ratio);
    let sum = 0;
    let count = 0;
    for (let j = center - (span >> 1); j <= center + (span >> 1); j++) {
      if (j >= 0 && j < samples.length) {
        sum += samples[j] as number;
        count++;
      }
    }
    out[i] = count > 0 ? sum / count : 0;
  }
  return out;
}

export function slice(
  samples: Float32Array,
  rate: number,
  fromSec: number,
  seconds: number,
): Float32Array {
  const start = Math.max(0, Math.floor(fromSec * rate));
  return samples.subarray(start, Math.min(samples.length, start + Math.floor(seconds * rate)));
}
