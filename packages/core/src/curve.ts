import type { SegmentSpec, SessionSpec, TargetCurve, TargetPoint } from './types';

/** Planning horizon for continuous sessions and default length when none is given. */
export const DEFAULT_SESSION_SEC = 3600;
/** With only a BPM range, "asc" and "desc" reach the far end at this fraction of the session. */
export const SHAPE_RAMP_FRACTION = 0.7;
export const WAVE_PERIOD_SEC = 1200;

function point(bpm: number): TargetPoint {
  return { ideal: bpm, min: bpm, max: bpm };
}

function segmentPoint(segment: SegmentSpec, fraction: number): TargetPoint {
  const { bpm } = segment;
  switch (bpm.kind) {
    case 'fixed':
      return point(bpm.bpm);
    case 'ramp':
      return point(bpm.from + (bpm.to - bpm.from) * fraction);
    case 'range':
      return { ideal: (bpm.min + bpm.max) / 2, min: bpm.min, max: bpm.max };
  }
}

function quantile(sorted: readonly number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo] ?? 0;
  const b = sorted[hi] ?? a;
  return a + (b - a) * (pos - lo);
}

export interface CurveOptions {
  /** Raw BPMs of the candidates matching the styles; shapes the curve in styles-only mode. */
  poolBpms?: readonly number[];
  horizonSec?: number;
}

/** Target BPM band for every instant of the session (see docs/architecture.md, «Curva objetivo»). */
export function buildTargetCurve(spec: SessionSpec, options: CurveOptions = {}): TargetCurve {
  const infinite = spec.durationSec === 'infinite';
  const segments = spec.segments ?? [];

  if (segments.length > 0) {
    const boundariesSec: number[] = [];
    let acc = 0;
    for (const s of segments) boundariesSec.push((acc += s.durationSec));
    const segmentAt = (t: number): number => {
      const i = boundariesSec.findIndex((b) => t < b);
      return i === -1 ? boundariesSec.length - 1 : i;
    };
    return {
      durationSec: acc,
      infinite: false,
      boundariesSec,
      segmentAt,
      at(t) {
        const i = segmentAt(t);
        const segment = segments[i] as SegmentSpec;
        const start = i === 0 ? 0 : (boundariesSec[i - 1] as number);
        const fraction = Math.min(1, Math.max(0, (t - start) / segment.durationSec));
        return segmentPoint(segment, fraction);
      },
    };
  }

  const durationSec =
    typeof spec.durationSec === 'number'
      ? spec.durationSec
      : (options.horizonSec ?? DEFAULT_SESSION_SEC);
  const base = { durationSec, infinite, boundariesSec: [durationSec], segmentAt: () => 0 };

  if (spec.bpmRange) {
    const { min, max } = spec.bpmRange;
    const mid = (min + max) / 2;
    const progress = (t: number) =>
      Math.min(1, Math.max(0, t / (durationSec * SHAPE_RAMP_FRACTION)));
    const at: (t: number) => TargetPoint = {
      asc: (t: number) => point(min + (max - min) * progress(t)),
      desc: (t: number) => point(max - (max - min) * progress(t)),
      flat: () => ({ ideal: mid, min, max }),
      wave: (t: number) =>
        point(mid + ((max - min) / 2) * Math.sin((2 * Math.PI * t) / WAVE_PERIOD_SEC)),
    }[spec.shape];
    return { ...base, at };
  }

  // Styles only: a flat band around the pool's typical tempo.
  const sorted = [...(options.poolBpms ?? [])].sort((a, b) => a - b);
  const band: TargetPoint =
    sorted.length > 0
      ? { ideal: quantile(sorted, 0.5), min: quantile(sorted, 0.25), max: quantile(sorted, 0.75) }
      : { ideal: 120, min: 100, max: 140 };
  return { ...base, at: () => band };
}
