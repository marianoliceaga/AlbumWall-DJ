import { PROVIDER_POLICIES } from './providers';
import type { MixPlan, PlanEntry } from './types';

/** Time a track occupies in the session: its played length minus the overlap with the next one. */
export function entrySlotEnd(entry: PlanEntry, crossfadeSec: number): number {
  return entry.startSec + entry.cueOutSec - entry.cueInSec - crossfadeSec;
}

export interface TimelineItem {
  index: number;
  entry: PlanEntry;
  /** Session time at which the track starts sounding (at its cue-in point). */
  startSec: number;
  /** Session time at which it stops (at its cue-out point). */
  endSec: number;
  fadeInSec: number;
  fadeOutSec: number;
}

/**
 * When each planned track sounds and how it fades. Consecutive tracks overlap by the plan's
 * crossfade only if both providers allow it (PROVIDER_POLICIES); otherwise the next one starts when
 * the previous ends, with no overlap at all.
 */
export function playbackTimeline(plan: MixPlan): TimelineItem[] {
  const items: TimelineItem[] = [];
  const first = plan.entries[0];
  let start = first ? first.startSec : 0;
  let fadeIn = 0;
  plan.entries.forEach((entry, index) => {
    const length = entry.cueOutSec - entry.cueInSec;
    const next = plan.entries[index + 1];
    let fadeOut: number;
    if (!next) {
      fadeOut = Math.min(plan.crossfadeSec, length / 2);
    } else {
      const allowed =
        PROVIDER_POLICIES[entry.track.provider].allowsOverlap &&
        PROVIDER_POLICIES[next.track.provider].allowsOverlap;
      const nextLength = next.cueOutSec - next.cueInSec;
      fadeOut = allowed ? Math.min(plan.crossfadeSec, length / 2, nextLength / 2) : 0;
    }
    items.push({
      index,
      entry,
      startSec: start,
      endSec: start + length,
      fadeInSec: fadeIn,
      fadeOutSec: fadeOut,
    });
    start = start + length - (next ? fadeOut : 0);
    fadeIn = fadeOut;
  });
  return items;
}

/** Equal-power crossfade gains for a transition `progress` in [0, 1]. */
export function crossfadeGains(progress: number): { out: number; in: number } {
  const p = Math.min(1, Math.max(0, progress));
  return { out: Math.cos((p * Math.PI) / 2), in: Math.sin((p * Math.PI) / 2) };
}

/** Extended M3U playlist of the plan; `urlFor` decides where each track is fetched from. */
export function toM3U(plan: MixPlan, urlFor: (entry: PlanEntry) => string): string {
  const lines = ['#EXTM3U'];
  for (const entry of plan.entries) {
    const artist = entry.track.artists.join(', ');
    lines.push(
      `#EXTINF:${Math.round(entry.track.durationSec)},${artist ? `${artist} - ` : ''}${entry.track.title}`,
    );
    lines.push(urlFor(entry));
  }
  return `${lines.join('\n')}\n`;
}
