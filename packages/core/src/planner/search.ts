import { keyTransitionCost } from '../camelot';
import { createRng, type Rng } from '../random';
import { neighborStyles, normalizeStyle } from '../styles';
import { bandDeviationPct, idealDeviationPct, TEMPO_FACTORS } from '../tempo';
import { entrySlotEnd } from '../playback';
import type { CandidateTrack, PlanEntry, SessionSpec, TargetCurve, TempoFactor } from '../types';
import { boundaryErrorEstimator } from './estimator';
import {
  BOUNDARY_TOLERANCE_SEC,
  TRIMMED_BOUNDARY_TOLERANCE_SEC,
  type CostWeights,
} from './options';
import type { RelaxationLevel } from './relax';

const WINDOW_SAMPLES = 6;

export interface SearchSetup {
  spec: SessionSpec;
  curve: TargetCurve;
  weights: CostWeights;
  /** Tracks with a BPM, minus exclusions. */
  pool: readonly CandidateTrack[];
  prefix: readonly PlanEntry[];
  beamWidth: number;
  childrenPerState: number;
  /**
   * Plan only up to this session time, treated as a boundary (used to fill the gap before an
   * anchored track). Defaults to the end of the curve.
   */
  stopAtSec?: number;
}

export interface SearchResult {
  entries: PlanEntry[];
  /**
   * True when the plan ends earlier than the boundary tolerance allows: candidates ran out, so a
   * relaxation step may help.
   */
  stuck: boolean;
  endSec: number;
}

interface TrackOption {
  track: CandidateTrack;
  effectiveBpm: number;
  tempoFactor: TempoFactor;
  artists: string[];
  styles: string[];
}

interface Node {
  parent: Node | null;
  entry: PlanEntry | null;
  endSec: number;
  cost: number;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Beam search for one relaxation level (see docs/architecture.md, «Planificador»). */
export class LevelSearch {
  private readonly options: TrackOption[];
  private readonly segmentStyles: Set<string>[];
  private readonly segmentNeighbors: Set<string>[];
  private readonly estimators: ((gapSec: number) => number)[];
  private readonly minHalfSec: number;
  private readonly maxHalfSec: number;
  private readonly rng: Rng;
  /** Boundary errors are scored relative to the accuracy the user can expect. */
  private readonly boundaryScaleSec: number;
  /** Where this search ends, and the boundaries it must respect up to there. */
  private readonly total: number;
  private readonly boundaries: number[];

  constructor(
    private readonly setup: SearchSetup,
    private readonly level: RelaxationLevel,
  ) {
    const { spec, curve, pool } = setup;
    this.rng = createRng(spec.seed);
    this.total = Math.min(setup.stopAtSec ?? curve.durationSec, curve.durationSec);
    this.boundaries = [...curve.boundariesSec.filter((b) => b < this.total - 1e-6), this.total];
    this.boundaryScaleSec =
      spec.maxTrimSec > 0 ? TRIMMED_BOUNDARY_TOLERANCE_SEC : BOUNDARY_TOLERANCE_SEC;
    this.options = this.buildOptions(pool);
    const segments = spec.segments ?? [];
    this.segmentStyles = curve.boundariesSec.map(
      (_, i) => new Set((segments[i]?.styles ?? spec.styles).map(normalizeStyle)),
    );
    this.segmentNeighbors = this.segmentStyles.map(
      (styles) =>
        new Set([...styles].flatMap((s) => neighborStyles(s)).filter((s) => !styles.has(s))),
    );
    const overlap = spec.crossfadeSec;
    const durations = this.options.map((o) => o.track.durationSec - overlap);
    this.minHalfSec = durations.length > 0 ? Math.min(...durations) / 2 : 0;
    this.maxHalfSec = durations.length > 0 ? Math.max(...durations) / 2 : 0;
    this.estimators = curve.boundariesSec.map((end, i) => {
      const start = i === 0 ? 0 : (curve.boundariesSec[i - 1] as number);
      const { lo, hi } = this.bandHull(start, end);
      const eligible = this.options.filter(
        (o) => o.effectiveBpm >= lo && o.effectiveBpm <= hi && this.styleCost(o, i) !== null,
      );
      return boundaryErrorEstimator(
        eligible.map((o) => o.track.durationSec - overlap),
        end - start,
        spec.maxTrimSec,
      );
    });
  }

  private buildOptions(pool: readonly CandidateTrack[]): TrackOption[] {
    const { bpmRange, playlist } = this.setup.spec;
    const factors = this.level.allowHalfDouble ? TEMPO_FACTORS : ([1] as const);
    const out: TrackOption[] = [];
    for (const track of pool) {
      const raw = track.bpm?.bpm;
      // A track must outlast the fades into and out of it.
      if (raw === undefined || !(track.durationSec > 2 * this.setup.spec.crossfadeSec)) continue;
      const artists = track.artists.map((a) => a.toLowerCase());
      const styles = track.genreUnknown ? [] : track.styles.map(normalizeStyle);
      const range = playlist && !track.fallback ? undefined : bpmRange;
      for (const tempoFactor of factors) {
        const effectiveBpm = raw * tempoFactor;
        if (range && (effectiveBpm < range.min || effectiveBpm > range.max)) continue;
        out.push({ track, effectiveBpm, tempoFactor, artists, styles });
      }
    }
    return out.sort((a, b) => a.effectiveBpm - b.effectiveBpm);
  }

  /** Lowest and highest acceptable BPM over [from, to], widened by the tolerance. */
  private bandHull(from: number, to: number): { lo: number; hi: number } {
    const { curve } = this.setup;
    const times: number[] = [];
    for (let k = 0; k <= WINDOW_SAMPLES; k++) times.push(from + ((to - from) * k) / WINDOW_SAMPLES);
    for (const b of curve.boundariesSec) if (b > from && b < to) times.push(b);
    let lo = Number.POSITIVE_INFINITY;
    let hi = Number.NEGATIVE_INFINITY;
    for (const t of times) {
      const p = curve.at(Math.min(t, curve.durationSec - 1e-6));
      lo = Math.min(lo, p.min);
      hi = Math.max(hi, p.max);
    }
    const tol = this.level.tolerancePct / 100;
    return { lo: lo * (1 - tol), hi: hi * (1 + tol) };
  }

  /**
   * 0 for a requested style, 1 for a neighbour (when allowed), null when not eligible. A track
   * whose genre is unknown is never left out. In a playlist session the playlist's own tracks may
   * always be neighbours, so that they come before any stand-in.
   */
  private styleCost(option: TrackOption, segment: number): number | null {
    const requested = this.segmentStyles[segment];
    if (!requested || requested.size === 0 || option.styles.length === 0) return 0;
    if (option.styles.some((s) => requested.has(s))) return 0;
    const neighbors = this.segmentNeighbors[segment];
    const allowed =
      this.level.neighborStyles || (this.setup.spec.playlist && !option.track.fallback);
    if (allowed && neighbors && option.styles.some((s) => neighbors.has(s))) return 1;
    return null;
  }

  private lowerBound(bpm: number): number {
    let lo = 0;
    let hi = this.options.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((this.options[mid] as TrackOption).effectiveBpm < bpm) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Estimated cost of the next boundary for a state ending at `endSec`. */
  private heuristic(endSec: number): number {
    const { curve, weights } = this.setup;
    if (endSec >= this.total) return 0;
    const segment = curve.segmentAt(endSec);
    const gap = (this.boundaries.find((b) => b > endSec) ?? this.total) - endSec;
    const estimate = this.estimators[segment]?.(gap) ?? 0;
    return weights.boundary * (estimate / this.boundaryScaleSec) ** 2;
  }

  /** Children ranked by cost plus lookahead, so that pruning keeps tracks that set up the next boundary. */
  private expand(node: Node): { children: { node: Node; score: number }[]; stop: Node } {
    const { spec, curve, weights: w } = this.setup;
    const t = node.endSec;
    const total = this.total;
    const boundaries = this.boundaries;
    const tol = this.level.tolerancePct;

    const used = new Set<string>();
    const recentArtists = new Set<string>();
    let prev: PlanEntry | null = null;
    let depth = 0;
    for (let n: Node | null = node; n?.entry; n = n.parent) {
      used.add(n.entry.track.id);
      prev ??= n.entry;
      if (depth++ < this.level.artistGap) {
        for (const a of n.entry.track.artists) recentArtists.add(a.toLowerCase());
      }
    }

    const window = this.bandHull(t + this.minHalfSec, Math.min(total, t + this.maxHalfSec));
    const scored: { cost: number; score: number; entry: PlanEntry; endSec: number }[] = [];
    for (let i = this.lowerBound(window.lo); i < this.options.length; i++) {
      const o = this.options[i] as TrackOption;
      if (o.effectiveBpm > window.hi) break;
      if (used.has(o.track.id)) continue;
      const repeats = o.artists.some((a) => recentArtists.has(a));
      // A playlist may be all by one artist: better to repeat than to bring in stand-ins.
      if (repeats && (!spec.playlist || o.track.fallback)) continue;
      // The next track starts `crossfadeSec` before this one ends: plan with that shorter slot.
      const duration = o.track.durationSec - spec.crossfadeSec;
      const mid = t + duration / 2;
      if (mid >= total) continue;
      const segment = curve.segmentAt(mid);
      const target = curve.at(mid);
      const styleCost = this.styleCost(o, segment);
      if (styleCost === null) continue;
      const bandDev = bandDeviationPct(o.effectiveBpm, target);
      if (bandDev > tol) continue;
      const idealDev = idealDeviationPct(o.effectiveBpm, target);

      let cost =
        w.bpm * (bandDev / tol) ** 2 +
        w.ideal * (idealDev / tol) ** 2 +
        w.style * styleCost +
        w.confidence * (1 - (o.track.bpm?.confidence ?? 0)) +
        (o.track.fallback ? w.fallback : 0) +
        (repeats ? w.artist : 0);

      if (prev) {
        const prevBpm = prev.effectiveBpm;
        const rawJumpPct = (Math.abs(o.effectiveBpm - prevBpm) / prevBpm) * 100;
        const curveJump = target.ideal - prev.targetBpm;
        const jumpDevPct = (Math.abs(o.effectiveBpm - prevBpm - curveJump) / prevBpm) * 100;
        // Within a segment the BPM may not jump more than the tolerance; at a segment change it
        // may follow the step the plan asks for.
        if (rawJumpPct > tol && !(segment !== prev.segmentIndex && jumpDevPct <= tol)) continue;
        cost += w.jump * (jumpDevPct / tol) ** 2;
        const prevKey = prev.track.bpm?.key;
        const key = o.track.bpm?.key;
        if (prevKey && key) cost += w.key * keyTransitionCost(prevKey, key);
      }

      const end = t + duration;
      const nextBoundary = boundaries.find((b) => b > mid) as number;
      const endSec =
        spec.maxTrimSec > 0 && end > nextBoundary
          ? Math.max(nextBoundary, end - spec.maxTrimSec)
          : end;
      for (const b of boundaries) {
        if (b <= t) continue;
        if (b > endSec) break;
        const error = b <= mid ? b - t : endSec - b;
        cost += w.boundary * (error / this.boundaryScaleSec) ** 2;
      }
      if (endSec < end) cost += (w.trim * (end - endSec)) / spec.maxTrimSec;
      cost += w.noise * this.rng();

      scored.push({
        cost,
        score: node.cost + cost + this.heuristic(endSec),
        endSec,
        entry: {
          track: o.track,
          startSec: t,
          cueInSec: 0,
          cueOutSec: o.track.durationSec - (end - endSec),
          effectiveBpm: o.effectiveBpm,
          tempoFactor: o.tempoFactor,
          targetBpm: round2(target.ideal),
          deviationPct: round2(idealDev),
          segmentIndex: segment,
          pinned: false,
        },
      });
    }

    scored.sort((a, b) => a.score - b.score);
    const children = scored.slice(0, this.setup.childrenPerState).map((s) => ({
      score: s.score,
      node: { parent: node, entry: s.entry, endSec: s.endSec, cost: node.cost + s.cost },
    }));

    let stopCost = node.cost;
    for (const b of boundaries) {
      if (b > t) stopCost += w.boundary * ((b - t) / this.boundaryScaleSec) ** 2;
    }
    return {
      children,
      stop: { parent: node.parent, entry: node.entry, endSec: t, cost: stopCost },
    };
  }

  run(): SearchResult {
    const total = this.total;
    let root: Node = { parent: null, entry: null, endSec: 0, cost: 0 };
    for (const entry of this.setup.prefix) {
      root = {
        parent: root,
        entry,
        endSec: entrySlotEnd(entry, this.setup.spec.crossfadeSec),
        cost: 0,
      };
    }

    let best: Node | null = root.endSec >= total ? root : null;
    const offer = (node: Node) => {
      if (!best || node.cost < best.cost) best = node;
    };

    let beam: Node[] = best ? [] : [root];
    while (beam.length > 0) {
      const next: { node: Node; score: number }[] = [];
      for (const state of beam) {
        const { children, stop } = this.expand(state);
        offer(stop);
        for (const child of children) {
          if (child.node.endSec >= total - 1e-6) offer(child.node);
          else next.push(child);
        }
      }
      next.sort((a, b) => a.score - b.score);
      beam = next.slice(0, this.setup.beamWidth).map((n) => n.node);
    }

    const result = best as Node | null;
    const entries: PlanEntry[] = [];
    for (let n = result; n?.entry; n = n.parent) entries.push(n.entry);
    entries.reverse();
    const endSec = result?.endSec ?? 0;
    return { entries, stuck: total - endSec > this.boundaryScaleSec, endSec };
  }
}
