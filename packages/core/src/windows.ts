import { buildTargetCurve } from './curve';
import type { SessionSpec } from './types';

export interface BpmWindow {
  min: number;
  max: number;
}

/** Widest tolerance the relaxation ladder may reach; candidate searches cover it up front. */
export const MAX_RELAXED_TOLERANCE_PCT = 8;
const SAMPLES_PER_SEGMENT = 12;

/**
 * BPM ranges worth fetching candidates for, one per segment, widened by the largest relaxed
 * tolerance, clipped to the global range and merged when they overlap. Styles-only sessions have
 * no tempo target and return undefined (fetch any tempo).
 */
export function bpmWindowsFor(spec: SessionSpec): BpmWindow[] | undefined {
  if (!spec.bpmRange && !spec.segments?.length) return undefined;
  const curve = buildTargetCurve(spec);
  const tol = Math.max(spec.bpmTolerancePct, MAX_RELAXED_TOLERANCE_PCT) / 100;
  const windows: BpmWindow[] = curve.boundariesSec.map((end, i) => {
    const start = i === 0 ? 0 : (curve.boundariesSec[i - 1] as number);
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (let k = 0; k <= SAMPLES_PER_SEGMENT; k++) {
      const p = curve.at(Math.min(start + ((end - start) * k) / SAMPLES_PER_SEGMENT, end - 1e-6));
      min = Math.min(min, p.min);
      max = Math.max(max, p.max);
    }
    let lo = min * (1 - tol);
    let hi = max * (1 + tol);
    if (spec.bpmRange) {
      lo = Math.max(lo, spec.bpmRange.min);
      hi = Math.min(hi, spec.bpmRange.max);
    }
    // toFixed first so that float noise (183.60000000000002) does not push the ceiling up.
    return {
      min: Math.floor(Number((lo * 10).toFixed(6))) / 10,
      max: Math.ceil(Number((hi * 10).toFixed(6))) / 10,
    };
  });
  windows.sort((a, b) => a.min - b.min);
  const merged: BpmWindow[] = [];
  for (const w of windows) {
    const last = merged[merged.length - 1];
    if (last && w.min <= last.max) last.max = Math.max(last.max, w.max);
    else merged.push({ ...w });
  }
  return merged;
}

/** Every style the session mentions, globally or per segment, in order and without repeats. */
export function stylesOf(spec: SessionSpec): string[] {
  const out: string[] = [];
  for (const s of [...spec.styles, ...(spec.segments ?? []).flatMap((seg) => seg.styles ?? [])]) {
    if (!out.includes(s)) out.push(s);
  }
  return out;
}
