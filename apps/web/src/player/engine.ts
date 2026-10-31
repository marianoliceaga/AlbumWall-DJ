import { playbackTimeline, type MixPlan, type TimelineItem } from '@batidj/core';
import type { MixPoints } from '@batidj/analysis';
import {
  alignedStart,
  gridCovers,
  matchBeats,
  phaseErrorSec,
  type BeatGrid,
  type BeatMatch,
} from './beats';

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
  /** Playback speed (1 = as recorded); the pitch is kept. */
  setRate(rate: number): void;
  rate(): number;
  /** Jumps to `atSec` without stopping. */
  seek(atSec: number): void;
  /** Called when the track fails to load or play. */
  onError(listener: () => void): void;
}

/** What is known about the planned tracks' audio, analyzed ahead of time (see analyzer.ts). */
export interface BeatSource {
  /** Grid near the start ('in') or the end ('out') of an entry, once it has been analyzed. */
  grid(item: TimelineItem, part: 'in' | 'out'): BeatGrid | undefined;
  /** Where the entry's audio starts and stops being audible, once it has been analyzed. */
  cues?(item: TimelineItem): MixPoints | undefined;
  /** True once fetching the entry's audio failed: it will not play, so it can be replaced early. */
  unplayable?(item: TimelineItem): boolean;
  /** Starts analyzing an entry, ahead of its transitions. */
  prepare(item: TimelineItem): void;
}

/**
 * Asked when entry `index` cannot be played: a new plan of the session with another track in that
 * slot, or undefined when there is none (the entry is then skipped).
 */
export type Replacer = (index: number) => MixPlan | undefined;

/** Tracks that may be tried in one slot before giving up and skipping it. */
const MAX_REPLACEMENTS = 3;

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
  /** True while the incoming track is being held on the beat of the outgoing one. */
  beatMatched: boolean;
  /** Tempo change applied to the current track, in percent (0 = as recorded). */
  tempoPct: number;
  /** User-facing notice (Spanish) raised by this change only, e.g. a track that was skipped. */
  notice?: string;
}

interface Active {
  item: TimelineItem;
  deck: Deck;
}

/** A beat-matched crossfade in progress. */
interface Sync {
  outDeck: Deck;
  inDeck: Deck;
  outGrid: BeatGrid;
  match: BeatMatch;
  fadeSec: number;
  /** Set once the incoming track is playing. */
  started: boolean;
  ticks: number;
  seeks: number;
  /** Incoming position at the previous tick: a jump or a start only counts once media moves. */
  lastPosition?: number;
  /** The last start or jump (tick and target position) until the media is seen moving again. */
  jump?: { tick: number; target: number };
  /** How long a jump takes to sound (learned from the last one): later jumps aim that far ahead. */
  leadSec: number;
}

const TICK_MS = 100;
const TICK_SEC = TICK_MS / 1000;
/** Fade used when the user skips: quick, whatever the planned crossfade. */
const SKIP_FADE_SEC = 2;
/**
 * Beat matching. While the incoming track is still quiet (the first part of its fade) a phase
 * error is fixed by jumping; after that only by nudging its speed, like a DJ touching the jog wheel.
 */
const QUIET_SHARE = 0.2;
const SEEK_ERROR_SEC = 0.03;
const MAX_SEEKS = 3;
const MAX_LEAD_SEC = 0.5;
/**
 * Speed nudge: removes the error over about this long, within these limits. Errors under the
 * dead band are left alone: media clocks jitter by a few milliseconds and chasing that would make
 * the tempo wobble.
 */
const QUIET_LOCK_SEC = 1;
const AUDIBLE_LOCK_SEC = 2;
const QUIET_NUDGE = 0.04;
const AUDIBLE_NUDGE = 0.01;
const DEAD_BAND_SEC = 0.004;
/** After the fade the new track eases back to its own tempo at this much per second. */
const RETURN_PER_SEC = 0.0025;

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
  private sync: Sync | undefined;
  /** Deck easing back to rate 1 after a beat-matched transition. */
  private returning: Deck | undefined;
  private beatSync = true;
  private replacer: Replacer | undefined;
  /** Replacements tried per slot, so that a run of failures ends in a skip. */
  private readonly replacements = new Map<number, number>();
  private state: PlayerState = {
    status: 'idle',
    index: 0,
    sessionSec: 0,
    beatMatched: false,
    tempoPct: 0,
  };

  constructor(
    createDeck: () => Deck,
    private readonly ticker: Ticker,
    private readonly onChange: (state: PlayerState) => void,
    private readonly beats?: BeatSource,
  ) {
    this.decks = [createDeck(), createDeck()];
    for (const deck of this.decks) deck.onError(() => this.failed(deck));
  }

  get snapshot(): PlayerState {
    return this.state;
  }

  /** Where to ask for another track when one cannot be played (see Replacer). */
  setReplacer(replacer: Replacer | undefined): void {
    this.replacer = replacer;
  }

  /** Beat-matched crossfades on or off (from the next transition on). */
  setBeatSync(on: boolean): void {
    this.beatSync = on;
  }

  load(plan: MixPlan): void {
    this.stop();
    this.items = playbackTimeline(plan);
    this.replacements.clear();
    this.emit({
      status: 'idle',
      index: 0,
      sessionSec: this.items[0]?.startSec ?? 0,
      beatMatched: false,
      tempoPct: 0,
    });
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
    if (this.current) {
      this.current = { ...this.current, item: items[this.current.item.index] as TimelineItem };
      this.prepareAfter(this.current.item);
    }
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
    if (this.state.status !== 'idle')
      this.emit({ status: 'idle', index: 0, beatMatched: false, tempoPct: 0 });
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
    this.steer();
    this.replaceUnplayableNext(current);
    const { item, deck } = current;
    const played = deck.position() - item.entry.cueInSec;
    this.emit({
      sessionSec: item.startSec + played,
      beatMatched: this.sync?.started === true,
      tempoPct: Math.round((deck.rate() - 1) * 1000) / 10,
    });
    // Remaining wall-clock time: a track sped up to match the previous one ends sooner.
    const remaining = (this.endOf(current) - deck.position()) / deck.rate();
    if (deck.ended() || remaining <= item.fadeOutSec) this.handOver(current, item.fadeOutSec);
  }

  /**
   * Where the entry stops: its cue-out, the real end of the media, or (once analyzed) the point
   * where it stops being clearly audible, whichever comes first. Ending crossfades there blends
   * two audible tracks instead of one track's fade-out or trailing silence with the next.
   */
  private endOf(active: Active): number {
    return Math.min(
      active.item.entry.cueOutSec,
      active.deck.duration() ?? Number.POSITIVE_INFINITY,
      this.beats?.cues?.(active.item)?.outSec ?? Number.POSITIVE_INFINITY,
    );
  }

  /** Where the entry starts: its cue-in, or later if the audio begins with silence. */
  private startOf(item: TimelineItem): number {
    return Math.max(item.entry.cueInSec, this.beats?.cues?.(item)?.inSec ?? 0);
  }

  private reachedEnd(active: Active): boolean {
    return active.deck.ended() || active.deck.position() >= this.endOf(active);
  }

  /** Ends `from` (fading it out over `fadeSec`, or cutting it) and starts the next playable entry. */
  private handOver(from: Active, fadeSec: number): void {
    this.current = undefined;
    this.sync = undefined;
    this.returning = undefined;
    if (fadeSec > 0) {
      this.finishOutgoing();
      from.deck.fade('out', fadeSec);
      this.outgoing = from;
    } else {
      this.release(from);
    }
    const next = this.nextPlayable(from.item.index + 1);
    if (next !== undefined)
      void this.begin(next, fadeSec > 0 ? 0 : 1, fadeSec, fadeSec > 0 ? from : undefined);
    else if (!this.outgoing) this.finish();
  }

  /** Starts entry `index`; during a crossfade from `from`, on its beat when both grids are known. */
  private async begin(
    index: number,
    gain: number,
    fadeInSec: number,
    from?: Active,
  ): Promise<void> {
    const item = this.items[index] as TimelineItem;
    const deck = this.decks[this.freeDeck] as Deck;
    this.freeDeck = 1 - this.freeDeck;
    deck.stop();
    deck.load(item.entry.track.streamUrl as string);
    deck.setGain(gain);
    const planned = from ? this.planSync(from, item) : undefined;
    deck.setRate(planned?.match.rate ?? 1);
    this.sync =
      planned && from
        ? {
            outDeck: from.deck,
            inDeck: deck,
            outGrid: planned.outGrid,
            match: planned.match,
            fadeSec: fadeInSec,
            started: false,
            ticks: 0,
            seeks: 0,
            leadSec: 0,
          }
        : undefined;
    this.current = { item, deck };
    this.prepareAfter(item);
    this.emit({ index, sessionSec: item.startSec });
    try {
      await deck.play(planned?.startSec ?? this.startOf(item));
      if (this.sync?.inDeck === deck && planned) {
        this.sync.started = true;
        this.sync.jump = { tick: this.sync.ticks, target: planned.startSec };
      }
      if (fadeInSec > 0 && this.current?.deck === deck) deck.fade('in', fadeInSec);
    } catch {
      // A failed load is also reported by the deck's error event, which may already have moved
      // this deck on to another track: only a failure of what the deck still plays counts.
      if (this.current?.deck === deck && this.current.item.entry.track.id === item.entry.track.id)
        this.failed(deck);
    }
  }

  /** Analysis for this entry and the one after it, so that grids are ready for their transitions. */
  private prepareAfter(item: TimelineItem): void {
    if (!this.beats) return;
    this.beats.prepare(item);
    const next = this.nextPlayable(item.index + 1);
    if (next !== undefined) this.beats.prepare(this.items[next] as TimelineItem);
  }

  /** Rate and start point that put `item` on the beat of `from`, if both grids allow it. */
  private planSync(
    from: Active,
    item: TimelineItem,
  ): { outGrid: BeatGrid; match: BeatMatch; startSec: number } | undefined {
    if (!this.beatSync || !this.beats) return undefined;
    const outPosition = from.deck.position();
    const outGrid = [this.beats.grid(from.item, 'out'), this.beats.grid(from.item, 'in')].find(
      (g) => g && gridCovers(g, outPosition),
    );
    const inGrid = this.beats.grid(item, 'in');
    if (!outGrid || !inGrid) return undefined;
    const match = matchBeats(outGrid, from.deck.rate(), inGrid);
    if (!match) return undefined;
    const startSec = alignedStart(outGrid, outPosition, match, this.startOf(item));
    return gridCovers(inGrid, startSec) ? { outGrid, match, startSec } : undefined;
  }

  /**
   * Keeps a beat-matched crossfade on the beat (jumping while the new track is quiet, then nudging
   * its speed), and afterwards eases the new track back to its own tempo.
   */
  private steer(): void {
    const sync = this.sync;
    if (sync) {
      if (this.current?.deck !== sync.inDeck || this.outgoing?.deck !== sync.outDeck) {
        this.sync = undefined;
        return;
      }
      if (!sync.started) return;
      sync.ticks++;
      const position = sync.inDeck.position();
      const moving =
        sync.lastPosition !== undefined &&
        position - sync.lastPosition > 0.5 * TICK_SEC * sync.inDeck.rate();
      sync.lastPosition = position;
      if (!moving) return;
      if (sync.jump) {
        // Media that took a while to sound after a start or jump is behind by that long: the
        // next jump aims that much further ahead.
        const elapsed = (sync.ticks - sync.jump.tick) * TICK_SEC;
        const stall = elapsed - (position - sync.jump.target) / sync.inDeck.rate();
        sync.leadSec = Math.max(0, Math.min(MAX_LEAD_SEC, stall));
        sync.jump = undefined;
      }
      const error = phaseErrorSec(
        sync.outGrid,
        sync.outDeck.rate(),
        sync.outDeck.position(),
        sync.match,
        position,
      );
      const quiet = sync.ticks * TICK_SEC <= sync.fadeSec * QUIET_SHARE;
      if (quiet && Math.abs(error) > SEEK_ERROR_SEC && sync.seeks < MAX_SEEKS) {
        const target = position + (sync.leadSec - error) * sync.inDeck.rate();
        sync.seeks++;
        sync.jump = { tick: sync.ticks, target };
        sync.lastPosition = undefined;
        sync.inDeck.seek(target);
        sync.inDeck.setRate(sync.match.rate);
        return;
      }
      const limit = quiet ? QUIET_NUDGE : AUDIBLE_NUDGE;
      const lockSec = quiet ? QUIET_LOCK_SEC : AUDIBLE_LOCK_SEC;
      const nudge =
        Math.abs(error) < DEAD_BAND_SEC ? 0 : Math.max(-limit, Math.min(limit, -error / lockSec));
      sync.inDeck.setRate(sync.match.rate * (1 + nudge));
      return;
    }
    const deck = this.returning;
    if (!deck) return;
    if (this.current?.deck !== deck) {
      this.returning = undefined;
      return;
    }
    const rate = deck.rate();
    const step = RETURN_PER_SEC * TICK_SEC;
    if (Math.abs(rate - 1) <= step) {
      deck.setRate(1);
      this.returning = undefined;
    } else {
      deck.setRate(rate + (rate < 1 ? step : -step));
    }
  }

  /**
   * The current entry cannot be played: another track takes its slot (fading in over what is left
   * of the outgoing one, if a crossfade was under way), or, when there is none, it is skipped.
   */
  private failed(deck: Deck): void {
    const active = this.current?.deck === deck ? this.current : undefined;
    if (!active) return;
    const { index, entry } = active.item;
    const replacement = this.replace(index);
    if (!replacement) {
      this.emit({ notice: `No se pudo reproducir «${entry.track.title}»; se salta.` });
      this.handOver(active, 0);
      return;
    }
    this.emit({
      notice: `No se pudo reproducir «${entry.track.title}»; en su lugar suena «${replacement.entry.track.title}».`,
    });
    this.current = undefined;
    this.sync = undefined;
    this.release(active);
    const from = this.outgoing;
    if (from) {
      const left = (this.endOf(from) - from.deck.position()) / from.deck.rate();
      void this.begin(index, 0, Math.max(1, left), from);
    } else {
      void this.begin(index, 1, 0);
    }
  }

  /** Replaces the next entry ahead of time when its audio could not even be fetched. */
  private replaceUnplayableNext(current: Active): void {
    const next = this.nextPlayable(current.item.index + 1);
    const item = next === undefined ? undefined : this.items[next];
    if (!item || !this.beats?.unplayable?.(item)) return;
    const replacement = this.replace(item.index);
    if (!replacement) return;
    this.emit({
      notice: `«${item.entry.track.title}» no se puede reproducir; se cambia por «${replacement.entry.track.title}».`,
    });
    this.prepareAfter(current.item);
  }

  /**
   * Asks for another track in slot `index` and, if one comes, switches to the new plan without
   * touching what is sounding. Returns the new entry for that slot.
   */
  private replace(index: number): TimelineItem | undefined {
    const tried = this.replacements.get(index) ?? 0;
    if (!this.replacer || tried >= MAX_REPLACEMENTS) return undefined;
    this.replacements.set(index, tried + 1);
    const failedId = this.items[index]?.entry.track.id;
    const plan = this.replacer(index);
    const items = plan ? playbackTimeline(plan) : undefined;
    const item = items?.[index];
    if (!items || !item?.entry.track.streamUrl || item.entry.track.id === failedId)
      return undefined;
    this.items = items;
    const refresh = (active: Active | undefined) =>
      active && { ...active, item: items[active.item.index] ?? active.item };
    this.current = refresh(this.current);
    this.outgoing = refresh(this.outgoing);
    return item;
  }

  private release(active: Active): void {
    active.deck.stop();
    this.freeDeck = this.decks.indexOf(active.deck);
  }

  private finishOutgoing(): void {
    if (!this.outgoing) return;
    if (this.sync?.outDeck === this.outgoing.deck) {
      this.returning = this.sync.inDeck;
      this.sync = undefined;
    }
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
    this.sync = undefined;
    this.returning = undefined;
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
