/**
 * The session's master bus: a gentle "glue" compressor followed by a lookahead limiter whose
 * ceiling no sample ever exceeds. Pure DSP on blocks of samples, run in an AudioWorklet
 * (master.worklet.ts) and tested directly.
 */

export interface DynamicsOptions {
  /** Highest sample level that leaves the limiter, in dBFS. */
  ceilingDb: number;
  /** Compressor threshold (dBFS of the short-term RMS level), ratio and soft knee width. */
  thresholdDb: number;
  ratio: number;
  kneeDb: number;
  attackSec: number;
  releaseSec: number;
  /** Window of the compressor's RMS detector. */
  rmsSec: number;
  /** How far ahead the limiter looks, and how fast it lets go. */
  lookaheadSec: number;
  limiterReleaseSec: number;
}

/** Peak ceiling −3 dBFS; about 2:1 above −18 dBFS RMS: a few dB off the loudest passages. */
export const MASTER_DYNAMICS: DynamicsOptions = {
  ceilingDb: -3,
  thresholdDb: -18,
  ratio: 2,
  kneeDb: 6,
  attackSec: 0.02,
  releaseSec: 0.25,
  rmsSec: 0.05,
  lookaheadSec: 0.005,
  limiterReleaseSec: 0.08,
};

const coefficient = (seconds: number, sampleRate: number) =>
  Math.exp(-1 / Math.max(1, seconds * sampleRate));

const toDb = (gain: number) => 20 * Math.log10(Math.max(gain, 1e-12));
const fromDb = (db: number) => 10 ** (db / 20);

/** Gain reduction (dB, ≤ 0) of a soft-knee compressor for an input level. */
export function compressorCurve(levelDb: number, o: DynamicsOptions): number {
  const over = levelDb - o.thresholdDb;
  const slope = 1 / o.ratio - 1;
  if (2 * over < -o.kneeDb) return 0;
  if (2 * over > o.kneeDb) return slope * over;
  return (slope * (over + o.kneeDb / 2) ** 2) / (2 * o.kneeDb);
}

export class MasterDynamics {
  private readonly ceiling: number;
  private readonly delay: number;
  private readonly rmsCoef: number;
  private readonly attackCoef: number;
  private readonly releaseCoef: number;
  private readonly limiterReleaseCoef: number;
  // Compressor state.
  private meanSquare = 0;
  private reductionDb = 0;
  // Limiter state: delay lines, a monotonic queue for the window minimum and a running sum.
  private readonly lineL: Float32Array;
  private readonly lineR: Float32Array;
  private readonly needed: Float64Array;
  private readonly minQueue: Int32Array;
  private queueHead = 0;
  private queueTail = 0;
  private readonly mins: Float64Array;
  private minSum: number;
  private envelope = 1;
  private n = 0;

  constructor(
    sampleRate: number,
    private readonly options: DynamicsOptions = MASTER_DYNAMICS,
  ) {
    this.ceiling = fromDb(options.ceilingDb);
    this.delay = Math.max(1, Math.round(options.lookaheadSec * sampleRate));
    this.rmsCoef = coefficient(options.rmsSec, sampleRate);
    this.attackCoef = coefficient(options.attackSec, sampleRate);
    this.releaseCoef = coefficient(options.releaseSec, sampleRate);
    this.limiterReleaseCoef = coefficient(options.limiterReleaseSec, sampleRate);
    const size = this.delay + 1;
    this.lineL = new Float32Array(size);
    this.lineR = new Float32Array(size);
    this.needed = new Float64Array(size).fill(1);
    this.minQueue = new Int32Array(size + 1);
    this.mins = new Float64Array(size).fill(1);
    this.minSum = size;
  }

  /** Samples between input and output (the limiter's lookahead). */
  get latency(): number {
    return this.delay;
  }

  /**
   * Processes one block. `enabled` false passes the audio through untouched, with the same delay,
   * so that switching never makes it jump.
   */
  process(
    inL: Float32Array,
    inR: Float32Array,
    outL: Float32Array,
    outR: Float32Array,
    enabled: boolean,
  ): void {
    const o = this.options;
    const size = this.delay + 1;
    for (let i = 0; i < inL.length; i++) {
      let l = inL[i] as number;
      let r = inR[i] as number;
      // Compressor: stereo-linked RMS level, soft-knee curve, attack/release on the reduction.
      this.meanSquare = this.rmsCoef * this.meanSquare + (1 - this.rmsCoef) * 0.5 * (l * l + r * r);
      const target = compressorCurve(toDb(Math.sqrt(this.meanSquare)), o);
      const c = target < this.reductionDb ? this.attackCoef : this.releaseCoef;
      this.reductionDb = c * this.reductionDb + (1 - c) * target;
      if (enabled) {
        const g = fromDb(this.reductionDb);
        l *= g;
        r *= g;
      }
      // Limiter. The gain each sample needs, the minimum of that over the lookahead window, and
      // the average of those minimums over the window again: when a sample leaves the delay line
      // every minimum in the average already includes its own need, so it never exceeds the ceiling.
      const slot = this.n % size;
      const peak = Math.max(Math.abs(l), Math.abs(r));
      const need = peak > this.ceiling ? this.ceiling / peak : 1;
      this.needed[slot] = need;
      const queue = this.minQueue;
      const qsize = queue.length;
      while (
        this.queueTail !== this.queueHead &&
        (this.needed[(queue[(this.queueTail - 1 + qsize) % qsize] as number) % size] as number) >=
          need
      )
        this.queueTail = (this.queueTail - 1 + qsize) % qsize;
      queue[this.queueTail] = this.n;
      this.queueTail = (this.queueTail + 1) % qsize;
      while ((queue[this.queueHead] as number) <= this.n - size)
        this.queueHead = (this.queueHead + 1) % qsize;
      const windowMin = this.needed[(queue[this.queueHead] as number) % size] as number;
      this.minSum += windowMin - (this.mins[slot] as number);
      this.mins[slot] = windowMin;
      const smooth = Math.min(1, this.minSum / size);
      this.envelope =
        smooth < this.envelope
          ? smooth
          : this.limiterReleaseCoef * this.envelope + (1 - this.limiterReleaseCoef) * smooth;
      // Out goes the sample from `delay` samples ago.
      const outSlot = (this.n + 1) % size;
      const gain = enabled ? this.envelope : 1;
      outL[i] = (this.lineL[outSlot] as number) * gain;
      outR[i] = (this.lineR[outSlot] as number) * gain;
      this.lineL[slot] = l;
      this.lineR[slot] = r;
      this.n++;
    }
  }
}
