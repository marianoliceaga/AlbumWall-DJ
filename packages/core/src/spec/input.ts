import { parseStyleList } from '../styles';
import type { BpmSpec, CurveShape, SegmentSpec, SessionSpec } from '../types';
import type { Result, SpecError, SpecField } from './errors';
import { parseBpmSpecText, parsePlan } from './plan';
import { MAX_BPM, MIN_BPM, scanDuration, skipSpaces } from './tokens';

export interface SegmentInput {
  duration: string;
  bpm: number | string | { min: number; max: number } | { from: number; to: number };
  styles?: string | string[];
}

/** Raw session options as typed on the command line or read from a spec file. */
export interface SessionInput {
  styles?: string | string[];
  bpm?: string | { min: number; max: number };
  /** Duration text, or "inf" for a continuous session. */
  duration?: string;
  plan?: string | SegmentInput[];
  shape?: string;
  bpmTolerance?: string | number;
  halftime?: boolean;
  trim?: string;
  /** Overlap between tracks, e.g. "8s". */
  crossfade?: string;
  seed?: string | number;
}

export const SPEC_DEFAULTS = {
  shape: 'asc' as CurveShape,
  bpmTolerancePct: 3,
  allowHalfDouble: true,
  maxTrimSec: 0,
  crossfadeSec: 0,
};

const SHAPES: readonly CurveShape[] = ['asc', 'flat', 'desc', 'wave'];
const INFINITE_WORDS = new Set(['inf', 'infinito', 'infinita', 'infinite', '∞']);

function err(field: SpecField, message: string, extra: Partial<SpecError> = {}): SpecError {
  return { field, message, ...extra };
}

/** Parses a whole string as a duration in seconds. A bare "0" is accepted. */
export function parseDurationText(text: string, field: SpecField): Result<number> {
  const trimmed = text.trim();
  if (trimmed === '0') return { ok: true, value: 0 };
  const start = skipSpaces(text, 0);
  const scanned = scanDuration(text, start);
  if (scanned && skipSpaces(text, scanned.end) === text.length) {
    return { ok: true, value: scanned.value };
  }
  const bare = /^\d+(?:\.\d+)?$/.test(trimmed);
  return {
    ok: false,
    errors: [
      err(field, 'duración no válida; usa h, m, min, s o mm:ss (p. ej. 60m, 90s, 7:30).', {
        ...(bare ? { suggestion: `${trimmed}m` } : {}),
      }),
    ],
  };
}

export function parseBpmRangeText(text: string): Result<{ min: number; max: number }> {
  const m = /^\s*(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)\s*$/.exec(text);
  if (!m) {
    const single = /^\s*(\d+(?:\.\d+)?)\s*$/.exec(text);
    return {
      ok: false,
      errors: [
        err('bpm', 'indica un rango como mínimo-máximo, p. ej. 120-128.', {
          ...(single ? { suggestion: `${Number(single[1]) - 4}-${Number(single[1]) + 4}` } : {}),
        }),
      ],
    };
  }
  return checkRange(Number(m[1]), Number(m[2]));
}

function checkRange(min: number, max: number): Result<{ min: number; max: number }> {
  if (min < MIN_BPM || max > MAX_BPM) {
    return {
      ok: false,
      errors: [err('bpm', `el rango debe estar entre ${MIN_BPM} y ${MAX_BPM} BPM.`)],
    };
  }
  if (min >= max) {
    return {
      ok: false,
      errors: [err('bpm', 'el rango va de menor a mayor.', { suggestion: `${max}-${min}` })],
    };
  }
  return { ok: true, value: { min, max } };
}

function parseTolerance(value: string | number): Result<number> {
  const m =
    typeof value === 'number'
      ? [String(value), String(value)]
      : /^\s*(\d+(?:\.\d+)?)\s*%?\s*$/.exec(value);
  const pct = m ? Number(m[1]) : Number.NaN;
  if (!(pct > 0 && pct <= 20)) {
    return {
      ok: false,
      errors: [
        err('bpmTolerance', 'la tolerancia debe ser un porcentaje entre 0 y 20, p. ej. 3%.'),
      ],
    };
  }
  return { ok: true, value: pct };
}

function parseSeed(value: string | number): Result<number> {
  const n = typeof value === 'number' ? value : Number(value.trim());
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) {
    return {
      ok: false,
      errors: [err('seed', 'la semilla debe ser un entero entre 0 y 4294967295.')],
    };
  }
  return { ok: true, value: n };
}

function segmentBpm(bpm: SegmentInput['bpm'], index: number): Result<BpmSpec> {
  const label = `tramo ${index + 1}: `;
  let result: Result<BpmSpec>;
  if (typeof bpm === 'number') result = parseBpmSpecText(String(bpm));
  else if (typeof bpm === 'string') result = parseBpmSpecText(bpm);
  else if ('min' in bpm) result = parseBpmSpecText(`${bpm.min}-${bpm.max}`);
  else result = parseBpmSpecText(`${bpm.from}>${bpm.to}`);
  if (result.ok) return result;
  return {
    ok: false,
    errors: result.errors.map((e) => ({
      field: 'plan',
      message: label + e.message,
      ...(e.suggestion ? { suggestion: e.suggestion } : {}),
    })),
  };
}

function parseSegmentInputs(inputs: SegmentInput[]): Result<SegmentSpec[]> {
  const errors: SpecError[] = [];
  const segments: SegmentSpec[] = [];
  if (inputs.length === 0) return { ok: false, errors: [err('plan', 'el plan está vacío.')] };
  inputs.forEach((input, i) => {
    const duration = parseDurationText(input.duration, 'plan');
    const bpm = segmentBpm(input.bpm, i);
    if (!duration.ok)
      errors.push(
        ...duration.errors.map((e) => ({ ...e, message: `tramo ${i + 1}: ${e.message}` })),
      );
    else if (duration.value <= 0)
      errors.push(err('plan', `tramo ${i + 1}: la duración debe ser mayor que 0.`));
    if (!bpm.ok) errors.push(...bpm.errors);
    if (duration.ok && bpm.ok) {
      const segment: SegmentSpec = { durationSec: duration.value, bpm: bpm.value };
      if (input.styles !== undefined) {
        const styles = parseStyleList(
          Array.isArray(input.styles) ? input.styles.join(',') : input.styles,
        );
        if (styles.length > 0) segment.styles = styles;
      }
      segments.push(segment);
    }
  });
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: segments };
}

/**
 * Turns raw options into a SessionSpec. Collects every syntax problem; semantic rules (for
 * example a segment outside the --bpm range) are checked by validateSpec.
 */
export function parseSessionInput(
  input: SessionInput,
  defaults: { seed: number },
): Result<SessionSpec> {
  const errors: SpecError[] = [];
  const spec: SessionSpec = {
    styles: [],
    shape: SPEC_DEFAULTS.shape,
    bpmTolerancePct: SPEC_DEFAULTS.bpmTolerancePct,
    allowHalfDouble: input.halftime ?? SPEC_DEFAULTS.allowHalfDouble,
    maxTrimSec: SPEC_DEFAULTS.maxTrimSec,
    crossfadeSec: SPEC_DEFAULTS.crossfadeSec,
    seed: defaults.seed,
  };
  const take = <T>(result: Result<T>, apply: (value: T) => void) => {
    if (result.ok) apply(result.value);
    else errors.push(...result.errors);
  };

  if (input.styles !== undefined) {
    spec.styles = parseStyleList(
      Array.isArray(input.styles) ? input.styles.join(',') : input.styles,
    );
  }
  if (input.bpm !== undefined) {
    take(
      typeof input.bpm === 'string'
        ? parseBpmRangeText(input.bpm)
        : checkRange(input.bpm.min, input.bpm.max),
      (v) => {
        spec.bpmRange = v;
      },
    );
  }
  if (input.duration !== undefined) {
    if (INFINITE_WORDS.has(input.duration.trim().toLowerCase())) spec.durationSec = 'infinite';
    else
      take(parseDurationText(input.duration, 'duration'), (v) => {
        if (v <= 0) errors.push(err('duration', 'la duración debe ser mayor que 0.'));
        else spec.durationSec = v;
      });
  }
  if (input.plan !== undefined) {
    take(
      typeof input.plan === 'string' ? parsePlan(input.plan) : parseSegmentInputs(input.plan),
      (v) => {
        spec.segments = v;
      },
    );
  }
  if (input.shape !== undefined) {
    const shape = input.shape.trim().toLowerCase();
    if ((SHAPES as readonly string[]).includes(shape)) spec.shape = shape as CurveShape;
    else errors.push(err('shape', `forma desconocida «${input.shape}»; usa ${SHAPES.join(', ')}.`));
  }
  if (input.bpmTolerance !== undefined) {
    take(parseTolerance(input.bpmTolerance), (v) => {
      spec.bpmTolerancePct = v;
    });
  }
  if (input.trim !== undefined) {
    take(parseDurationText(input.trim, 'trim'), (v) => {
      spec.maxTrimSec = v;
    });
  }
  if (input.crossfade !== undefined) {
    take(parseDurationText(input.crossfade, 'crossfade'), (v) => {
      spec.crossfadeSec = v;
    });
  }
  if (input.seed !== undefined) {
    take(parseSeed(input.seed), (v) => {
      spec.seed = v;
    });
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: spec };
}
