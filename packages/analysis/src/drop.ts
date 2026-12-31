import { analyzeAudio } from './analyze';
import { lowPass, percentile } from './bass';

const BASS_HZ = 150;
const HOP_SEC = 0.01;
const BLOCK_SEC = 0.5;
/** Music compared on each side of a drop. */
const SIDE_SEC = 6;
/** Low end missing before the drop, and back in full after it, against the track's typical one. */
const QUIET_DB = -8;
const FULL_DB = -4;
const MAX_SEARCH_SEC = 240;
/** The beat has to be clear over this long from the drop. */
const BEAT_SEC = 20;
const MIN_CONFIDENCE = 0.5;
const MAX_CANDIDATES = 6;

const toPower = (db: number) => 10 ** (db / 10);

/**
 * The first drop of a track between two points: the first kick at full weight after its first
 * build-up or breakdown, where a DJ drops a track in. It is looked for in the low end (kick and
 * bass), in the first half of the stretch. Undefined when there is no such moment: a track that
 * starts at full weight and never breaks down, or one without kicks. Ported from FluidoDJ.
 */
export function firstDrop(
  mono: Float32Array,
  rate: number,
  fromSec: number,
  toSec: number,
): number | undefined {
  const hop = Math.max(1, Math.round(HOP_SEC * rate));
  const hopSec = hop / rate;
  const toHop = (sec: number) => Math.round(sec / hopSec);
  const low = lowPass(mono, rate, BASS_HZ);
  const hops = Math.floor(low.length / hop);
  const powers = new Float64Array(hops);
  const prefix = new Float64Array(hops + 1);
  for (let h = 0; h < hops; h++) {
    let sum = 0;
    for (let i = h * hop; i < (h + 1) * hop; i++) sum += (low[i] as number) ** 2;
    powers[h] = sum / hop;
    prefix[h + 1] = (prefix[h] as number) + sum / hop;
  }
  const first = Math.max(0, toHop(fromSec));
  const last = Math.min(hops, toHop(toSec));
  const block = toHop(BLOCK_SEC);
  const side = toHop(SIDE_SEC);
  if (last - first < 4 * side) return undefined;
  const mean = (from: number, to: number) =>
    ((prefix[to] as number) - (prefix[from] as number)) / Math.max(1, to - from);

  const blocks: number[] = [];
  for (let h = first; h + block <= last; h += block) blocks.push(mean(h, h + block));
  const reference = percentile(blocks, 0.7);
  if (reference <= 1e-12) return undefined;
  // Medians of half-second blocks, so that a kick roll in a build-up or a short gap after the
  // drop do not decide it.
  const median = (from: number) =>
    percentile(
      Array.from({ length: Math.floor(side / block) }, (_, i) =>
        mean(from + i * block, from + (i + 1) * block),
      ),
      0.5,
    );

  const searchEnd = Math.min(first + toHop(MAX_SEARCH_SEC), first + (last - first) / 2);
  let candidates = 0;
  for (
    let h = first + side;
    h <= searchEnd && h + side <= last && candidates < MAX_CANDIDATES;
    h++
  ) {
    if (median(h - side) > reference * toPower(QUIET_DB)) continue;
    if (median(h) < reference * toPower(FULL_DB)) continue;
    candidates++;
    // The jump itself: where the two seconds after exceed the two before by the most.
    const short = toHop(2);
    let jump = h;
    let best = -1;
    for (
      let k = Math.max(first + short, h - toHop(1));
      k <= Math.min(last - short, h + side);
      k++
    ) {
      const rise = mean(k, k + short) - mean(k - short, k);
      if (rise > best) {
        best = rise;
        jump = k;
      }
    }
    // Its first kick: the first moment at a quarter of the loudest one of the next second.
    const peak = Math.max(...powers.subarray(jump, Math.min(last, jump + toHop(1))));
    let kick = jump;
    for (let k = Math.max(first, jump - toHop(0.3)); k < jump + toHop(0.3); k++) {
      if ((powers[k] ?? 0) >= peak / 4) {
        kick = k;
        break;
      }
    }
    // From there on the beat has to be clear, or it was a bass swell, not a drop.
    const at = Math.max(fromSec, (kick - 1) * hopSec);
    const beat = analyzeAudio([mono], rate, { startSec: at, windowSec: BEAT_SEC });
    if (beat.bpmConfidence >= MIN_CONFIDENCE) return at;
    h = Math.max(h, jump) + side;
  }
  return undefined;
}
