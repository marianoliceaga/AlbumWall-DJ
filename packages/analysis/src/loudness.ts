/**
 * Integrated loudness (ITU-R BS.1770-4, as used for LUFS): K-weighting, mean square over 400 ms
 * blocks overlapping by 75 %, an absolute gate at −70 LUFS and a relative gate 10 LU below the
 * loudness of the blocks that passed the first one.
 */

const BLOCK_SEC = 0.4;
const STEP_SEC = 0.1;
const ABSOLUTE_GATE = -70;
const RELATIVE_GATE = -10;

interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/**
 * The two K-weighting stages (a high shelf for the head, a high-pass), designed for any sample
 * rate with the same parameters as the standard's 48 kHz coefficients.
 */
export function kWeighting(sampleRate: number): [Biquad, Biquad] {
  let k = Math.tan((Math.PI * 1681.974450955533) / sampleRate);
  const q1 = 0.7071752369554196;
  const vh = 10 ** (3.999843853973347 / 20);
  const vb = vh ** 0.4996667741545416;
  let a0 = 1 + k / q1 + k * k;
  const shelf: Biquad = {
    b0: (vh + (vb * k) / q1 + k * k) / a0,
    b1: (2 * (k * k - vh)) / a0,
    b2: (vh - (vb * k) / q1 + k * k) / a0,
    a1: (2 * (k * k - 1)) / a0,
    a2: (1 - k / q1 + k * k) / a0,
  };
  k = Math.tan((Math.PI * 38.13547087602444) / sampleRate);
  const q2 = 0.5003270373238773;
  a0 = 1 + k / q2 + k * k;
  const highPass: Biquad = {
    b0: 1,
    b1: -2,
    b2: 1,
    a1: (2 * (k * k - 1)) / a0,
    a2: (1 - k / q2 + k * k) / a0,
  };
  return [shelf, highPass];
}

function filter(samples: ArrayLike<number>, f: Biquad): Float64Array {
  const out = new Float64Array(samples.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i] as number;
    const y = f.b0 * x + f.b1 * x1 + f.b2 * x2 - f.a1 * y1 - f.a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    out[i] = y;
  }
  return out;
}

function filterTwice(samples: Float32Array, [first, second]: [Biquad, Biquad]): Float64Array {
  return filter(filter(samples, first), second);
}

const toLufs = (meanSquare: number) => -0.691 + 10 * Math.log10(meanSquare);

/**
 * Integrated loudness in LUFS of a track, or undefined for silence or audio shorter than one
 * block. Left and right count with weight 1; a single channel counts twice, as it plays from both
 * speakers.
 */
export function integratedLoudness(
  channels: readonly Float32Array[],
  sampleRate: number,
): number | undefined {
  const length = channels[0]?.length ?? 0;
  const block = Math.round(BLOCK_SEC * sampleRate);
  const step = Math.round(STEP_SEC * sampleRate);
  if (length < block) return undefined;
  const weight = channels.length === 1 ? 2 : 1;
  const stages = kWeighting(sampleRate);
  // Running sums of squares per channel make each block's mean square O(1).
  const count = Math.floor((length - block) / step) + 1;
  const blocks = new Float64Array(count);
  for (const channel of channels) {
    const weighted = filterTwice(channel, stages);
    const prefix = new Float64Array(length + 1);
    for (let i = 0; i < length; i++)
      prefix[i + 1] = (prefix[i] as number) + (weighted[i] as number) ** 2;
    for (let j = 0; j < count; j++) {
      const start = j * step;
      const sum = (prefix[start + block] as number) - (prefix[start] as number);
      blocks[j] = (blocks[j] as number) + (weight * sum) / block;
    }
  }
  const gated = (threshold: number) => {
    let sum = 0;
    let n = 0;
    for (const z of blocks) {
      if (z > 0 && toLufs(z) > threshold) {
        sum += z;
        n++;
      }
    }
    return n > 0 ? sum / n : undefined;
  };
  const absolute = gated(ABSOLUTE_GATE);
  if (absolute === undefined) return undefined;
  const relative = gated(toLufs(absolute) + RELATIVE_GATE);
  return relative === undefined ? undefined : toLufs(relative);
}
