import type { TargetPoint, TempoFactor } from './types';

export const TEMPO_FACTORS: readonly TempoFactor[] = [1, 2, 0.5];

/** Percent distance from the target band; 0 when inside it. */
export function bandDeviationPct(bpm: number, target: TargetPoint): number {
  if (bpm < target.min) return ((target.min - bpm) / target.min) * 100;
  if (bpm > target.max) return ((bpm - target.max) / target.max) * 100;
  return 0;
}

/** Signed percent difference from the target's ideal BPM. */
export function idealDeviationPct(bpm: number, target: TargetPoint): number {
  return ((bpm - target.ideal) / target.ideal) * 100;
}

/**
 * Chooses how to hear a track against the target: as is, double or half time. Ties go to the
 * native tempo.
 */
export function pickEffectiveBpm(
  rawBpm: number,
  target: TargetPoint,
  allowHalfDouble: boolean,
): { effectiveBpm: number; tempoFactor: TempoFactor } {
  const factors = allowHalfDouble ? TEMPO_FACTORS : ([1] as const);
  let best = { effectiveBpm: rawBpm, tempoFactor: 1 as TempoFactor };
  let bestScore = Number.POSITIVE_INFINITY;
  for (const f of factors) {
    const eff = rawBpm * f;
    const score = bandDeviationPct(eff, target) * 1000 + Math.abs(idealDeviationPct(eff, target));
    if (score < bestScore - 1e-9) {
      best = { effectiveBpm: eff, tempoFactor: f };
      bestScore = score;
    }
  }
  return best;
}
