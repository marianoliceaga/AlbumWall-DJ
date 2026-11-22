import { MasterDynamics } from './dynamics';
import { toInt16Stereo } from './recording';

// The AudioWorklet global scope, which the DOM typings do not describe.
declare const sampleRate: number;
declare function registerProcessor(name: string, processor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

/** Runs the master compressor and limiter (dynamics.ts) on the audio thread. */
class MasterProcessor extends AudioWorkletProcessor {
  private readonly bus = new MasterDynamics(sampleRate);
  private enabled = true;
  private silence = new Float32Array(128);
  private scratch = new Float32Array(128);

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent<{ enabled: boolean }>) => {
      this.enabled = event.data.enabled;
    };
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const outL = outputs[0]?.[0];
    if (!outL) return true;
    const n = outL.length;
    if (this.silence.length < n) {
      this.silence = new Float32Array(n);
      this.scratch = new Float32Array(n);
    }
    const input = inputs[0] ?? [];
    const inL = input[0] ?? this.silence.subarray(0, n);
    const inR = input[1] ?? inL;
    const outR = outputs[0]?.[1] ?? this.scratch.subarray(0, n);
    this.bus.process(inL, inR, outL, outR, this.enabled);
    return true;
  }
}

registerProcessor('batidj-master', MasterProcessor);

/** Frames gathered before a block of the recording is sent to the page (half a second at 48 kHz). */
const RECORDER_BLOCK_FRAMES = 24000;

/**
 * Records what reaches it as interleaved 16-bit stereo, sent to the page in blocks. Messages:
 * { paused } stops or resumes taking samples; { flush } sends what is left, then { done }.
 */
class RecorderProcessor extends AudioWorkletProcessor {
  private parts: Int16Array[] = [];
  private frames = 0;
  private paused = false;

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent<{ paused?: boolean; flush?: boolean }>) => {
      if (event.data.paused !== undefined) this.paused = event.data.paused;
      if (event.data.flush) {
        this.send();
        this.port.postMessage({ done: true });
      }
    };
  }

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    const left = input?.[0];
    if (this.paused || !left) return true;
    this.parts.push(toInt16Stereo(left, input[1] ?? left));
    this.frames += left.length;
    if (this.frames >= RECORDER_BLOCK_FRAMES) this.send();
    return true;
  }

  private send(): void {
    if (this.frames === 0) return;
    const block = new Int16Array(this.frames * 2);
    let offset = 0;
    for (const part of this.parts) {
      block.set(part, offset);
      offset += part.length;
    }
    this.parts = [];
    this.frames = 0;
    this.port.postMessage({ block }, [block.buffer]);
  }
}

registerProcessor('batidj-recorder', RecorderProcessor);
