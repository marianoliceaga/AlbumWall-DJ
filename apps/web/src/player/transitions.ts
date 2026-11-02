import type { MixPoints } from '@batidj/analysis';
import { normalizeStyle, styleFamily } from '@batidj/core';
import { alignedStart, gridCovers, type BeatGrid, type BeatMatch } from './beats';

/**
 * The five basic DJ transitions:
 * - fade: the outgoing track drops quickly, then fades slowly; the next one starts at full volume
 *   on a beat as the old one disappears. Works across tempos and genres: the default.
 * - end-to-end: the outgoing track plays to its clean ending and the next one starts with a bang on
 *   the following beat.
 * - cut: on a beat near the end of the outgoing track, the next one takes over instantly.
 * - phrase: single phrase beatmix. The next track starts silently on the beat, plays together with
 *   the outgoing one for a phrase (8 bars), then the outgoing one is mixed out.
 * - bass-swap: a longer beatmix where the next track comes in without bass; after a phrase the
 *   basslines are swapped, and the outgoing track, now without bass, fades out over another one.
 */
export type TransitionKind = 'fade' | 'end-to-end' | 'cut' | 'phrase' | 'bass-swap' | 'drop';

/** Spanish names for the UI. */
export const TRANSITION_LABELS: Record<TransitionKind, string> = {
  fade: 'fundido',
  'end-to-end': 'final a final',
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
    /** Where its sound stops, and where the media (or its trim) ends. */
    soundEnd: number;
    hardEnd: number;
    /** Ends cleanly: from full level to silence at once, without a fade-out. */
    cleanEnding: boolean;
    grid?: BeatGrid | undefined;
    styles: readonly string[];
  };
  in: {
    /** First audible point. */
    start: number;
    /** First point at full level, when known. */
    loud?: number | undefined;
    /** End of its playable part. */
    end: number;
    grid?: BeatGrid | undefined;
    styles: readonly string[];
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
/** A track that goes from full level to silence within this long ends cleanly. */
const CLEAN_END_SEC = 2;
/** Ramp for instant switches: short enough to sound instant, long enough not to click. */
const SWITCH_SEC = 0.02;
/** Point of a fade at which the next track comes in. */
const FADE_ENTRY = 0.75;
/** Gain of each track while both play (equal power, like a crossfader in the middle). */
const CENTER = Math.SQRT1_2;
/** A beatmix may take at most this share of the incoming track. */
const MAX_IN_SHARE = 0.5;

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
const DANCE_FAMILIES = new Set(['House', 'Disco y afines', 'Techno', 'Trance', 'Hard Dance']);
const SONG_FAMILIES = new Set(['Latino y urbano', 'Afro y global', 'Hip-hop y R&B']);

function inFamily(styles: readonly string[], family: Set<string>): boolean {
  const families = family === FOUR_ON_THE_FLOOR ? DANCE_FAMILIES : SONG_FAMILIES;
  return styles.some((s) => family.has(normalizeStyle(s)) || families.has(styleFamily(s) ?? ''));
}

/** True when the track goes from full level to silence at once (no fade-out). */
export function endsCleanly(points: MixPoints | undefined): boolean {
  return points !== undefined && points.endSec - points.outSec <= CLEAN_END_SEC;
}

/**
 * The transitions that suit two tracks, best first; the fade, which always works, comes last:
 * - Beatmixes need tempos that can be matched. Between four-on-the-floor genres (house, techno,
 *   trance, disco) the bassline swap comes first; otherwise the single phrase beatmix.
 * - A clean ending followed by a track that starts with a bang calls for end-to-end (before a
 *   phrase beatmix of songs, whose vocals would clash).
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
  if (ctx.out.grid && ctx.out.cleanEnding && strong) prefs.push('end-to-end');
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
    case 'end-to-end':
      return endToEnd(ctx);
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
  const grid = usable(out.grid, out.end);
  const endAt = grid ? beatAtOrBefore(grid, out.end) : out.end;
  const fadeStart = endAt - fadeSec * out.rate;
  let at = fadeStart + FADE_ENTRY * fadeSec * out.rate;
  if (grid) at = Math.min(endAt, Math.max(fadeStart, nearestBeat(grid, at)));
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

/** End-to-end (#2): to the outgoing's last beat, then the next track on the following one. */
function endToEnd(ctx: TransitionContext): Script | undefined {
  const { out } = ctx;
  const grid = usable(out.grid, out.soundEnd);
  if (!grid) return undefined;
  // The beat after the last hit, if the media lasts that long: a little silence is fine.
  const at = beatAtOrBefore(grid, Math.min(out.soundEnd + period(grid) / 2, out.hardEnd - 0.05));
  return switchAt(ctx, 'end-to-end', at);
}

/** Cut (#3): an instant switch on the last beat before the outgoing track starts to fade. */
function cut(ctx: TransitionContext): Script | undefined {
  const grid = usable(ctx.out.grid, ctx.out.end);
  if (!grid) return undefined;
  return switchAt(ctx, 'cut', beatAtOrBefore(grid, ctx.out.end));
}

function switchAt(ctx: TransitionContext, kind: TransitionKind, at: number): Script {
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
 * Single phrase beatmix (#4) and bassline swap (#5), counted in beats back from the outgoing
 * track's last loud beat. Phrase: 4 silent bars to lock on, 8 bars together, 1 bar to mix out.
 * Bassline swap: 4 silent bars, 8 bars with the incoming bass removed, swap, then 8 bars where the
 * outgoing track, without bass, fades out (its last 4 bars).
 */
function beatmix(ctx: TransitionContext, kind: 'phrase' | 'bass-swap'): Script | undefined {
  const { out, match } = ctx;
  const grid = usable(out.grid, out.end);
  if (!match || !grid || !ctx.in.grid) return undefined;
  const p = period(grid);
  const beat = p / out.rate;
  const x = beatAtOrBefore(grid, out.end);
  const swap = kind === 'bass-swap';
  const beginAt = x - (swap ? 80 : 52) * p;
  const audibleAt = x - (swap ? 64 : 36) * p;
  const mixOut = x - (swap ? 16 : 4) * p;
  if (!gridCovers(grid, beginAt)) return undefined;
  const inStart = alignedStart(grid, beginAt, match, ctx.in.start);
  const inLength = ((x - beginAt) / out.rate) * match.rate;
  if (!gridCovers(ctx.in.grid, inStart)) return undefined;
  if (inStart + inLength > ctx.in.start + (ctx.in.end - ctx.in.start) * MAX_IN_SHARE)
    return undefined;
  const bringIn = (swap ? 4 : 1) * beat;
  const steps: Step[] = [
    { at: audibleAt, deck: 'out', gain: { to: CENTER, sec: bringIn, curve: 'linear' } },
    { at: audibleAt, deck: 'in', gain: { to: CENTER, sec: bringIn, curve: 'linear' } },
  ];
  if (swap) {
    const swapAt = x - 32 * p;
    steps.push(
      { at: swapAt, deck: 'out', lowCut: true },
      { at: swapAt, deck: 'in', lowCut: false },
    );
  }
  const outSec = (x - mixOut) / out.rate;
  steps.push(
    { at: mixOut, deck: 'out', gain: { to: 0, sec: outSec, curve: 'linear' } },
    { at: mixOut, deck: 'in', gain: { to: 1, sec: outSec, curve: 'linear' } },
  );
  return {
    kind,
    beginAt,
    inStart,
    inRate: match.rate,
    inLowCut: swap,
    audibleAt,
    endAt: x,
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

/** Drop into the next track: it lands at full volume and at its own tempo, where it gets loud. */
export function dropScript(ctx: TransitionContext, t: DropTiming): Script {
  return {
    kind: 'drop',
    ...comeIn(ctx, t.dropAt, entryPoint(ctx, true)),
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
