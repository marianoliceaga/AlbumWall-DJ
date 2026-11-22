import { crossfadeGains } from '@batidj/core';
import type { Deck, Effects, Ticker } from './engine';
import masterWorkletUrl from './master.worklet.ts?worker&url';
import { MAX_WAV_DATA_BYTES, wavBlob } from './recording';
import { fadeOutCurve, FILTER_OPEN_HZ, type GainCurve } from './transitions';

const CURVE_POINTS = 64;
/** Low EQ "kill": a shelf under the bassline and kick, turned all the way down. */
const LOW_CUT_HZ = 200;
const LOW_CUT_DB = -30;
/** Time constant of a twist of the low EQ knob: quick, without clicks. */
const KNOB_SEC = 0.015;
/** Resonance of the build-up's high-pass filter: a little peak at the cutoff, like a DJ filter. */
const HIGH_PASS_Q = 1.4;

/**
 * A deck on an <audio> element routed through a low-shelf filter (the mixer's low EQ), a trim
 * (the track's leveling) and a gain node (fades and switches), into the master bus. Everything
 * runs on the audio clock.
 */
class WebAudioDeck implements Deck {
  private readonly audio = new Audio();
  private readonly highPass: BiquadFilterNode;
  private readonly lowShelf: BiquadFilterNode;
  private readonly trim: GainNode;
  private readonly gain: GainNode;
  /** Level the gain is at, or heading to, after what has been scheduled. */
  private level = 1;
  private errorListener: (() => void) | undefined;

  constructor(private readonly context: AudioContext) {
    this.audio.crossOrigin = 'anonymous';
    this.audio.preload = 'auto';
    this.highPass = context.createBiquadFilter();
    this.highPass.type = 'highpass';
    this.highPass.frequency.value = FILTER_OPEN_HZ;
    this.highPass.Q.value = HIGH_PASS_Q;
    this.lowShelf = context.createBiquadFilter();
    this.lowShelf.type = 'lowshelf';
    this.lowShelf.frequency.value = LOW_CUT_HZ;
    this.lowShelf.gain.value = 0;
    this.trim = context.createGain();
    this.gain = context.createGain();
    context
      .createMediaElementSource(this.audio)
      .connect(this.highPass)
      .connect(this.lowShelf)
      .connect(this.trim)
      .connect(this.gain)
      .connect(masterInput(context));
    this.audio.addEventListener('error', () => {
      if (this.audio.getAttribute('src')) this.errorListener?.();
    });
  }

  load(url: string): void {
    this.audio.src = url;
    this.audio.load();
  }

  async play(atSec: number): Promise<void> {
    if (this.context.state === 'suspended') await this.context.resume();
    if (atSec > 0) {
      if (this.audio.readyState >= HTMLMediaElement.HAVE_METADATA) this.audio.currentTime = atSec;
      else
        this.audio.addEventListener('loadedmetadata', () => (this.audio.currentTime = atSec), {
          once: true,
        });
    }
    await this.audio.play();
  }

  pause(): void {
    this.audio.pause();
  }

  resume(): Promise<void> {
    return this.audio.play();
  }

  stop(): void {
    this.audio.pause();
    const now = this.context.currentTime;
    this.gain.gain.cancelScheduledValues(now);
    this.lowShelf.gain.cancelScheduledValues(now);
    this.lowShelf.gain.setValueAtTime(0, now);
    this.highPass.frequency.cancelScheduledValues(now);
    this.highPass.frequency.setValueAtTime(FILTER_OPEN_HZ, now);
    if (this.audio.getAttribute('src')) {
      this.audio.removeAttribute('src');
      this.audio.load();
    }
  }

  position(): number {
    return this.audio.currentTime;
  }

  duration(): number | undefined {
    return Number.isFinite(this.audio.duration) ? this.audio.duration : undefined;
  }

  ended(): boolean {
    return this.audio.ended;
  }

  setGain(value: number): void {
    const now = this.context.currentTime;
    this.gain.gain.cancelScheduledValues(now);
    this.gain.gain.setValueAtTime(value, now);
    this.level = value;
  }

  fade(direction: 'in' | 'out', durationSec: number): void {
    const now = this.context.currentTime;
    const from = this.gain.gain.value;
    const values = new Float32Array(CURVE_POINTS);
    for (let i = 0; i < CURVE_POINTS; i++) {
      const g = crossfadeGains(i / (CURVE_POINTS - 1));
      values[i] = direction === 'in' ? from + (1 - from) * g.in : from * g.out;
    }
    this.gain.gain.cancelScheduledValues(now);
    this.gain.gain.setValueCurveAtTime(values, now, Math.max(0.01, durationSec));
    this.level = direction === 'in' ? 1 : 0;
  }

  ramp(to: number, durationSec: number, delaySec: number, curve: GainCurve): void {
    const values = (from: number) => {
      const out = new Float32Array(CURVE_POINTS);
      for (let i = 0; i < CURVE_POINTS; i++) {
        const p = i / (CURVE_POINTS - 1);
        const left = curve === 'fade-out' ? fadeOutCurve(p) : 1 - p;
        out[i] = to + (from - to) * left;
      }
      return out;
    };
    const duration = Math.max(0.01, durationSec);
    const start = this.context.currentTime + Math.max(0, delaySec);
    const param = this.gain.gain;
    try {
      param.cancelScheduledValues(start);
      param.setValueCurveAtTime(values(this.level), start, duration);
    } catch {
      // It would overlap a curve still running: start from wherever the gain is now.
      const now = this.context.currentTime;
      param.cancelScheduledValues(now);
      param.setValueCurveAtTime(values(param.value), now, duration);
    }
    this.level = to;
  }

  setLowCut(on: boolean, delaySec: number): void {
    const at = this.context.currentTime + Math.max(0, delaySec);
    this.lowShelf.gain.cancelScheduledValues(at);
    this.lowShelf.gain.setTargetAtTime(on ? LOW_CUT_DB : 0, at, KNOB_SEC);
  }

  setLevel(gain: number, rampSec: number): void {
    const param = this.trim.gain;
    const now = this.context.currentTime;
    param.cancelScheduledValues(now);
    param.setValueAtTime(param.value, now);
    if (rampSec > 0) param.linearRampToValueAtTime(gain, now + rampSec);
    else param.setValueAtTime(gain, now);
  }

  sweepHighPass(hz: number, durationSec: number, delaySec: number): void {
    const param = this.highPass.frequency;
    const start = this.context.currentTime + Math.max(0, delaySec);
    param.cancelScheduledValues(start);
    param.setValueAtTime(Math.max(FILTER_OPEN_HZ, param.value), start);
    // Exponential, so that the sweep rises evenly by ear (octave by octave).
    if (durationSec > 0) param.exponentialRampToValueAtTime(hz, start + durationSec);
    else param.setValueAtTime(hz, start);
  }

  setRate(rate: number): void {
    this.audio.preservesPitch = true;
    this.audio.playbackRate = rate;
  }

  rate(): number {
    return this.audio.playbackRate;
  }

  seek(atSec: number): void {
    this.audio.currentTime = Math.max(0, atSec);
  }

  onError(listener: () => void): void {
    this.errorListener = listener;
  }
}

let sharedContext: AudioContext | undefined;

/** The master bus: both decks mix into `input`, which runs through the compressor and limiter. */
interface MasterBus {
  input: GainNode;
  processor?: AudioWorkletNode;
  /** Settles once the AudioWorklet has loaded (with the processor) or failed (undefined). */
  ready: Promise<AudioWorkletNode | undefined>;
}

let master: MasterBus | undefined;
let masterEnabled = true;

/**
 * Where the decks connect. It plays straight away; the compressor and limiter are put in between
 * as soon as their AudioWorklet has loaded (if it cannot load, the audio stays unprocessed).
 */
function masterInput(context: AudioContext): AudioNode {
  if (master) return master.input;
  const input = context.createGain();
  input.connect(context.destination);
  const bus: MasterBus = { input, ready: Promise.resolve(undefined) };
  master = bus;
  bus.ready = context.audioWorklet
    .addModule(masterWorkletUrl)
    .then(() => {
      const processor = new AudioWorkletNode(context, 'batidj-master', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      });
      processor.port.postMessage({ enabled: masterEnabled });
      input.disconnect();
      input.connect(processor).connect(context.destination);
      bus.processor = processor;
      return processor;
    })
    .catch((error: unknown) => {
      console.warn('AlbumWall-DJ: sin compresor ni limitador en la salida', error);
      return undefined;
    });
  return input;
}

/** Turns the master compressor and limiter on or off (the audio passes through untouched). */
export function setMasterProcessing(on: boolean): void {
  masterEnabled = on;
  master?.processor?.port.postMessage({ enabled: on });
}

/** A recording of the master in progress (see startRecording). */
export interface MasterRecording {
  readonly startedAt: Date;
  /** Seconds recorded so far (pauses not counted). */
  seconds(): number;
  /** Stops taking sound while the player is paused, so the file has no silent gaps. */
  setPaused(paused: boolean): void;
  /** Ends the recording and returns it as a 16-bit stereo WAV file. */
  stop(): Promise<Blob>;
}

let recorderNode: AudioWorkletNode | undefined;

/**
 * Starts recording what reaches the speakers: the master after the compressor and limiter (which
 * pass the sound through untouched when «Normalizar» is off). Undefined until playback has started
 * once (no audio yet) or when the AudioWorklet could not load. `onLimit` is called when the file
 * reaches the 4 GiB a WAV can hold (about six hours), and the recording should then be stopped.
 */
export async function startRecording(onLimit: () => void): Promise<MasterRecording | undefined> {
  const bus = master;
  const context = sharedContext;
  if (!bus || !context) return undefined;
  const processor = await bus.ready;
  if (!processor) return undefined;
  if (!recorderNode) {
    recorderNode = new AudioWorkletNode(context, 'batidj-recorder', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    // A silent path to the speakers keeps the recorder running in every browser.
    const silent = context.createGain();
    silent.gain.value = 0;
    recorderNode.connect(silent).connect(context.destination);
  }
  const node = recorderNode;
  const chunks: Int16Array[] = [];
  let bytes = 0;
  let limited = false;
  let finish: (() => void) | undefined;
  node.port.onmessage = (event: MessageEvent<{ block?: Int16Array; done?: boolean }>) => {
    const { block, done } = event.data;
    if (block && bytes + block.byteLength <= MAX_WAV_DATA_BYTES) {
      chunks.push(block);
      bytes += block.byteLength;
    } else if (block && !limited) {
      limited = true;
      onLimit();
    }
    if (done) finish?.();
  };
  node.port.postMessage({ paused: false });
  processor.connect(node);
  const sampleRate = context.sampleRate;
  return {
    startedAt: new Date(),
    seconds: () => bytes / (sampleRate * 4),
    setPaused: (paused) => node.port.postMessage({ paused }),
    stop: () =>
      new Promise<Blob>((resolve) => {
        finish = () => {
          node.port.onmessage = null;
          resolve(wavBlob(sampleRate, chunks));
        };
        processor.disconnect(node);
        node.port.postMessage({ flush: true, paused: true });
      }),
  };
}

/** One AudioContext for the page; created lazily so that it starts after a user gesture. */
export function audioContext(): AudioContext {
  sharedContext ??= new AudioContext();
  return sharedContext;
}

/** Riser: band-passed white noise rising from RISER_FROM_HZ to RISER_TO_HZ while it swells. */
const RISER_FROM_HZ = 300;
const RISER_TO_HZ = 7000;
const RISER_GAIN = 0.35;

/** Effects synthesized on the page (no samples), into the master bus with the decks. */
class WebAudioEffects implements Effects {
  private noise: AudioBuffer | undefined;
  private playing: { source: AudioBufferSourceNode; gain: GainNode } | undefined;

  constructor(private readonly context: AudioContext) {}

  riser(durationSec: number, delaySec: number): void {
    this.cancel();
    const context = this.context;
    const start = context.currentTime + Math.max(0, delaySec);
    const end = start + Math.max(0.1, durationSec);
    const source = context.createBufferSource();
    source.buffer = this.noiseBuffer();
    source.loop = true;
    const band = context.createBiquadFilter();
    band.type = 'bandpass';
    band.Q.value = 0.8;
    band.frequency.setValueAtTime(RISER_FROM_HZ, start);
    band.frequency.exponentialRampToValueAtTime(RISER_TO_HZ, end);
    const gain = context.createGain();
    // Swells slowly, then fast at the end; cut dead when the silence before the drop starts.
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(RISER_GAIN, end);
    gain.gain.setValueAtTime(0, end);
    source.connect(band).connect(gain).connect(masterInput(context));
    source.start(start);
    source.stop(end + 0.05);
    const playing = { source, gain };
    this.playing = playing;
    source.onended = () => {
      if (this.playing === playing) this.playing = undefined;
      gain.disconnect();
    };
  }

  cancel(): void {
    const playing = this.playing;
    if (!playing) return;
    this.playing = undefined;
    const now = this.context.currentTime;
    playing.gain.gain.cancelScheduledValues(now);
    playing.gain.gain.setTargetAtTime(0, now, 0.02);
    playing.source.stop(now + 0.1);
  }

  /** Two seconds of white noise, made once and looped. */
  private noiseBuffer(): AudioBuffer {
    if (this.noise) return this.noise;
    const rate = this.context.sampleRate;
    const buffer = this.context.createBuffer(1, rate * 2, rate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    this.noise = buffer;
    return buffer;
  }
}

export function createWebAudioEffects(): Effects {
  return new WebAudioEffects(audioContext());
}

export function createWebAudioDeck(): Deck {
  return new WebAudioDeck(audioContext());
}

export const intervalTicker: Ticker = {
  every(ms, fn) {
    const id = setInterval(fn, ms);
    return () => clearInterval(id);
  },
};
