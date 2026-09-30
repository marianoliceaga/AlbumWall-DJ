import { crossfadeGains } from '@batidj/core';
import type { Deck, Ticker } from './engine';

const CURVE_POINTS = 64;

/** A deck on an <audio> element routed through a Web Audio gain node, so fades run on the audio clock. */
class WebAudioDeck implements Deck {
  private readonly audio = new Audio();
  private readonly gain: GainNode;
  private errorListener: (() => void) | undefined;

  constructor(private readonly context: AudioContext) {
    this.audio.crossOrigin = 'anonymous';
    this.audio.preload = 'auto';
    this.gain = context.createGain();
    context.createMediaElementSource(this.audio).connect(this.gain).connect(context.destination);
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
    this.gain.gain.cancelScheduledValues(this.context.currentTime);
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
