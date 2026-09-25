const GRID_SEC = 5;

/**
 * Lookahead for the beam search: smallest boundary error reachable when `gap` seconds remain
 * until the next boundary, given the track durations available in the segment. Tracks may be
 * reused (an optimistic bound), a track crossing the boundary belongs to this segment only if
 * its midpoint falls before it, and trimming can shave up to `maxTrimSec` off its end.
 */
export function boundaryErrorEstimator(
  durationsSec: readonly number[],
  maxGapSec: number,
  maxTrimSec: number,
): (gapSec: number) => number {
  const units = [...new Set(durationsSec.map((d) => Math.max(1, Math.round(d / GRID_SEC))))].sort(
    (a, b) => a - b,
  );
  const n = Math.max(1, Math.ceil(maxGapSec / GRID_SEC));
  const trim = maxTrimSec / GRID_SEC;
  const best = new Float64Array(n + 1);
  for (let r = 1; r <= n; r++) {
    let value = r; // end the segment here: the next track starts the following one
    for (const d of units) {
      if (d <= r) value = Math.min(value, best[r - d] ?? r);
      else if (d < 2 * r) value = Math.min(value, Math.max(0, d - r - trim));
      else break;
    }
    best[r] = value;
  }
  return (gapSec) => {
    const r = Math.min(n, Math.max(0, Math.round(gapSec / GRID_SEC)));
    return (best[r] ?? 0) * GRID_SEC;
  };
}
