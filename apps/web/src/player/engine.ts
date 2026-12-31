import { playbackTimeline, type MixPlan, type TimelineItem } from '@batidj/core';
import type { MixPoints, TrackStructure } from '@batidj/analysis';
import { gridCovers, matchBeats, type BeatGrid } from './beats';
import {
  dropScript,
  dropTiming,
  FILTER_OPEN_HZ,
  firstAt,
  inTrackDropSteps,
  LOOKAHEAD_SEC,
  planTransition,
  type GainCurve,
  type DropMode,
  type Script,
  type Step,
  type TransitionContext,
  type TransitionKind,
} from './transitions';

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
  /** Moves the gain to `to` over `durationSec` along `curve`, starting `delaySec` from now. */
  ramp(to: number, durationSec: number, delaySec: number, curve: GainCurve): void;
  /** Removes or restores the bass `delaySec` from now, like a mixer's low EQ turned all the way down. */
  setLowCut(on: boolean, delaySec: number): void;
  /** Sets the track's leveling gain (separate from fades), moving to it over `rampSec`. */
  setLevel(gain: number, rampSec: number): void;
  /** Moves the high-pass filter's cutoff to `hz` over `durationSec`, starting `delaySec` from now. */
  sweepHighPass(hz: number, durationSec: number, delaySec: number): void;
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
  /** Integrated loudness of the entry (LUFS), once it has been analyzed. */
  loudness?(item: TimelineItem): number | undefined;
  /** Phrases and first drop of the entry, once it has been analyzed. */
  structure?(item: TimelineItem): TrackStructure | undefined;
  /** Starts analyzing an entry, ahead of its transitions. */
  prepare(item: TimelineItem): void;
}

/**
 * Asked when entry `index` cannot be played: a new plan of the session with another track in that
 * slot, or undefined when there is none (the entry is then skipped).
 */
export type Replacer = (index: number) => MixPlan | undefined;

/** Loudness every track is leveled to, and the most a quiet track is turned up. */
export const TARGET_LUFS = -14;
export const MAX_BOOST_DB = 6;
/** A level that arrives once a track is already playing is reached this gently. */
const LEVEL_RAMP_SEC = 2;
/** Level changes smaller than this are not worth applying. */
const LEVEL_STEP_DB = 0.1;

/** Gain that brings a track of `lufs` to TARGET_LUFS, boosting by at most MAX_BOOST_DB. */
export function levelGain(lufs: number): number {
  return 10 ** (Math.min(MAX_BOOST_DB, TARGET_LUFS - lufs) / 20);
}

/** Tracks that may be tried in one slot before giving up and skipping it. */
const MAX_REPLACEMENTS = 3;

export interface Ticker {
  /** Calls `fn` every `ms` until the returned function is called. */
  every(ms: number, fn: () => void): () => void;
}

/** Sounds that are not tracks, mixed into the session's output. */
export interface Effects {
  /** A noise riser swelling for `durationSec` from `delaySec` from now, cut at its end. */
  riser(durationSec: number, delaySec: number): void;
  /** Silences any riser at once. */
  cancel(): void;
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
  /** Transition under way, if any. */
  transition?: TransitionKind | undefined;
  /** Transition planned into the next track (it may still change as its audio gets analyzed). */
  nextTransition?: TransitionKind | undefined;
  /** Which drops can be started now (see MixPlayer.drop). */
  canDrop: { next: boolean; here: boolean };
  /** Drop under way, if any. */
  drop?: DropMode | undefined;
  /** User-facing notice (Spanish) raised by this change only, e.g. a track that was skipped. */
  notice?: string;
}

interface Active {
  item: TimelineItem;
  deck: Deck;
}

/** A transition being played from its script (see transitions.ts). */
interface Mix {
  script: Script;
  /** Entry coming in, and the track the script was made for. */
  next: number;
  trackId: string;
  from: Active;
  /** The incoming entry, once it started. */
  to?: Active;
  /** Steps already handed to the decks. */
  applied: number;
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

/** A drop inside the playing track: its steps, applied on that deck as it plays. */
interface InTrackDrop {
  deck: Deck;
  steps: Step[];
  applied: number;
  dropAt: number;
}

const NO_DROP = { next: false, here: false };

const TICK_MS = 100;
const TICK_SEC = TICK_MS / 1000;
/** Fade used when the user skips: quick, whatever the planned crossfade. */
const SKIP_FADE_SEC = 2;
/**
 * Keeping the incoming track in place. While it is still silent an error is fixed by jumping;
 * after that, in beatmixes, only by nudging its speed, like a DJ touching the jog wheel.
 */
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
 * Plays a MixPlan on two alternating decks. When both tracks' providers allow overlap and the
 * session has a crossfade, each transition is one of the five in transitions.ts, chosen from what
 * the analysis says about both tracks (fade when in doubt); otherwise the next track starts when
 * the previous one ends. Everything is driven by deck positions, so skipping or a slow start never
 * breaks the following transitions. Tracks without audio are skipped.
 */
export class MixPlayer {
  private items: TimelineItem[] = [];
  private readonly decks: [Deck, Deck];
  private freeDeck = 0;
  private current: Active | undefined;
  /** The entry on its way out during a transition. */
  private outgoing: Active | undefined;
  private cancelTicker: (() => void) | undefined;
  /** The transition under way, from the moment its first step is due. */
  private mix: Mix | undefined;
  /** Deck easing back to rate 1 after a beatmix. */
  private returning: Deck | undefined;
  private beatSync = true;
  private normalize = true;
  /** Leveling gain each deck is at (see level). */
  private readonly levels = new Map<Deck, number>();
  /** A drop inside the playing track, while it builds up. */
  private inTrack: InTrackDrop | undefined;
  /** Where the planned transition out of the current entry starts (limits an in-track drop). */
  private plannedAt: number | undefined;
  private replacer: Replacer | undefined;
  /** Replacements tried per slot, so that a run of failures ends in a skip. */
  private readonly replacements = new Map<number, number>();
  private state: PlayerState = {
    status: 'idle',
    index: 0,
    sessionSec: 0,
    beatMatched: false,
    tempoPct: 0,
    canDrop: NO_DROP,
  };

  constructor(
    createDeck: () => Deck,
    private readonly ticker: Ticker,
    private readonly onChange: (state: PlayerState) => void,
    private readonly beats?: BeatSource,
    private readonly effects?: Effects,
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

  /** Beatmixes (tempo matched to the outgoing track) on or off, from the next transition on. */
  setBeatSync(on: boolean): void {
    this.beatSync = on;
  }

  /**
   * Leveling of every track to TARGET_LUFS on or off (the master compressor and limiter are
   * switched apart, in webaudio.ts). Applies to what is playing at once, gently.
   */
  setNormalize(on: boolean): void {
    this.normalize = on;
    this.level();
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
      transition: undefined,
      nextTransition: undefined,
      canDrop: NO_DROP,
      drop: undefined,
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
    this.cancelDrop();
    this.current?.deck.pause();
    this.outgoing?.deck.pause();
    this.stopTicker();
    this.emit({ status: 'paused', canDrop: NO_DROP });
  }

  /**
   * Moves on to the next track now, with a short crossfade when overlap is allowed. If the next
   * track was only getting ready (silent), it is brought in instead of skipped.
   */
  skip(): void {
    const current = this.current;
    if (!current || this.state.status !== 'playing') return;
    const mix = this.mix;
    const silent = mix?.to !== undefined && mix.from.deck.position() < mix.script.audibleAt;
    this.cancelDrop();
    this.abandonMix();
    if (silent && this.outgoing) {
      this.outgoing.deck.fade('out', SKIP_FADE_SEC);
      current.deck.fade('in', SKIP_FADE_SEC);
      return;
    }
    this.finishOutgoing();
    const planned = current.item.fadeOutSec;
    this.handOver(current, planned > 0 ? Math.min(SKIP_FADE_SEC, planned) : 0);
  }

  stop(): void {
    this.stopTicker();
    this.stopDecks();
    if (this.state.status !== 'idle')
      this.emit({
        status: 'idle',
        index: 0,
        beatMatched: false,
        tempoPct: 0,
        transition: undefined,
        nextTransition: undefined,
        canDrop: NO_DROP,
        drop: undefined,
      });
  }

  /** One scheduler step; public so that tests can drive time by hand. */
  tick(): void {
    if (this.state.status !== 'playing') return;
    if (this.outgoing && this.reachedEnd(this.outgoing)) this.finishOutgoing();
    if (this.mix) this.drive(this.mix);
    if (this.inTrack) this.driveInTrack(this.inTrack);
    const current = this.current;
    if (!current) {
      if (!this.outgoing) this.finish();
      return;
    }
    this.steer();
    this.level();
    this.replaceUnplayableNext(current);
    const { item, deck } = current;
    const played = deck.position() - item.entry.cueInSec;
    const mix = this.mix;
    this.emit({
      sessionSec: item.startSec + played,
      beatMatched: mix?.to !== undefined && mix.started && mix.script.matched,
      tempoPct: Math.round((deck.rate() - 1) * 1000) / 10,
      transition: mix?.script.kind,
      drop: mix?.script.kind === 'drop' ? 'next' : this.inTrack ? 'here' : undefined,
    });
    if (!mix && !this.inTrack) this.advance(current);
    this.emitCanDrop();
  }

  /**
   * Starts a drop: from the next beat, up to DROP_BARS bars of build-up (a high-pass sweep and a
   * noise riser), a beat of silence, then the next track (`next`) or this one again (`here`) at
   * full power. Returns false when that drop is not possible now (see canDrop).
   */
  drop(mode: DropMode): boolean {
    const current = this.current;
    if (!current || !this.dropOptions()[mode]) return false;
    const timing = this.dropTimingFor(current, mode);
    if (!timing) return false;
    if (mode === 'here') {
      this.inTrack = {
        deck: current.deck,
        steps: inTrackDropSteps(timing, current.deck.rate()),
        applied: 0,
        dropAt: timing.dropAt,
      };
      this.emit({ drop: 'here', nextTransition: undefined });
      this.driveInTrack(this.inTrack);
    } else {
      const next = this.nextPlayable(current.item.index + 1) as number;
      const incoming = this.items[next] as TimelineItem;
      this.startMix(
        current,
        next,
        incoming,
        dropScript(this.contextFor(current, incoming), timing),
      );
      this.emit({ drop: 'next' });
    }
    this.emitCanDrop();
    return true;
  }

  /** Drops possible right now: playing, no transition or drop under way, and room for a bar. */
  private dropOptions(): { next: boolean; here: boolean } {
    const current = this.current;
    if (this.state.status !== 'playing' || !current || this.mix || this.inTrack || this.outgoing)
      return NO_DROP;
    const hasNext = this.nextPlayable(current.item.index + 1) !== undefined;
    return {
      next: hasNext && this.dropTimingFor(current, 'next') !== undefined,
      here: this.dropTimingFor(current, 'here') !== undefined,
    };
  }

  /**
   * A drop into the next track has until the end of this one; a drop inside it, until the planned
   * transition out of it starts.
   */
  private dropTimingFor(current: Active, mode: DropMode) {
    const end = this.endOf(current);
    const limit = mode === 'here' ? Math.min(end, this.plannedAt ?? end) : end;
    const grid = [this.beats?.grid(current.item, 'in'), this.beats?.grid(current.item, 'out')].find(
      (g): g is BeatGrid => g !== undefined && gridCovers(g, current.deck.position()),
    );
    return dropTiming(
      {
        position: current.deck.position(),
        rate: current.deck.rate(),
        grid,
        bpm: current.item.entry.track.bpm?.bpm ?? current.item.entry.effectiveBpm,
      },
      limit,
    );
  }

  private emitCanDrop(): void {
    const options = this.dropOptions();
    const was = this.state.canDrop;
    if (was.next !== options.next || was.here !== options.here) this.emit({ canDrop: options });
  }

  /** Applies the in-track drop's steps that are due, and ends it once it has landed. */
  private driveInTrack(drop: InTrackDrop): void {
    if (this.current?.deck !== drop.deck) {
      this.cancelDrop();
      return;
    }
    const position = drop.deck.position();
    const rate = drop.deck.rate();
    const horizon = position + LOOKAHEAD_SEC * rate;
    while (drop.applied < drop.steps.length) {
      const step = drop.steps[drop.applied] as Step;
      if (step.at > horizon) break;
      this.apply(step, drop.deck, Math.max(0, (step.at - position) / rate));
      drop.applied++;
    }
    if (drop.applied === drop.steps.length && position >= drop.dropAt) {
      this.inTrack = undefined;
      this.emit({ drop: undefined });
    }
  }

  /** Calls off an in-track drop and gives the track back its sound. */
  private cancelDrop(): void {
    const drop = this.inTrack;
    if (!drop) return;
    this.inTrack = undefined;
    this.effects?.cancel();
    drop.deck.sweepHighPass(FILTER_OPEN_HZ, 0, 0);
    drop.deck.ramp(1, 0.05, 0, 'linear');
    this.emit({ drop: undefined });
  }

  /**
   * Plans the transition out of the current entry and starts it once its first step is due. Until
   * then it is planned again on every tick, so that it can use analysis that arrives late.
   */
  private advance(current: Active): void {
    const { item, deck } = current;
    const next = this.nextPlayable(item.index + 1);
    // Remaining wall-clock time: a track sped up to match the previous one ends sooner.
    const remaining = (this.endOf(current) - deck.position()) / deck.rate();
    if (next === undefined || item.fadeOutSec <= 0) {
      this.plannedAt = undefined;
      // No transition: the next track simply starts when this one ends.
      this.announce(undefined);
      if (deck.ended() || remaining <= item.fadeOutSec) this.handOver(current, item.fadeOutSec);
      return;
    }
    if (deck.ended()) {
      this.handOver(current, 0);
      return;
    }
    const incoming = this.items[next] as TimelineItem;
    const script = planTransition(this.contextFor(current, incoming));
    this.plannedAt = firstAt(script);
    if (deck.position() < firstAt(script) - LOOKAHEAD_SEC * deck.rate()) {
      this.announce(script.kind);
      return;
    }
    this.startMix(current, next, incoming, script);
  }

  private startMix(current: Active, next: number, incoming: TimelineItem, script: Script): void {
    this.returning = undefined;
    this.plannedAt = undefined;
    this.mix = {
      script,
      next,
      trackId: incoming.entry.track.id,
      from: current,
      applied: 0,
      started: false,
      ticks: 0,
      seeks: 0,
      leadSec: 0,
    };
    this.emit({ transition: script.kind, nextTransition: undefined });
    this.drive(this.mix);
  }

  private announce(kind: TransitionKind | undefined): void {
    if (this.state.nextTransition !== kind) this.emit({ nextTransition: kind });
  }

  /** What the transition from `from` into `item` can count on. */
  private contextFor(from: Active, item: TimelineItem): TransitionContext {
    const inCues = this.beats?.cues?.(item);
    const structure = this.beats?.structure?.(item);
    const rate = from.deck.rate();
    const end = this.endOf(from);
    const outGrid = [this.beats?.grid(from.item, 'out'), this.beats?.grid(from.item, 'in')].find(
      (g): g is BeatGrid => g !== undefined && gridCovers(g, end),
    );
    const inGrid = this.beats?.grid(item, 'in');
    const match =
      this.beatSync && outGrid && inGrid ? matchBeats(outGrid, rate, inGrid) : undefined;
    return {
      out: {
        position: from.deck.position(),
        rate,
        end,
        grid: outGrid,
        styles: from.item.entry.track.styles,
        phrases: this.beats?.structure?.(from.item)?.phrases,
      },
      in: {
        start: this.startOf(item),
        loud: inCues?.loudSec,
        drop: structure?.dropSec,
        end: Math.min(item.entry.cueOutSec, inCues?.outSec ?? Number.POSITIVE_INFINITY),
        grid: inGrid,
        styles: item.entry.track.styles,
        phrases: structure?.phrases,
      },
      match,
      fadeSec: from.item.fadeOutSec,
    };
  }

  /** Starts the incoming track and hands the steps that are due to the decks, ahead of time. */
  private drive(mix: Mix): void {
    const out = mix.from.deck;
    const position = out.position();
    const rate = out.rate();
    const over = out.ended();
    if (!mix.to && (over || position >= mix.script.beginAt)) this.beginMix(mix, position);
    if (this.mix !== mix) return;
    const horizon = position + LOOKAHEAD_SEC * rate;
    const { steps } = mix.script;
    while (mix.applied < steps.length) {
      const step = steps[mix.applied] as Step;
      if (!over && step.at > horizon) break;
      const deck = step.deck === 'out' ? out : mix.to?.deck;
      if (!deck) break;
      this.apply(step, deck, over ? 0 : Math.max(0, (step.at - position) / rate));
      mix.applied++;
    }
  }

  private apply(step: Step, deck: Deck, delaySec: number): void {
    if (step.gain) deck.ramp(step.gain.to, step.gain.sec, delaySec, step.gain.curve);
    if (step.lowCut !== undefined) deck.setLowCut(step.lowCut, delaySec);
    if (step.highPass) deck.sweepHighPass(step.highPass.hz, step.highPass.sec, delaySec);
    if (step.riser) this.effects?.riser(step.riser.sec, delaySec);
  }

  private beginMix(mix: Mix, position: number): void {
    const { script, from } = mix;
    const item = this.items[mix.next];
    if (this.current?.deck !== from.deck) {
      this.mix = undefined;
      return;
    }
    if (item?.entry.track.id !== mix.trackId || !item.entry.track.streamUrl) {
      // The plan changed under the transition (a replacement, a replan): crossfade into what is next.
      const left = (script.endAt - position) / from.deck.rate();
      this.abandonMix();
      this.handOver(from, Math.max(1, Math.min(from.item.fadeOutSec, left)));
      return;
    }
    this.finishOutgoing();
    this.outgoing = from;
    this.current = undefined;
    const late = (Math.max(0, position - script.beginAt) / from.deck.rate()) * script.inRate;
    void this.begin(mix.next, 0, 0, {
      sec: script.inStart + late,
      rate: script.inRate,
      lowCut: script.inLowCut,
    });
    mix.to = this.current;
  }

  /** Drops the transition under way, giving both decks their bass back. */
  private abandonMix(): void {
    const mix = this.mix;
    if (!mix) return;
    this.mix = undefined;
    mix.from.deck.setLowCut(false, 0);
    mix.to?.deck.setLowCut(false, 0);
    if (mix.script.kind === 'drop') {
      this.effects?.cancel();
      mix.from.deck.sweepHighPass(FILTER_OPEN_HZ, 0, 0);
    }
  }

  /**
   * Where the entry stops: its cue-out, the real end of the media, or (once analyzed) the point
   * where it stops being clearly audible, whichever comes first. Transitions end there, blending two
   * audible tracks instead of one track's fade-out or trailing silence with the next.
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
    if (active.deck.ended()) return true;
    const mix = this.mix;
    const end = mix?.from.deck === active.deck ? mix.script.endAt : this.endOf(active);
    return active.deck.position() >= end;
  }

  /**
   * Ends `from` (fading it out over `fadeSec`, or cutting it) and starts the next playable entry,
   * fading in over the same time. Used when skipping, after failures and when overlap is not allowed.
   */
  private handOver(from: Active, fadeSec: number): void {
    this.abandonMix();
    this.current = undefined;
    this.returning = undefined;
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

  /**
   * Starts entry `index` at `gain`, fading in over `fadeInSec` if given; `start` places it for a
   * transition (position, speed and bass).
   */
  private async begin(
    index: number,
    gain: number,
    fadeInSec: number,
    start?: { sec: number; rate: number; lowCut: boolean },
  ): Promise<void> {
    const item = this.items[index] as TimelineItem;
    const deck = this.decks[this.freeDeck] as Deck;
    this.freeDeck = 1 - this.freeDeck;
    deck.stop();
    deck.load(item.entry.track.streamUrl as string);
    deck.setGain(gain);
    deck.setLowCut(start?.lowCut ?? false, 0);
    deck.setRate(start?.rate ?? 1);
    const level = this.levelFor(item);
    deck.setLevel(level, 0);
    this.levels.set(deck, level);
    this.current = { item, deck };
    this.prepareAfter(item);
    this.emit({ index, sessionSec: item.startSec });
    const at = start?.sec ?? this.startOf(item);
    try {
      await deck.play(at);
      const mix = this.mix;
      if (mix?.to?.deck === deck) {
        mix.started = true;
        mix.jump = { tick: mix.ticks, target: at };
      }
      if (fadeInSec > 0 && this.current?.deck === deck) deck.fade('in', fadeInSec);
    } catch {
      // A failed load is also reported by the deck's error event, which may already have moved
      // this deck on to another track: only a failure of what the deck still plays counts.
      if (this.current?.deck === deck && this.current.item.entry.track.id === item.entry.track.id)
        this.failed(deck);
    }
  }

  /** Leveling gain for an entry: unity when normalizing is off or its loudness is not known yet. */
  private levelFor(item: TimelineItem): number {
    const lufs = this.normalize ? this.beats?.loudness?.(item) : undefined;
    return lufs === undefined ? 1 : levelGain(lufs);
  }

  /** Brings the playing decks to their tracks' levels (a loudness may arrive after the start). */
  private level(): void {
    for (const active of [this.current, this.outgoing]) {
      if (!active) continue;
      const want = this.levelFor(active.item);
      const have = this.levels.get(active.deck) ?? 1;
      if (Math.abs(20 * Math.log10(want / have)) < LEVEL_STEP_DB) continue;
      active.deck.setLevel(want, LEVEL_RAMP_SEC);
      this.levels.set(active.deck, want);
    }
  }

  /** Analysis for this entry and the one after it, so that both are known for their transition. */
  private prepareAfter(item: TimelineItem): void {
    if (!this.beats) return;
    this.beats.prepare(item);
    const next = this.nextPlayable(item.index + 1);
    if (next !== undefined) this.beats.prepare(this.items[next] as TimelineItem);
  }

  /**
   * Keeps the incoming track where its script wants it (jumping while it is silent, then, in
   * beatmixes, nudging its speed), and afterwards eases it back to its own tempo.
   */
  private steer(): void {
    const mix = this.mix;
    if (mix) {
      const to = mix.to;
      if (!to || !mix.started) return;
      if (this.current?.deck !== to.deck || this.outgoing?.deck !== mix.from.deck) return;
      const { script } = mix;
      const inDeck = to.deck;
      mix.ticks++;
      const position = inDeck.position();
      const moving =
        mix.lastPosition !== undefined &&
        position - mix.lastPosition > 0.5 * TICK_SEC * inDeck.rate();
      mix.lastPosition = position;
      if (!moving) return;
      if (mix.jump) {
        // Media that took a while to sound after a start or jump is behind by that long: the
        // next jump aims that much further ahead.
        const elapsed = (mix.ticks - mix.jump.tick) * TICK_SEC;
        const stall = elapsed - (position - mix.jump.target) / inDeck.rate();
        mix.leadSec = Math.max(0, Math.min(MAX_LEAD_SEC, stall));
        mix.jump = undefined;
      }
      const outPosition = mix.from.deck.position();
      const expected =
        script.inStart + ((outPosition - script.beginAt) / mix.from.deck.rate()) * script.inRate;
      // Positive when the incoming track is ahead, in wall-clock seconds.
      const error = (position - expected) / script.inRate;
      const quiet = outPosition < script.audibleAt;
      if (quiet && Math.abs(error) > SEEK_ERROR_SEC && mix.seeks < MAX_SEEKS) {
        const target = position + (mix.leadSec - error) * inDeck.rate();
        mix.seeks++;
        mix.jump = { tick: mix.ticks, target };
        mix.lastPosition = undefined;
        inDeck.seek(target);
        inDeck.setRate(script.inRate);
        return;
      }
      if (!script.matched) return;
      const limit = quiet ? QUIET_NUDGE : AUDIBLE_NUDGE;
      const lockSec = quiet ? QUIET_LOCK_SEC : AUDIBLE_LOCK_SEC;
      const nudge =
        Math.abs(error) < DEAD_BAND_SEC ? 0 : Math.max(-limit, Math.min(limit, -error / lockSec));
      inDeck.setRate(script.inRate * (1 + nudge));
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
   * of the outgoing one, if a transition was under way), or, when there is none, it is skipped.
   */
  private failed(deck: Deck): void {
    const active = this.current?.deck === deck ? this.current : undefined;
    if (!active) return;
    this.cancelDrop();
    const { index, entry } = active.item;
    const from = this.outgoing;
    const left = from ? (this.endOf(from) - from.deck.position()) / from.deck.rate() : 0;
    // A scripted transition gave the outgoing track no fade of its own: give it one now.
    const scripted = this.mix !== undefined;
    this.abandonMix();
    if (scripted && from) from.deck.fade('out', Math.max(1, left));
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
    this.release(active);
    if (from) void this.begin(index, 0, Math.max(1, left));
    else void this.begin(index, 1, 0);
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

  /** Releases the outgoing entry; if a transition was under way, its last steps are applied now. */
  private finishOutgoing(): void {
    if (!this.outgoing) return;
    const mix = this.mix;
    if (mix?.from.deck === this.outgoing.deck) {
      const { steps } = mix.script;
      for (; mix.applied < steps.length; mix.applied++) {
        const step = steps[mix.applied] as Step;
        if (step.deck === 'in' && mix.to) this.apply(step, mix.to.deck, 0);
      }
      if (mix.script.matched && mix.to && this.current?.deck === mix.to.deck)
        this.returning = mix.to.deck;
      this.mix = undefined;
    }
    this.release(this.outgoing);
    this.outgoing = undefined;
  }

  private finish(): void {
    this.stopTicker();
    this.current = undefined;
    this.emit({
      status: 'ended',
      transition: undefined,
      nextTransition: undefined,
      canDrop: NO_DROP,
      drop: undefined,
    });
  }

  private nextPlayable(from: number): number | undefined {
    for (let i = from; i < this.items.length; i++) {
      if (this.items[i]?.entry.track.streamUrl) return i;
    }
    return undefined;
  }

  private stopDecks(): void {
    for (const deck of this.decks) deck.stop();
    this.effects?.cancel();
    this.inTrack = undefined;
    this.plannedAt = undefined;
    this.current = undefined;
    this.outgoing = undefined;
    this.mix = undefined;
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
