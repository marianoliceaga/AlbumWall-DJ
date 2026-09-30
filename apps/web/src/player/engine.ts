import { playbackTimeline, type MixPlan, type TimelineItem } from '@batidj/core';

/** One audio channel. The real one wraps an <audio> element and a Web Audio gain node. */
export interface Deck {
  /** Starts fetching a track so that it can begin without a gap. */
  load(url: string): void;
  /** Plays from `atSec` (seconds into the track); rejects if playback cannot start. */
  play(atSec: number): Promise<void>;
  pause(): void;
  resume(): Promise<void>;
  /** Stops and releases the track. */
  stop(): void;
  /** Position in the track, in seconds. */
  position(): number;
  /** Real length of the loaded media once known (it may differ slightly from the catalog's). */
  duration(): number | undefined;
  /** True once the media played to its end. */
  ended(): boolean;
  /** Sets the gain at once (0..1). */
  setGain(value: number): void;
  /** Equal-power fade from the current gain; `in` rises to 1, `out` falls to 0. */
  fade(direction: 'in' | 'out', durationSec: number): void;
  /** Called when the track fails to load or play. */
  onError(listener: () => void): void;
}

export interface Ticker {
  /** Calls `fn` every `ms` until the returned function is called. */
  every(ms: number, fn: () => void): () => void;
}

export type PlayerStatus = 'idle' | 'playing' | 'paused' | 'ended';

export interface PlayerState {
  status: PlayerStatus;
  /** Entry currently in charge (the one fading in during a transition). */
  index: number;
  /** Session time, in seconds, according to the current entry. */
  sessionSec: number;
  /** User-facing notice (Spanish) raised by this change only, e.g. a track that was skipped. */
  notice?: string;
}

interface Active {
  item: TimelineItem;
  deck: Deck;
}

const TICK_MS = 100;
/** Fade used when the user skips: quick, whatever the planned crossfade. */
const SKIP_FADE_SEC = 2;

/**
 * Plays a MixPlan on two alternating decks. Transitions follow playbackTimeline: a crossfade when
 * both tracks' providers allow overlap, and a clean hand-over (the next track starts only after the
 * previous one stopped) otherwise. Everything is driven by deck positions, so skipping or a slow
 * start never breaks the following transitions. Tracks without audio are skipped.
 */
export class MixPlayer {
  private items: TimelineItem[] = [];
  private readonly decks: [Deck, Deck];
  private freeDeck = 0;
  private current: Active | undefined;
  /** The entry fading out during a crossfade. */
  private outgoing: Active | undefined;
  private cancelTicker: (() => void) | undefined;
  private state: PlayerState = { status: 'idle', index: 0, sessionSec: 0 };

  constructor(
    createDeck: () => Deck,
    private readonly ticker: Ticker,
    private readonly onChange: (state: PlayerState) => void,
  ) {
    this.decks = [createDeck(), createDeck()];
    for (const deck of this.decks) deck.onError(() => this.failed(deck));
  }

  get snapshot(): PlayerState {
    return this.state;
  }

  load(plan: MixPlan): void {
    this.stop();
    this.items = playbackTimeline(plan);
    this.emit({ status: 'idle', index: 0, sessionSec: this.items[0]?.startSec ?? 0 });
  }

  /**
   * Swaps in a replanned version of the same session without interrupting what is sounding: the
   * current (and outgoing) entries keep playing and the next transitions follow the new plan. If the
   * current entry is no longer at the same position, the new plan is loaded from scratch.
   */
  update(plan: MixPlan): void {
    const items = playbackTimeline(plan);
    const same = (active: Active | undefined) =>
      !active || items[active.item.index]?.entry.track.id === active.item.entry.track.id;
    if (!same(this.current) || !same(this.outgoing)) {
      this.load(plan);
      return;
    }
    this.items = items;
    if (this.current)
      this.current = { ...this.current, item: items[this.current.item.index] as TimelineItem };
  }

  /** Starts at `index` (default: the beginning), or resumes when paused and no index is given. */
  async play(index?: number): Promise<void> {
    if (index === undefined && this.state.status === 'paused') {
      await Promise.all([this.current?.deck.resume(), this.outgoing?.deck.resume()]);
      this.emit({ status: 'playing' });
      this.startTicker();
      return;
    }
    this.stopDecks();
    const start = this.nextPlayable(index ?? 0);
    if (start === undefined) {
      this.emit({ status: 'ended', notice: 'Ninguna pista de la sesión tiene audio.' });
      return;
    }
    this.emit({ status: 'playing' });
    this.startTicker();
    await this.begin(start, 1, 0);
  }

  pause(): void {
    if (this.state.status !== 'playing') return;
    this.current?.deck.pause();
    this.outgoing?.deck.pause();
    this.stopTicker();
    this.emit({ status: 'paused' });
  }

  /** Moves on to the next track now, with a short crossfade when overlap is allowed. */
  skip(): void {
    if (!this.current || this.state.status !== 'playing') return;
    this.finishOutgoing();
    const planned = this.current.item.fadeOutSec;
    this.handOver(this.current, planned > 0 ? Math.min(SKIP_FADE_SEC, planned) : 0);
  }

  stop(): void {
    this.stopTicker();
    this.stopDecks();
    if (this.state.status !== 'idle') this.emit({ status: 'idle', index: 0 });
  }

  /** One scheduler step; public so that tests can drive time by hand. */
  tick(): void {
    if (this.state.status !== 'playing') return;
    if (this.outgoing && this.reachedEnd(this.outgoing)) this.finishOutgoing();
    const current = this.current;
    if (!current) {
      if (!this.outgoing) this.finish();
      return;
    }
    const { item, deck } = current;
    const played = deck.position() - item.entry.cueInSec;
    this.emit({ sessionSec: item.startSec + played });
    const remaining = this.endOf(current) - deck.position();
    if (deck.ended() || remaining <= item.fadeOutSec) this.handOver(current, item.fadeOutSec);
  }

  /** Where the entry stops: its cue-out, or the real end of the media if that comes first. */
  private endOf(active: Active): number {
    return Math.min(
      active.item.entry.cueOutSec,
      active.deck.duration() ?? Number.POSITIVE_INFINITY,
    );
  }

  private reachedEnd(active: Active): boolean {
    return active.deck.ended() || active.deck.position() >= this.endOf(active);
  }

  /** Ends `from` (fading it out over `fadeSec`, or cutting it) and starts the next playable entry. */
  private handOver(from: Active, fadeSec: number): void {
    this.current = undefined;
    if (fadeSec > 0) {
      this.finishOutgoing();
      from.deck.fade('out', fadeSec);
      this.outgoing = from;
    } else {
      this.release(from);
    }
    const next = this.nextPlayable(from.item.index + 1);
    if (next !== undefined) void this.begin(next, fadeSec > 0 ? 0 : 1, fadeSec);
    else if (!this.outgoing) this.finish();
  }

  private async begin(index: number, gain: number, fadeInSec: number): Promise<void> {
    const item = this.items[index] as TimelineItem;
    const deck = this.decks[this.freeDeck] as Deck;
    this.freeDeck = 1 - this.freeDeck;
    deck.stop();
    deck.load(item.entry.track.streamUrl as string);
    deck.setGain(gain);
    this.current = { item, deck };
    this.emit({ index, sessionSec: item.startSec });
    try {
      await deck.play(item.entry.cueInSec);
      if (fadeInSec > 0 && this.current?.deck === deck) deck.fade('in', fadeInSec);
    } catch {
      this.failed(deck);
    }
  }

  private failed(deck: Deck): void {
    const active = this.current?.deck === deck ? this.current : undefined;
    if (!active) return;
    this.emit({ notice: `No se pudo reproducir «${active.item.entry.track.title}»; se salta.` });
    this.handOver(active, 0);
  }

  private release(active: Active): void {
    active.deck.stop();
    this.freeDeck = this.decks.indexOf(active.deck);
  }

  private finishOutgoing(): void {
    if (!this.outgoing) return;
    this.release(this.outgoing);
    this.outgoing = undefined;
  }

  private finish(): void {
    this.stopTicker();
    this.current = undefined;
    this.emit({ status: 'ended' });
  }

  private nextPlayable(from: number): number | undefined {
    for (let i = from; i < this.items.length; i++) {
      if (this.items[i]?.entry.track.streamUrl) return i;
    }
    return undefined;
  }

  private stopDecks(): void {
    for (const deck of this.decks) deck.stop();
    this.current = undefined;
    this.outgoing = undefined;
    this.freeDeck = 0;
  }

  private startTicker(): void {
    this.stopTicker();
    this.cancelTicker = this.ticker.every(TICK_MS, () => this.tick());
  }

  private stopTicker(): void {
    this.cancelTicker?.();
    this.cancelTicker = undefined;
  }

  /** Publishes a change; a notice only lives for the change that raised it. */
  private emit(change: Partial<PlayerState>): void {
    const next: PlayerState = { ...this.state, ...change };
    if (change.notice === undefined) delete next.notice;
    this.state = next;
    this.onChange(this.state);
  }
}
