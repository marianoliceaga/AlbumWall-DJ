import type { BpmSpec, SegmentSpec } from '../types';
import { formatNumber } from './tokens';

/** Shortest --plan duration token for a number of seconds: 1h, 90m, 45s or 7:30. */
export function formatDurationToken(sec: number): string {
  if (!Number.isInteger(sec)) return `${formatNumber(sec)}s`;
  if (sec > 0 && sec % 3600 === 0) return `${sec / 3600}h`;
  if (sec % 60 === 0) return `${sec / 60}m`;
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

export function formatBpmSpec(bpm: BpmSpec): string {
  switch (bpm.kind) {
    case 'fixed':
      return formatNumber(bpm.bpm);
    case 'ramp':
      return `${formatNumber(bpm.from)}>${formatNumber(bpm.to)}`;
    case 'range':
      return `${formatNumber(bpm.min)}-${formatNumber(bpm.max)}`;
  }
}

export function formatSegment(segment: SegmentSpec): string {
  const styles = segment.styles?.length ? `[${segment.styles.join(', ')}]` : '';
  return `${formatDurationToken(segment.durationSec)}@${formatBpmSpec(segment.bpm)}${styles}`;
}

/** Inverse of parsePlan: parsePlan(formatPlan(s)) yields s again. */
export function formatPlan(segments: readonly SegmentSpec[]): string {
  return segments.map(formatSegment).join(', ');
}
