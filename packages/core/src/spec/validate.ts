import type { PlanWarning, SegmentSpec, SessionSpec } from '../types';
import type { SpecError } from './errors';
import { formatDurationToken, formatSegment } from './format';
import { formatNumber } from './tokens';

export const MAX_SESSION_SEC = 12 * 3600;
export const MAX_TRIM_SEC = 180;
export const MAX_CROSSFADE_SEC = 30;
/** Below this a segment is shorter than most tracks, so its boundary can only be approximate. */
export const SHORT_SEGMENT_SEC = 120;

export interface Validation {
  errors: SpecError[];
  warnings: PlanWarning[];
}

function segmentBpmValues(segment: SegmentSpec): number[] {
  const { bpm } = segment;
  switch (bpm.kind) {
    case 'fixed':
      return [bpm.bpm];
    case 'ramp':
      return [bpm.from, bpm.to];
    case 'range':
      return [bpm.min, bpm.max];
  }
}

/** Semantic rules on a syntactically valid spec. Errors block planning; warnings do not. */
export function validateSpec(spec: SessionSpec): Validation {
  const errors: SpecError[] = [];
  const warnings: PlanWarning[] = [];
  const segments = spec.segments ?? [];
  const hasSegmentStyles = segments.some((s) => s.styles?.length);

  // A playlist session needs none of them: its curve follows the playlist's tempos.
  if (
    spec.styles.length === 0 &&
    !hasSegmentStyles &&
    !spec.bpmRange &&
    segments.length === 0 &&
    !spec.playlist
  ) {
    errors.push({
      field: 'spec',
      message:
        'indica al menos un estilo (--styles), un rango de BPM (--bpm) o un plan por tramos (--plan).',
    });
  }

  if (segments.length > 0) {
    const total = segments.reduce((sum, s) => sum + s.durationSec, 0);
    if (spec.durationSec !== undefined) {
      errors.push({
        field: 'duration',
        message: `--duration no se combina con --plan: la duración es la suma de los tramos (${formatDurationToken(total)}).`,
      });
    }
    if (total > MAX_SESSION_SEC) {
      errors.push({ field: 'plan', message: 'la sesión no puede durar más de 12 h.' });
    }
    segments.forEach((segment, i) => {
      const label = `tramo ${i + 1} (${formatSegment(segment)})`;
      const range = spec.bpmRange;
      if (range) {
        const outside = segmentBpmValues(segment).filter((b) => b < range.min || b > range.max);
        if (outside.length > 0) {
          errors.push({
            field: 'plan',
            message: `${label}: ${outside.map(formatNumber).join(' y ')} BPM está fuera del rango global ${formatNumber(range.min)}–${formatNumber(range.max)}.`,
          });
        }
      }
      if (segment.durationSec < SHORT_SEGMENT_SEC) {
        warnings.push({
          code: 'short-segment',
          segmentIndex: i,
          message: `El ${label} dura menos de 2 min: con pistas de 3–8 min su frontera será aproximada.`,
        });
      }
    });
  } else if (typeof spec.durationSec === 'number' && spec.durationSec > MAX_SESSION_SEC) {
    errors.push({ field: 'duration', message: 'la sesión no puede durar más de 12 h.' });
  }

  if (spec.crossfadeSec > MAX_CROSSFADE_SEC) {
    errors.push({
      field: 'crossfade',
      message: 'el fundido entre pistas puede durar como mucho 30 s.',
    });
  }
  if (spec.maxTrimSec > MAX_TRIM_SEC) {
    errors.push({ field: 'trim', message: 'el recorte máximo por pista es de 3 min.' });
  }
  return { errors, warnings };
}
