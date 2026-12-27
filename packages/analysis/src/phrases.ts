import { percentile } from './bass';
import { stft } from './fft';

/** What a stretch of a track is, as a DJ would call it. */
export type PhraseKind = 'intro' | 'groove' | 'build' | 'drop' | 'break' | 'outro';

/** A phrase lasts until the next one starts (the last, until the end). */
export interface Phrase {
  startSec: number;
  kind: PhraseKind;
}

/** The bars of a track at a steady tempo. */
export interface BarGrid {
  bpm: number;
  /** Any first beat of a bar. */
  downbeatSec: number;
}

const FRAME = 2048;
const BANDS = 12;
const LOWEST_HZ = 30;
const HIGHEST_HZ = 10500;
const BASS_HZ = 150;
/** Band levels below this (against the band's own loud bars) all count as silent. */
const FLOOR_DB = -30;
const MIN_TRACK_SEC = 30;
const MIN_BARS = 16;
const BAR_SEC_WITHOUT_GRID = 2;

/** What a cut costs, in dB² per band summed over bars. */
const CUT_COST = 95;
const MIN_STRETCH_BARS = 4;

const FULL_BASS_DB = -5; // at least this: the kick and bass are in
const FULL_TEXTURE_DB = -5.5; // at least this: the whole arrangement
const PEAK_LOUDNESS_DB = -1.6; // at least this: as loud as the track gets
const MAX_DROP_BARS = 32; // what comes later than this after a drop is groove
const BUILD_RISE_DB = 2;
const MAX_BUILD_BARS = 16;
const MAX_INTRO_SHARE = 0.34;
const MAX_OUTRO_SHARE = 0.3;

const toDb = (power: number) => 10 * Math.log10(Math.max(power, 1e-12));

/** The start of every bar from the first downbeat; the last value is the track's end. */
function barTimes(grid: BarGrid | undefined, seconds: number): number[] {
  const bar = grid ? 240 / grid.bpm : BAR_SEC_WITHOUT_GRID;
  const first = grid ? ((grid.downbeatSec % bar) + bar) % bar : 0;
  const times: number[] = [];
  for (let n = 0; first + n * bar < seconds; n++) times.push(first + n * bar);
  // A last bar cut short belongs to the one before it.
  if (times.length > 2 && seconds - (times.at(-1) as number) < bar / 2) times.pop();
  return [...times, seconds];
}

interface Bar {
  bands: number[];
  bass: number;
  total: number;
}

function measureBars(mono: Float32Array, rate: number, times: readonly number[]): Bar[] {
  const bandOf = Array.from({ length: FRAME / 2 + 1 }, (_, k) => {
    const hz = (k * rate) / FRAME;
    if (hz < LOWEST_HZ || hz >= HIGHEST_HZ) return -1;
    return Math.min(
      BANDS - 1,
      Math.floor((Math.log(hz / LOWEST_HZ) / Math.log(HIGHEST_HZ / LOWEST_HZ)) * BANDS),
    );
  });
  const lastBassBin = Math.floor((BASS_HZ * FRAME) / rate);
  const bars = times
    .slice(1)
    .map(() => ({ bands: new Array<number>(BANDS).fill(0), bass: 0, total: 0, frames: 0 }));
  let index = 0;
  stft(mono, FRAME, FRAME / 2, (i, mags) => {
    const middle = ((i + 1) * FRAME) / 2 / rate;
    if (middle < (times[0] as number)) return;
    while (index + 1 < bars.length && middle >= (times[index + 1] as number)) index++;
    const bar = bars[index] as (typeof bars)[number];
    for (let k = 1; k <= FRAME / 2; k++) {
      const power = (mags[k] as number) ** 2;
      const band = bandOf[k] as number;
      if (band >= 0) bar.bands[band] = (bar.bands[band] as number) + power;
      if (k <= lastBassBin) bar.bass += power;
      bar.total += power;
    }
    bar.frames++;
  });
  return bars.map(({ bands, bass, total, frames }) => {
    const n = Math.max(1, frames);
    return { bands: bands.map((p) => p / n), bass: bass / n, total: total / n };
  });
}

/** Each band in dB against its own loud bars, so that every band weighs the same. */
function relativeLevels(bars: readonly Bar[]): number[][] {
  const references = Array.from({ length: BANDS }, (_, b) =>
    toDb(
      percentile(
        bars.map((bar) => bar.bands[b] as number),
        0.8,
      ),
    ),
  );
  return bars.map((bar) =>
    bar.bands.map((p, b) => Math.min(6, Math.max(FLOOR_DB, toDb(p) - (references[b] as number)))),
  );
}

function lengthCost(bars: number): number {
  if (bars % 8 === 0) return 0;
  return CUT_COST * (bars % 4 === 0 ? 0.35 : bars % 2 === 0 ? 0.9 : 1.3);
}

/**
 * The first bar of every stretch: the cuts that leave the most even stretches with the fewest cuts.
 * Dance music changes every 8 or 16 bars, so stretches of 8 cost less than those of 4, and those
 * less than odd ones.
 */
function split(levels: readonly number[][]): number[] {
  const n = levels.length;
  const sums = [new Float64Array(BANDS)];
  const squares = [new Float64Array(BANDS)];
  levels.forEach((row, i) => {
    sums.push((sums[i] as Float64Array).map((v, b) => v + (row[b] as number)));
    squares.push((squares[i] as Float64Array).map((v, b) => v + (row[b] as number) ** 2));
  });
  const unevenness = (from: number, to: number) => {
    let total = 0;
    for (let b = 0; b < BANDS; b++) {
      const sum = (sums[to]?.[b] as number) - (sums[from]?.[b] as number);
      total +=
        (squares[to]?.[b] as number) - (squares[from]?.[b] as number) - (sum * sum) / (to - from);
    }
    return Math.max(0, total) / BANDS;
  };
  const best = new Array<number>(n + 1).fill(Number.POSITIVE_INFINITY);
  const from = new Array<number>(n + 1).fill(0);
  best[0] = 0;
  for (let to = MIN_STRETCH_BARS; to <= n; to++) {
    for (let start = 0; start <= to - MIN_STRETCH_BARS; start++) {
      if ((best[start] as number) === Number.POSITIVE_INFINITY) continue;
      // The first stretch may start on a pick-up, and the last one ends with the file.
      const length = to === n ? 0 : lengthCost(to - start) * (start === 0 ? 0.5 : 1);
      const cost = (best[start] as number) + unevenness(start, to) + CUT_COST + length;
      if (cost < (best[to] as number)) {
        best[to] = cost;
        from[to] = start;
      }
    }
  }
  const starts: number[] = [];
  for (let to = n; to > 0; to = from[to] as number) starts.unshift(from[to] as number);
  return starts;
}

interface Stretch {
  firstBar: number;
  bars: number;
  startSec: number;
  bassDb: number;
  loudnessDb: number;
  textureDb: number;
  /** How much the mids and highs grow from its start to its end. */
  riseDb: number;
  kind: PhraseKind;
}

function name(list: Stretch[], barCount: number): void {
  const full = (s: Stretch) => s.bassDb >= FULL_BASS_DB;
  const complete = (s: Stretch) => full(s) && s.textureDb >= FULL_TEXTURE_DB;
  // The intro and the outro: what is not yet, or no longer, the whole arrangement.
  const first = list.findIndex(complete);
  const last = list.findLastIndex(complete);
  if (first < 0) return; // Nothing stands out: one long groove.
  for (const s of list) s.kind = full(s) ? 'groove' : 'break';

  // A drop: the low end comes back in full, as loud as the track gets, after a stretch without
  // it. What follows at the same level is still the drop, for a while. Where the beat first comes
  // in after the intro is a drop only out of a build-up.
  let dropBar = 0;
  for (let i = 1; i < list.length; i++) {
    const s = list[i] as Stretch;
    const before = list[i - 1] as Stretch;
    if (!full(s) || s.loudnessDb < PEAK_LOUDNESS_DB) continue;
    if (!full(before) && (i > first || before.riseDb >= BUILD_RISE_DB)) {
      s.kind = 'drop';
      dropBar = s.firstBar;
    } else if (before.kind === 'drop' && s.firstBar - dropBar < MAX_DROP_BARS) s.kind = 'drop';
  }
  // The build-up: what leads to a drop, when it rises.
  list.forEach((s, i) => {
    if (!full(s) && list[i + 1]?.kind === 'drop' && s.riseDb >= BUILD_RISE_DB) s.kind = 'build';
  });
  list.forEach((s, i) => {
    const early = s.firstBar + s.bars <= MAX_INTRO_SHARE * barCount && s.kind !== 'build';
    if (i < first && (early || i === 0)) s.kind = 'intro';
    if (i > last && s.firstBar >= (1 - MAX_OUTRO_SHARE) * barCount) s.kind = 'outro';
  });
}

/**
 * The phrases of a track: intro, groove, build-up, drop, breakdown and outro. The level of twelve
 * frequency bands is measured bar by bar, the bars are split where the sound changes, and each
 * stretch is named from its low end and its loudness against the track's own. Empty when the track
 * is too short or silent. Ported from FluidoDJ (PhraseAnalyzer), tuned there on electronic music.
 */
export function findPhrases(mono: Float32Array, rate: number, grid?: BarGrid): Phrase[] {
  const seconds = mono.length / rate;
  if (seconds < MIN_TRACK_SEC) return [];
  const times = barTimes(grid, seconds);
  if (times.length - 1 < MIN_BARS) return [];
  const bars = measureBars(mono, rate, times);
  const bass = bars.map((b) => b.bass);
  const total = bars.map((b) => b.total);
  const fullBass = toDb(percentile(bass, 0.75));
  const fullTotal = toDb(percentile(total, 0.85));
  if (fullTotal < -60) return [];

  const levels = relativeLevels(bars);
  const texture = levels.map((row) => row.reduce((s, v) => s + v, 0) / BANDS);
  const starts = split(levels);
  const list = starts.map((firstBar, i): Stretch => {
    const end = starts[i + 1] ?? bars.length;
    // Medians, so that one fill or one bar of silence decides nothing.
    const median = (values: readonly number[]) => percentile(values.slice(firstBar, end), 0.5);
    const above = (from: number, to: number) =>
      bars.slice(from, to).reduce((s, b) => s + toDb(b.total - b.bass), 0) / Math.max(1, to - from);
    const part = Math.max(1, Math.floor((end - firstBar) / 3));
    return {
      firstBar,
      bars: end - firstBar,
      startSec: i === 0 ? 0 : (times[firstBar] as number),
      bassDb: toDb(median(bass)) - fullBass,
      loudnessDb: toDb(median(total)) - fullTotal,
      textureDb: median(texture),
      riseDb: above(end - part, end) - above(firstBar, firstBar + part),
      kind: 'groove',
    };
  });
  name(list, bars.length);

  const phrases: Phrase[] = [];
  // Neighbours with the same name are one phrase.
  const add = (startSec: number, kind: PhraseKind) => {
    if (phrases.at(-1)?.kind !== kind)
      phrases.push({ startSec: Math.round(startSec * 1000) / 1000, kind });
  };
  list.forEach((s, i) => {
    if (s.kind === 'build' && s.bars > MAX_BUILD_BARS) {
      // A whole breakdown that rises: only its last bars are the build-up.
      add(s.startSec, i === 0 ? 'intro' : 'break');
      add(times[s.firstBar + s.bars - MAX_BUILD_BARS] as number, 'build');
    } else add(s.startSec, s.kind);
  });
  return phrases;
}
