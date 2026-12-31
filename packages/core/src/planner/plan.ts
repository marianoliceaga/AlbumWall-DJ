import { buildTargetCurve } from '../curve';
import { entrySlotEnd } from '../playback';
import { validateSpec } from '../spec/validate';
import { normalizeStyle } from '../styles';
import { idealDeviationPct } from '../tempo';
import { formatClock } from '../time';
import type {
  CandidateTrack,
  MixPlan,
  PlanEntry,
  PlanWarning,
  SegmentSummary,
  SessionSpec,
  TargetCurve,
} from '../types';
import {
  BOUNDARY_TOLERANCE_SEC,
  DEFAULT_WEIGHTS,
  TRIMMED_BOUNDARY_TOLERANCE_SEC,
  type PlannerOptions,
} from './options';
import { baseLevel, relaxationSteps, type RelaxationLevel } from './relax';
import { LevelSearch, type SearchResult, type SearchSetup } from './search';

export const DEFAULT_BEAM_WIDTH = 8;
export const DEFAULT_CHILDREN_PER_STATE = 12;

function summarize(
  entries: readonly PlanEntry[],
  curve: TargetCurve,
  crossfadeSec: number,
): SegmentSummary[] {
  return curve.boundariesSec.map((requestedEndSec, i) => {
    const inSegment = entries.filter((e) => e.segmentIndex === i);
    const upTo = entries.filter((e) => e.segmentIndex <= i);
    const last = upTo[upTo.length - 1];
    const mean = inSegment.reduce((sum, e) => sum + e.effectiveBpm, 0) / (inSegment.length || 1);
    return {
      requestedEndSec,
      actualEndSec: last ? entrySlotEnd(last, crossfadeSec) : 0,
      meanBpm: Math.round(mean * 10) / 10,
    };
  });
}

function stylesMatch(track: CandidateTrack, styles: readonly string[]): boolean {
  if (styles.length === 0 || track.styles.length === 0 || track.genreUnknown) return true;
  return track.styles.some((s) => styles.includes(normalizeStyle(s)));
}

/**
 * The target curve planMix uses for this spec and pool (styles-only sessions centre on the tempo
 * of the matching candidates). Exposed so that charts draw exactly what the planner aimed at.
 */
export function sessionCurve(
  spec: SessionSpec,
  pool: readonly CandidateTrack[],
  options: Pick<PlannerOptions, 'horizonSec'> = {},
): TargetCurve {
  const styles = spec.styles.map(normalizeStyle);
  const matching = pool.filter((t) => t.bpm !== undefined && stylesMatch(t, styles));
  // Playlist sessions: the playlist's tempos set the curve, not the stand-ins around them.
  const own = spec.playlist ? matching.filter((t) => !t.fallback) : [];
  const poolBpms = (own.length > 0 ? own : matching).map((t) => t.bpm?.bpm as number);
  return buildTargetCurve(spec, {
    poolBpms,
    ...(options.horizonSec !== undefined ? { horizonSec: options.horizonSec } : {}),
  });
}

/** Gaps shorter than this before an anchor are not worth a search: the anchor just moves up. */
const MIN_ANCHOR_GAP_SEC = 30;

/**
 * Plans around anchors: fills the gap up to each anchor's start time, places the anchor right after
 * (re-targeted for its new position) and finally plans the rest. Only the last stretch decides
 * whether the plan is stuck; the gaps before anchors are best effort.
 */
function searchAround(
  setup: SearchSetup,
  level: RelaxationLevel,
  anchors: readonly PlanEntry[],
): SearchResult {
  const { curve, spec } = setup;
  let prefix = [...setup.prefix];
  const endOfPrefix = () => {
    const last = prefix[prefix.length - 1];
    return last ? entrySlotEnd(last, spec.crossfadeSec) : 0;
  };
  for (const anchor of anchors) {
    if (anchor.startSec - endOfPrefix() >= MIN_ANCHOR_GAP_SEC) {
      prefix = new LevelSearch({ ...setup, prefix, stopAtSec: anchor.startSec }, level).run()
        .entries;
    }
    const startSec = endOfPrefix();
    const slot = anchor.cueOutSec - anchor.cueInSec - spec.crossfadeSec;
    const mid = Math.min(startSec + slot / 2, curve.durationSec - 1e-6);
    const target = curve.at(mid);
    prefix.push({
      ...anchor,
      startSec,
      segmentIndex: curve.segmentAt(mid),
      targetBpm: Math.round(target.ideal * 100) / 100,
      deviationPct: Math.round(idealDeviationPct(anchor.effectiveBpm, target) * 100) / 100,
    });
  }
  return new LevelSearch({ ...setup, prefix }, level).run();
}

/**
 * Builds a session plan from a validated spec and a candidate pool. Never throws on scarce or
 * unsuitable candidates: it relaxes constraints step by step and reports what it did in
 * `warnings`. Throws only when the spec itself is invalid (call validateSpec first).
 */
export function planMix(
  spec: SessionSpec,
  pool: readonly CandidateTrack[],
  options: PlannerOptions = {},
): MixPlan {
  const validation = validateSpec(spec);
  if (validation.errors.length > 0) {
    throw new Error(`Invalid spec: ${validation.errors.map((e) => e.message).join(' ')}`);
  }
  const warnings: PlanWarning[] = [...validation.warnings];
  const anchors = [...(options.anchors ?? [])].sort((a, b) => a.startSec - b.startSec);
  const excluded = new Set([...(options.excludeIds ?? []), ...anchors.map((a) => a.track.id)]);
  const available = pool.filter((t) => !excluded.has(t.id));
  const usable = available.filter((t) => t.bpm !== undefined);
  const missing = available.length - usable.length;
  if (missing > 0) {
    warnings.push({
      code: 'missing-bpm',
      message: `${missing} ${missing === 1 ? 'pista sin BPM conocido se ha' : 'pistas sin BPM conocido se han'} dejado fuera.`,
    });
  }

  const curve = sessionCurve(spec, usable, options);
  if (curve.infinite) {
    warnings.push({
      code: 'horizon',
      message: `Sesión continua: se planifican los próximos ${Math.round(curve.durationSec / 60)} min y el resto se planificará sobre la marcha.`,
    });
  }

  const setup = {
    spec,
    curve,
    weights: { ...DEFAULT_WEIGHTS, ...options.weights },
    pool: usable,
    prefix: options.prefix ?? [],
    beamWidth: options.beamWidth ?? DEFAULT_BEAM_WIDTH,
    childrenPerState: options.childrenPerState ?? DEFAULT_CHILDREN_PER_STATE,
  };

  const search = (level: RelaxationLevel): SearchResult => searchAround(setup, level, anchors);
  const relaxations: string[] = [];
  let result: SearchResult = search(baseLevel(spec));
  for (const step of relaxationSteps(spec)) {
    if (!result.stuck) break;
    relaxations.push(step.id);
    warnings.push({ code: 'relaxed', message: step.message });
    result = search(step.level);
  }

  const segments = summarize(result.entries, curve, spec.crossfadeSec);
  const stuckSegment = result.stuck ? curve.segmentAt(result.endSec) : Number.POSITIVE_INFINITY;
  if (result.stuck) {
    warnings.push({
      code: 'incomplete',
      segmentIndex: stuckSegment,
      message: `No hay pistas suficientes: el plan cubre ${formatClock(result.endSec)} de ${formatClock(curve.durationSec)}.`,
    });
  }
  const tolerance = spec.maxTrimSec > 0 ? TRIMMED_BOUNDARY_TOLERANCE_SEC : BOUNDARY_TOLERANCE_SEC;
  segments.forEach((s, i) => {
    const diff = s.actualEndSec - s.requestedEndSec;
    if (i < stuckSegment && Math.abs(diff) > tolerance) {
      const label = segments.length > 1 ? `El tramo ${i + 1}` : 'La sesión';
      warnings.push({
        code: 'boundary-off',
        segmentIndex: i,
        message: `${label} termina en ${formatClock(s.actualEndSec)} en vez de ${formatClock(s.requestedEndSec)} (${diff > 0 ? '+' : '−'}${Math.round(Math.abs(diff))} s).`,
      });
    }
  });

  return {
    durationSec: curve.durationSec,
    infinite: curve.infinite,
    crossfadeSec: spec.crossfadeSec,
    entries: result.entries,
    segments,
    warnings,
    relaxations,
    seed: spec.seed,
  };
}

/** What the user did to the upcoming tracks: vetoes, and which tracks must stay. */
export interface LiveChanges extends Omit<PlannerOptions, 'prefix' | 'anchors'> {
  /** Extra future entries to keep in place besides the pinned ones (e.g. all but a swapped one). */
  keepIds?: readonly string[];
}

/**
 * Plans again after entry `keepThroughIndex` (inclusive; -1 keeps nothing): what has played or is
 * playing stays, pinned future entries (and `keepIds`) stay as anchors, everything else is planned
 * anew with the given spec, which may have changed.
 */
export function replanAfter(
  spec: SessionSpec,
  pool: readonly CandidateTrack[],
  previous: MixPlan,
  keepThroughIndex: number,
  changes: LiveChanges = {},
): MixPlan {
  const { keepIds, ...options } = changes;
  const keep = new Set(keepIds ?? []);
  const vetoed = new Set(options.excludeIds ?? []);
  const prefix = previous.entries.slice(0, keepThroughIndex + 1);
  const anchors = previous.entries
    .slice(keepThroughIndex + 1)
    .filter((e) => (e.pinned || keep.has(e.track.id)) && !vetoed.has(e.track.id));
  return planMix(spec, pool, { ...options, prefix, anchors });
}

/**
 * Plans again from `fromSec`, keeping every entry that has already started (played or playing)
 * and the pinned ones.
 */
export function replanMix(
  spec: SessionSpec,
  pool: readonly CandidateTrack[],
  previous: MixPlan,
  fromSec: number,
  changes: LiveChanges = {},
): MixPlan {
  const started = previous.entries.filter((e) => e.startSec < fromSec).length;
  return replanAfter(spec, pool, previous, started - 1, changes);
}

/**
 * Replaces one upcoming entry with a similar track: every other upcoming entry stays where it is and
 * the planner fills the gap, so the replacement fits the same time and tempo.
 */
export function swapEntry(
  spec: SessionSpec,
  pool: readonly CandidateTrack[],
  previous: MixPlan,
  index: number,
  keepThroughIndex: number,
  changes: LiveChanges = {},
): MixPlan {
  const target = previous.entries[index];
  if (!target || index <= keepThroughIndex) return previous;
  const others = previous.entries
    .slice(keepThroughIndex + 1)
    .filter((_, i) => i + keepThroughIndex + 1 !== index);
  return replanAfter(spec, pool, previous, keepThroughIndex, {
    ...changes,
    excludeIds: [...(changes.excludeIds ?? []), target.track.id],
    keepIds: [...(changes.keepIds ?? []), ...others.map((e) => e.track.id)],
  });
}

/** Continuous sessions: plans `moreSec` further, keeping everything already planned. */
export function extendPlan(
  spec: SessionSpec,
  pool: readonly CandidateTrack[],
  previous: MixPlan,
  moreSec: number,
  changes: Omit<LiveChanges, 'keepIds' | 'horizonSec'> = {},
): MixPlan {
  return planMix(spec, pool, {
    ...changes,
    prefix: previous.entries,
    horizonSec: previous.durationSec + moreSec,
  });
}
