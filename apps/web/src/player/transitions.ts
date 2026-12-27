import type { Phrase, PhraseKind } from '@batidj/analysis';
import { normalizeStyle, styleFamily } from '@batidj/core';
import { alignedStart, gridCovers, type BeatGrid, type BeatMatch } from './beats';

/**
 * The five basic DJ transitions:
 * - fade: the outgoing track drops quickly, then fades slowly; the next one starts at full volume
 *   on a beat as the old one disappears. Works across tempos and genres: the default.
 * - cut: on a beat near the end of the outgoing track, the next one takes over instantly.
 * - phrase: single phrase beatmix. The next track starts silently on the beat, plays together with
 *   the outgoing one for a phrase (8 bars), then the outgoing one is mixed out.
 * - bass-swap: a longer beatmix where the next track comes in without bass; after a phrase the
 *   basslines are swapped, and the outgoing track, now without bass, fades out over another one.
 */
export type TransitionKind = 'fade' | 'cut' | 'phrase' | 'bass-swap' | 'drop';

/** Spanish names for the UI. */
export const TRANSITION_LABELS: Record<TransitionKind, string> = {
  fade: 'fundido',
  cut: 'corte',
  phrase: 'mezcla de una frase',
  'bass-swap': 'cambio de bajos',
  drop: 'drop',
};

export type GainCurve = 'linear' | 'fade-out';

/** One change on a deck, starting when the outgoing track reaches `at` (its media seconds). */
export interface Step {
  at: number;
  deck: 'in' | 'out';
  gain?: { to: number; sec: number; curve: GainCurve };
  /** Bass removed (true) or restored (false), like a mixer's low EQ turned down or back to noon. */
  lowCut?: boolean;
  /** High-pass filter cutoff moving to `hz` over `sec` (FILTER_OPEN_HZ lets everything through). */
  highPass?: { hz: number; sec: number };
  /** A noise riser swelling for `sec`, cut at its end. */
  riser?: { sec: number };
}

/**
 * How a transition plays out. Every point is a position of the outgoing track, so a slow start,
 * a pause or a change of speed never puts the steps out of place.
 */
export interface Script {
  kind: TransitionKind;
  /** Where the incoming track starts playing, silent at first. */
  beginAt: number;
  /** Incoming position at that moment. */
  inStart: number;
  /** Incoming playback rate (the outgoing tempo for beatmixes, 1 otherwise). */
  inRate: number;
  /** The incoming track starts without bass. */
  inLowCut: boolean;
  /** Until here the incoming track is silent, so its position may still be corrected by jumping. */
  audibleAt: number;
  /** Where the outgoing track has gone and is released. */
  endAt: number;
  /** Beatmix: the incoming track is kept on the beat for as long as both sound. */
  matched: boolean;
  /** Ordered by `at`; incoming steps never come before `beginAt`. */
  steps: Step[];
}

export interface TransitionContext {
  out: {
    position: number;
    rate: number;
    /** Last clearly audible point. */
    end: number;
    grid?: BeatGrid | undefined;
    styles: readonly string[];
    phrases?: readonly Phrase[] | undefined;
  };
  in: {
    /** First audible point. */
    start: number;
    /** First point at full level, when known. */
    loud?: number | undefined;
    /** Its first drop (first full kick after a build-up), when known. */
    drop?: number | undefined;
    /** End of its playable part. */
    end: number;
    grid?: BeatGrid | undefined;
    styles: readonly string[];
    phrases?: readonly Phrase[] | undefined;
  };
  /** How the incoming track lines up with the outgoing one, when their tempos can be matched. */
  match?: BeatMatch | undefined;
  /** The session's crossfade, in seconds (more than 0). */
  fadeSec: number;
}

/** Steps are applied this far ahead, on the audio clock, so that they land on time. */
export const LOOKAHEAD_SEC = 0.3;
/** Silent lead of an incoming track that comes in at once, to put it exactly in place. */
const PREROLL_SEC = 1.5;
/** Longest intro skipped to come in where a track gets going (radio edit). */
const MAX_INTRO_SKIP_SEC = 8;
/** Ramp for instant switches: short enough to sound instant, long enough not to click. */
const SWITCH_SEC = 0.02;
/** Point of a fade at which the next track comes in. */
const FADE_ENTRY = 0.75;
/** Gain of each track while both play (equal power, like a crossfader in the middle). */
const CENTER = Math.SQRT1_2;
/** A beatmix may take at most this share of the incoming track. */
const MAX_IN_SHARE = 0.5;

/** Most of the outgoing track's end given up to leave on a phrase: beatmixes, and cuts and fades. */
const MAX_EARLY_SEC = 45;
const MAX_EARLY_SWITCH_SEC = 20;
/** Music a drop into the next track has to leave after its landing point. */
const DROP_ROOM_SEC = 60;

/** Genres built on a steady four-on-the-floor kick, where swapping basslines is the go-to mix. */
const FOUR_ON_THE_FLOOR = new Set([
  'house',
  'deep house',
  'tech house',
  'progressive house',
  'tribal house',
  'acid house',
  'afro house',
  'future house',
  'tropical house',
  'techno',
  'melodic techno',
  'minimal techno',
  'hypnotic techno',
  'acid techno',
  'minimal',
  'trance',
  'disco',
  'nu disco',
  'electro',
  'electronic',
  'hardstyle',
  'synth pop',
  'electropop',
  'ebm',
  'neo ebm',
  'darkwave',
]);

/** Genres of songs (verses, choruses, short intros) that take cuts well. */
const SONGS = new Set([
  'hip hop',
  'hip hop rap',
  'rap',
  'trap',
  'trap latino',
  'reggaeton',
  'dembow',
  'latin',
  'cumbia',
  'cumbia villera',
  'cumbia argentina',
  'cumbia colombiana',
  'salsa',
  'merengue',
  'bachata',
  'vallenato',
  'pop',
  'rock',
  'alternative',
  'punk',
  'metal',
  'funk',
  'disco',
  'r and b',
  'r and b soul',
  'soul',
  'reggae',
  'dancehall',
  'moombahton',
]);

/** Families of the style catalog whose styles count as four-on-the-floor, or as songs. */
const DANCE_FAMILIES = new Set([
  'House',
  'Minimal',
  'Disco y afines',
  'Techno',
  'Trance',
  'Hard Dance',
]);
const SONG_FAMILIES = new Set([
  'Latino y urbano',
  'Afro y global',
  'Hip-hop y R&B',
  'Pop',
  'Rock',
  'Punk, Emo y Post-punk',
  'Metal',
  'Soul y Funk',
  'Folk y Country',
  'Cumbia y Cuarteto',
  'Tropical y Caribe',
  'Regional mexicano',
  'Brasil',
  'Reggae y Ska',
]);

function inFamily(styles: readonly string[], family: Set<string>): boolean {
  const families = family === FOUR_ON_THE_FLOOR ? DANCE_FAMILIES : SONG_FAMILIES;
  return styles.some((s) => family.has(normalizeStyle(s)) || families.has(styleFamily(s) ?? ''));
}

/**
 * The transitions that suit two tracks, best first; the fade, which always works, comes last:
 * - Beatmixes need tempos that can be matched. Between four-on-the-floor genres (house, techno,
 *   trance, disco) the bassline swap comes first; otherwise the single phrase beatmix.
 * - Songs with known beats whose tempos do not match are cut on the beat when the next one starts
 *   strong.
 * - Anything else, or when the analysis is missing, fades.
 */
export function preferredTransitions(ctx: TransitionContext): TransitionKind[] {
  const prefs: TransitionKind[] = [];
  const strong = startsStrong(ctx);
  const dance =
    inFamily(ctx.out.styles, FOUR_ON_THE_FLOOR) && inFamily(ctx.in.styles, FOUR_ON_THE_FLOOR);
  if (ctx.match && dance) prefs.push('bass-swap', 'phrase');
  if (ctx.match && !dance) prefs.push('phrase');
  const songs = inFamily(ctx.out.styles, SONGS) && inFamily(ctx.in.styles, SONGS);
  if (ctx.out.grid && ctx.in.grid && strong && songs) prefs.push('cut');
  prefs.push('fade');
  return prefs;
}

/** First point of a script, where it has to be under way. */
export function firstAt(script: Script): number {
  return Math.min(script.beginAt, ...script.steps.map((s) => s.at));
}

/**
 * The best transition that still fits in what is left of the outgoing track. The fade always
 * does: when even the planned fade no longer fits (a late decision), it is shortened.
 *
 * With the phrases of the tracks known, beatmixes put their change (the bass swap, or the point
 * where the outgoing track starts to leave) on the start of a phrase of both, and cuts and fades
 * change tracks at the start of a phrase of the outgoing one.
 */
export function planTransition(ctx: TransitionContext): Script {
  for (const kind of preferredTransitions(ctx)) {
    const script = buildScript(kind, ctx);
    if (script && firstAt(script) >= ctx.out.position) return script;
  }
  const room = (ctx.out.end - ctx.out.position) / ctx.out.rate;
  return fade(ctx, Math.max(0, Math.min(ctx.fadeSec, room)));
}

/** The script of one kind of transition, or undefined when the tracks do not allow it. */
export function buildScript(kind: TransitionKind, ctx: TransitionContext): Script | undefined {
  switch (kind) {
    case 'fade':
      return fade(ctx, ctx.fadeSec);
    case 'cut':
      return cut(ctx);
    case 'phrase':
      return beatmix(ctx, 'phrase');
    case 'bass-swap':
      return beatmix(ctx, 'bass-swap');
    case 'drop':
      // Only on demand (see dropScript): it needs a press of the button and its timing.
      return undefined;
  }
}

/** Fade (#1): a bold drop then a slow fade; the next track starts at full volume near the end. */
function fade(ctx: TransitionContext, fadeSec: number): Script {
  const { out } = ctx;
  const change = lastPhraseStart(ctx, (1 - FADE_ENTRY) * fadeSec);
  if (change !== undefined) {
    const from = change - FADE_ENTRY * fadeSec * out.rate;
    const script = fadeAt(ctx, fadeSec, from, change, from + fadeSec * out.rate);
    if (firstAt(script) >= out.position) return script;
  }
  const grid = usable(out.grid, out.end);
  const endAt = grid ? beatAtOrBefore(grid, out.end) : out.end;
  const fadeStart = endAt - fadeSec * out.rate;
  let at = fadeStart + FADE_ENTRY * fadeSec * out.rate;
  if (grid) at = Math.min(endAt, Math.max(fadeStart, nearestBeat(grid, at)));
  return fadeAt(ctx, fadeSec, fadeStart, at, endAt);
}

function fadeAt(
  ctx: TransitionContext,
  fadeSec: number,
  fadeStart: number,
  at: number,
  endAt: number,
): Script {
  return {
    kind: 'fade',
    ...comeIn(ctx, at, entryPoint(ctx, false)),
    endAt,
    steps: sortSteps([
      { at: fadeStart, deck: 'out', gain: { to: 0, sec: fadeSec, curve: 'fade-out' } },
      { at, deck: 'in', gain: { to: 1, sec: SWITCH_SEC, curve: 'linear' } },
    ]),
  };
}

/**
 * The last phrase of the outgoing track that starts late enough to leave there, on its nearest
 * beat. `tailSec`: what still has to sound after it.
 */
function lastPhraseStart(ctx: TransitionContext, tailSec: number): number | undefined {
  const { out } = ctx;
  for (const { startSec } of [...(out.phrases ?? [])].reverse()) {
    if (startSec <= 0 || out.end - startSec > MAX_EARLY_SWITCH_SEC * out.rate) return undefined;
    const grid = usable(out.grid, startSec);
    const at = grid ? nearestBeat(grid, startSec) : startSec;
    if (at + tailSec * out.rate <= out.end) return at;
  }
  return undefined;
}

/**
 * Cut (#2): an instant switch at the start of the outgoing track's last phrase, or on the last beat
 * before it starts to fade.
 */
function cut(ctx: TransitionContext): Script | undefined {
  const grid = usable(ctx.out.grid, ctx.out.end);
  if (!grid) return undefined;
  const change = lastPhraseStart(ctx, 0);
  if (change !== undefined) {
    const script = switchAt(ctx, 'cut', change);
    if (firstAt(script) >= ctx.out.position) return script;
  }
  return switchAt(ctx, 'cut', beatAtOrBefore(grid, ctx.out.end));
}

function switchAt(ctx: TransitionContext, kind: 'cut', at: number): Script {
  return {
    kind,
    ...comeIn(ctx, at, entryPoint(ctx, true)),
    endAt: at,
    steps: [
      { at, deck: 'out', gain: { to: 0, sec: SWITCH_SEC, curve: 'linear' } },
      { at, deck: 'in', gain: { to: 1, sec: SWITCH_SEC, curve: 'linear' } },
    ],
  };
}

/**
 * Where a beatmix goes, in beats of the outgoing grid: silent for `lead`, both tracks heard for
 * `pre`, the change (the bass swap, or the start of the phrase mix's way out), and `post` until the
 * outgoing track is gone.
 */
interface Placement {
  change: number;
  lead: number;
  pre: number;
  post: number;
  /** Incoming position when it starts, silent. */
  inStart: number;
}

/** A place to change tracks: where a phrase starts, or 8 bars (or 16, 24…) into one, in beats. */
interface Anchor {
  beat: number;
  cost: number;
}

/** Costs in points: what one thing is worth against another when placing a beatmix. */
const INSIDE_PHRASE_COST = 2;
const NO_PHRASE_COST = 4;
/** Each second of either track that is not heard. */
const LOST_SECOND_COST = 0.05;
/** Each part of the mix cut by half. */
const HALF_OVERLAP_COST = 0.5;
const PHRASE_BEATS = 32;
/** Best phrases to leave the outgoing track at, and to bring the incoming one's bass in at. */
const OUT_COST = (kind: PhraseKind) => (kind === 'outro' ? 0 : kind === 'break' ? 0.3 : 0.6);
const IN_COST = (kind: PhraseKind) => (kind === 'groove' || kind === 'drop' ? 0 : 0.5);

function anchorsOf(
  phrases: readonly Phrase[] | undefined,
  from: number,
  to: number,
  beatAt: (sec: number) => number,
  kindCost: (kind: PhraseKind) => number,
): Anchor[] {
  const anchors: Anchor[] = [];
  phrases?.forEach(({ startSec, kind }, i) => {
    const end = phrases[i + 1]?.startSec ?? to;
    if (end < from || startSec > to) return;
    const first = Math.round(beatAt(startSec));
    const last = beatAt(Math.min(end, to));
    const cost = kindCost(kind);
    anchors.push({ beat: first, cost });
    // Not closer than four bars to the next phrase, which is the better place.
    for (let beat = first + PHRASE_BEATS; beat <= last - PHRASE_BEATS / 2; beat += PHRASE_BEATS)
      anchors.push({ beat, cost: cost + INSIDE_PHRASE_COST });
  });
  return anchors;
}

/**
 * Single phrase beatmix (#3) and bassline swap (#4). Phrase: 4 silent bars to lock on, 8 bars
 * together, 1 bar to mix out. Bassline swap: 4 silent bars, 8 bars with the incoming bass removed,
 * swap, then 8 bars where the outgoing track, without bass, fades out (its last 4 bars).
 *
 * Without phrases it ends on the outgoing track's last loud beat and brings the incoming one in
 * from its start. With them, every pair of places is tried, also with a part of the mix cut by half
 * when an intro or an outro is short, and the cheapest wins: on a phrase of both tracks, with little
 * of either lost.
 */
function beatmix(ctx: TransitionContext, kind: 'phrase' | 'bass-swap'): Script | undefined {
  const { out, match } = ctx;
  const incoming = ctx.in;
  const grid = usable(out.grid, out.end);
  if (!match || !grid || !incoming.grid) return undefined;
  const p = period(grid);
  const swap = kind === 'bass-swap';
  const fullPost = swap ? 32 : 4;
  const outBeat = (sec: number) => (sec - grid.beatSec) / p;
  const outTime = (beat: number) => grid.beatSec + beat * p;
  const inBeat = (sec: number) => (sec - match.anchorSec) / match.periodSec;
  const inTime = (beat: number) => match.anchorSec + beat * match.periodSec;
  const lastBeat = Math.floor(outBeat(out.end) + 1e-6);

  const plainAt = (change: number, post: number): Placement => ({
    change,
    lead: 16,
    pre: 32,
    post,
    inStart: alignedStart(grid, outTime(change - 48), match, incoming.start),
  });
  const plain = beatmixAt(ctx, kind, plainAt(lastBeat - fullPost, fullPost));

  const outAnchors = anchorsOf(
    out.phrases,
    out.end - (MAX_EARLY_SEC + 30) * out.rate,
    out.end,
    outBeat,
    OUT_COST,
  );
  const inAnchors = anchorsOf(
    incoming.phrases,
    incoming.start,
    incoming.start + (incoming.end - incoming.start) * MAX_IN_SHARE,
    inBeat,
    IN_COST,
  );
  if (outAnchors.length === 0 && inAnchors.length === 0) return plain;

  let best: { script: Script; cost: number } | undefined;
  const consider = (place: Placement, placeCost: number) => {
    const script = beatmixAt(ctx, kind, place);
    if (!script || script.beginAt < out.position) return;
    const inAudible = place.inStart + ((script.audibleAt - script.beginAt) / out.rate) * match.rate;
    const lost =
      Math.max(0, (out.end - script.endAt) / out.rate) + Math.max(0, inAudible - incoming.start);
    const cost =
      placeCost +
      LOST_SECOND_COST * lost +
      HALF_OVERLAP_COST * (Math.log2(32 / place.pre) + Math.log2(fullPost / place.post));
    if (!best || cost < best.cost - 1e-9) best = { script, cost };
  };

  for (const post of swap ? [32, 16] : [4]) {
    const changes: Anchor[] = [{ beat: lastBeat - post, cost: NO_PHRASE_COST }];
    for (const anchor of outAnchors) {
      const end = outTime(anchor.beat + post);
      if (end <= out.end + 2 * p && out.end - end <= MAX_EARLY_SEC * out.rate) changes.push(anchor);
    }
    for (const change of changes) {
      consider(plainAt(change.beat, post), change.cost + NO_PHRASE_COST);
      for (const anchor of inAnchors) {
        for (const pre of swap ? [32, 16] : [32, 16, 8]) {
          // The silent lead may play the silence before the track, not before the file.
          if (inTime(anchor.beat - pre + 0.5) < incoming.start) continue;
          const lead = [16, 8, 4].find((beats) => inTime(anchor.beat - pre - beats) >= 0);
          if (lead === undefined) continue;
          const inStart = inTime(anchor.beat - pre - lead);
          consider({ change: change.beat, lead, pre, post, inStart }, change.cost + anchor.cost);
        }
      }
    }
  }
  return best?.script ?? plain;
}

/** Undefined when the grids do not reach, or it takes too much of the incoming track. */
function beatmixAt(
  ctx: TransitionContext,
  kind: 'phrase' | 'bass-swap',
  place: Placement,
): Script | undefined {
  const { out, match } = ctx;
  if (!match || !out.grid || !ctx.in.grid) return undefined;
  const p = period(out.grid);
  const { beatSec } = out.grid;
  const beat = p / out.rate;
  const swap = kind === 'bass-swap';
  const changeAt = beatSec + place.change * p;
  const audibleAt = changeAt - place.pre * p;
  const beginAt = audibleAt - place.lead * p;
  const endAt = changeAt + place.post * p;
  const mixOut = swap ? changeAt + (place.post / 2) * p : changeAt;
  if (!gridCovers(out.grid, beginAt) || !gridCovers(ctx.in.grid, place.inStart)) return undefined;
  const inLength = ((endAt - beginAt) / out.rate) * match.rate;
  if (place.inStart + inLength > ctx.in.start + (ctx.in.end - ctx.in.start) * MAX_IN_SHARE)
    return undefined;
  const bringIn = (swap ? 4 : 1) * beat;
  const steps: Step[] = [
    { at: audibleAt, deck: 'out', gain: { to: CENTER, sec: bringIn, curve: 'linear' } },
    { at: audibleAt, deck: 'in', gain: { to: CENTER, sec: bringIn, curve: 'linear' } },
  ];
  if (swap) {
    steps.push(
      { at: changeAt, deck: 'out', lowCut: true },
      { at: changeAt, deck: 'in', lowCut: false },
    );
  }
  const outSec = (endAt - mixOut) / out.rate;
  steps.push(
    { at: mixOut, deck: 'out', gain: { to: 0, sec: outSec, curve: 'linear' } },
    { at: mixOut, deck: 'in', gain: { to: 1, sec: outSec, curve: 'linear' } },
  );
  return {
    kind,
    beginAt,
    inStart: place.inStart,
    inRate: match.rate,
    inLowCut: swap,
    audibleAt,
    endAt,
    matched: true,
    steps,
  };
}

/**
 * Brings the incoming track in at its own tempo so that it is at `entry` when the outgoing one
 * reaches `at`, after a short silent lead to put it exactly in place.
 */
function comeIn(
  ctx: TransitionContext,
  at: number,
  entry: number,
): Pick<Script, 'beginAt' | 'inStart' | 'inRate' | 'inLowCut' | 'audibleAt' | 'matched'> {
  const lead = Math.min(PREROLL_SEC, entry);
  return {
    beginAt: at - lead * ctx.out.rate,
    inStart: entry - lead,
    inRate: 1,
    inLowCut: false,
    audibleAt: at,
    matched: false,
  };
}

/**
 * Where the incoming track comes in: on its first beat, or (`skipIntro`) on its first beat at full
 * level when that is a short way in, as a radio edit would.
 */
function entryPoint(ctx: TransitionContext, skipIntro: boolean): number {
  const { start, loud } = ctx.in;
  const target = skipIntro && loud !== undefined && startsStrong(ctx) ? loud : start;
  const grid = usable(ctx.in.grid, target);
  if (!grid) return target;
  const beat = nearestBeat(grid, target);
  return beat >= start - 1e-6 ? beat : beat + period(grid);
}

function startsStrong(ctx: TransitionContext): boolean {
  const { start, loud } = ctx.in;
  return loud !== undefined && loud - start <= MAX_INTRO_SKIP_SEC;
}

function sortSteps(steps: Step[]): Step[] {
  return steps.sort((a, b) => a.at - b.at);
}

function usable(grid: BeatGrid | undefined, at: number): BeatGrid | undefined {
  return grid && gridCovers(grid, at) ? grid : undefined;
}

function period(grid: BeatGrid): number {
  return 60 / grid.bpm;
}

function beatAtOrBefore(grid: BeatGrid, x: number): number {
  const p = period(grid);
  return grid.beatSec + Math.floor((x - grid.beatSec) / p + 1e-6) * p;
}

function nearestBeat(grid: BeatGrid, x: number): number {
  const p = period(grid);
  return grid.beatSec + Math.round((x - grid.beatSec) / p) * p;
}

/** Drops: a build-up of this many bars at most, from the next beat, ended by one beat of silence. */
export const DROP_BARS = 8;
/** High-pass cutoff with the filter open (inaudible), and where the build-up's sweep ends. */
export const FILTER_OPEN_HZ = 10;
const SWEEP_TOP_HZ = 1200;

export type DropMode = 'next' | 'here';

/** When a drop pressed now would build up and land; all positions of the playing track. */
export interface DropTiming {
  /** Build-up start: the next beat. */
  startAt: number;
  /** One beat of silence before the drop. */
  silenceAt: number;
  /** The drop: the next track (or this one, back in full) lands here. */
  dropAt: number;
  bars: number;
}

/**
 * Timing of a drop pressed with the track at `position`: from the next beat, DROP_BARS bars of
 * build-up or as many whole bars as fit before `limit`, or undefined when not even one does.
 * Without a beat grid the bars follow `bpm` from the press (not locked to the beat).
 */
export function dropTiming(
  out: { position: number; rate: number; grid?: BeatGrid | undefined; bpm?: number | undefined },
  limit: number,
): DropTiming | undefined {
  const grid = usable(out.grid, out.position);
  const p = grid ? period(grid) : out.bpm ? 60 / out.bpm : undefined;
  if (!p) return undefined;
  const earliest = out.position + LOOKAHEAD_SEC * out.rate;
  const startAt = grid ? beatAtOrBefore(grid, earliest - 1e-6) + p : earliest;
  const bars = Math.min(DROP_BARS, Math.floor((limit - startAt) / (4 * p) + 1e-9));
  if (bars < 1) return undefined;
  const dropAt = startAt + bars * 4 * p;
  return { startAt, silenceAt: dropAt - p, dropAt, bars };
}

/** Build-up on the playing track: high-pass sweep and noise riser, then a beat of silence. */
function buildUp(t: DropTiming, rate: number): Step[] {
  const sec = (t.silenceAt - t.startAt) / rate;
  return [
    { at: t.startAt, deck: 'out', highPass: { hz: SWEEP_TOP_HZ, sec }, riser: { sec } },
    { at: t.silenceAt, deck: 'out', gain: { to: 0, sec: SWITCH_SEC, curve: 'linear' } },
  ];
}

/**
 * Drop into the next track: it lands at full volume and at its own tempo, on its first drop or,
 * without one, where it gets loud.
 */
export function dropScript(ctx: TransitionContext, t: DropTiming): Script {
  const { drop, start, end } = ctx.in;
  const onDrop = drop !== undefined && drop >= start && drop + DROP_ROOM_SEC <= end;
  return {
    kind: 'drop',
    ...comeIn(ctx, t.dropAt, onDrop ? drop : entryPoint(ctx, true)),
    endAt: t.dropAt,
    steps: sortSteps([
      ...buildUp(t, ctx.out.rate),
      { at: t.dropAt, deck: 'in', gain: { to: 1, sec: SWITCH_SEC, curve: 'linear' } },
    ]),
  };
}

/** Drop inside the playing track: after the build-up and the silence it comes back in full. */
export function inTrackDropSteps(t: DropTiming, rate: number): Step[] {
  return [
    ...buildUp(t, rate),
    {
      at: t.dropAt,
      deck: 'out',
      gain: { to: 1, sec: SWITCH_SEC, curve: 'linear' },
      highPass: { hz: FILTER_OPEN_HZ, sec: 0 },
    },
  ];
}

/**
 * Gain of a fade-out at `progress` (0..1) as a share of its starting level: a bold drop of 6 dB
 * in the first tenth, so that everyone hears the track is going, then a slow fade to silence.
 */
export function fadeOutCurve(progress: number): number {
  const p = Math.min(1, Math.max(0, progress));
  return p < 0.1 ? 1 - 5 * p : 0.5 * ((1 - p) / 0.9) ** 2;
}
