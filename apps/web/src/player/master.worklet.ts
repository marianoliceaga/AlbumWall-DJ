import { MasterDynamics } from './dynamics';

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
