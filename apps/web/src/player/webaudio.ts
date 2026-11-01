import { crossfadeGains } from '@batidj/core';
import type { Deck, Ticker } from './engine';
import masterWorkletUrl from './master.worklet.ts?worker&url';
import { fadeOutCurve, type GainCurve } from './transitions';

const CURVE_POINTS = 64;
/** Low EQ "kill": a shelf under the bassline and kick, turned all the way down. */
const LOW_CUT_HZ = 200;
const LOW_CUT_DB = -30;
/** Time constant of a twist of the low EQ knob: quick, without clicks. */
const KNOB_SEC = 0.015;

/**
 * A deck on an <audio> element routed through a low-shelf filter (the mixer's low EQ), a trim
 * (the track's leveling) and a gain node (fades and switches), into the master bus. Everything
 * runs on the audio clock.
 */
class WebAudioDeck implements Deck {
  private readonly audio = new Audio();
  private readonly lowShelf: BiquadFilterNode;
  private readonly trim: GainNode;
  private readonly gain: GainNode;
  /** Level the gain is at, or heading to, after what has been scheduled. */
  private level = 1;
  private errorListener: (() => void) | undefined;

  constructor(private readonly context: AudioContext) {
    this.audio.crossOrigin = 'anonymous';
    this.audio.preload = 'auto';
    this.lowShelf = context.createBiquadFilter();
    this.lowShelf.type = 'lowshelf';
    this.lowShelf.frequency.value = LOW_CUT_HZ;
    this.lowShelf.gain.value = 0;
    this.trim = context.createGain();
    this.gain = context.createGain();
    context
      .createMediaElementSource(this.audio)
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
  const bus: MasterBus = { input };
  master = bus;
  context.audioWorklet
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
    })
    .catch((error: unknown) => {
      console.warn('BatiDJ: sin compresor ni limitador en la salida', error);
    });
  return input;
}

/** Turns the master compressor and limiter on or off (the audio passes through untouched). */
export function setMasterProcessing(on: boolean): void {
  masterEnabled = on;
  master?.processor?.port.postMessage({ enabled: on });
}

/** One AudioContext for the page; created lazily so that it starts after a user gesture. */
export function audioContext(): AudioContext {
  sharedContext ??= new AudioContext();
  return sharedContext;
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
