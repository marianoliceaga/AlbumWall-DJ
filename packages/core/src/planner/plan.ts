import { buildTargetCurve } from '../curve';
import { entrySlotEnd } from '../playback';
import { validateSpec } from '../spec/validate';
import { normalizeStyle } from '../styles';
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
import { baseLevel, relaxationSteps } from './relax';
import { LevelSearch, type SearchResult } from './search';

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
  return styles.length === 0 || track.styles.some((s) => styles.includes(normalizeStyle(s)));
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
  const poolBpms = pool
    .filter((t) => t.bpm !== undefined && stylesMatch(t, styles))
    .map((t) => t.bpm?.bpm as number);
  return buildTargetCurve(spec, {
    poolBpms,
    ...(options.horizonSec !== undefined ? { horizonSec: options.horizonSec } : {}),
  });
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
  const excluded = new Set(options.excludeIds ?? []);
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

  const relaxations: string[] = [];
  let result: SearchResult = new LevelSearch(setup, baseLevel(spec)).run();
  for (const step of relaxationSteps(spec)) {
    if (!result.stuck) break;
    relaxations.push(step.id);
    warnings.push({ code: 'relaxed', message: step.message });
    result = new LevelSearch(setup, step.level).run();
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

/**
 * Plans again from `fromSec`, keeping every entry that has already started (played or playing).
 */
export function replanMix(
  spec: SessionSpec,
  pool: readonly CandidateTrack[],
  previous: MixPlan,
  fromSec: number,
  options: Omit<PlannerOptions, 'prefix'> = {},
): MixPlan {
  const prefix = previous.entries.filter((e) => e.startSec < fromSec);
  return planMix(spec, pool, { ...options, prefix });
}
