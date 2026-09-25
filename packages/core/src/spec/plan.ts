import { parseStyleList } from '../styles';
import type { BpmSpec, SegmentSpec } from '../types';
import type { Result, SpecError } from './errors';
import {
  digitLikeRun,
  fixDigitTypos,
  formatNumber,
  MAX_BPM,
  MIN_BPM,
  scanDuration,
  scanNumber,
  skipSpaces,
  type Scanned,
} from './tokens';

// Grammar (see PROMPT.md):
//   plan     := segment ("," segment)*
//   segment  := duration "@" bpmSpec [ "[" styles "]" ]
//   duration := <n>h | <n>m | <n>min | <n>s | mm:ss
//   bpmSpec  := <bpm> | <bpm> ">" <bpm> | <bpm> "-" <bpm>
// "->" and "→" are accepted as ramp arrows, "–" as a range dash.

class PlanSyntaxError extends Error {
  constructor(readonly detail: SpecError) {
    super(detail.message);
  }
}

function fail(position: number, message: string, extra: Partial<SpecError> = {}): never {
  throw new PlanSyntaxError({ field: 'plan', position, message, ...extra });
}

function expectBpm(text: string, pos: number): Scanned<number> {
  const num = scanNumber(text, pos);
  const run = digitLikeRun(text, pos);
  const fixed = fixDigitTypos(run);
  const hasTypo = run !== fixed && /^\d+(?:\.\d+)?$/.test(fixed);
  if (!num || hasTypo) {
    fail(pos, 'se esperaba un número de BPM.', {
      length: Math.max(1, run.length),
      ...(hasTypo ? { suggestion: fixed } : {}),
    });
  }
  if (num.value < MIN_BPM || num.value > MAX_BPM) {
    fail(
      pos,
      `${formatNumber(num.value)} BPM está fuera del rango admitido (${MIN_BPM}–${MAX_BPM}).`,
      {
        length: num.end - pos,
      },
    );
  }
  return num;
}

function scanBpmSpec(text: string, start: number): Scanned<BpmSpec> {
  const first = expectBpm(text, start);
  let pos = skipSpaces(text, first.end);
  const arrow = /^(->|→|>)/.exec(text.slice(pos));
  if (arrow) {
    const second = expectBpm(text, skipSpaces(text, pos + arrow[0].length));
    const spec: BpmSpec =
      first.value === second.value
        ? { kind: 'fixed', bpm: first.value }
        : { kind: 'ramp', from: first.value, to: second.value };
    return { value: spec, end: second.end };
  }
  const dash = /^[-–]/.exec(text.slice(pos));
  if (dash) {
    const second = expectBpm(text, skipSpaces(text, pos + dash[0].length));
    if (second.value <= first.value) {
      fail(start, 'un rango de BPM va de menor a mayor.', {
        length: second.end - start,
        suggestion: `${formatNumber(second.value)}-${formatNumber(first.value)}`,
      });
    }
    return { value: { kind: 'range', min: first.value, max: second.value }, end: second.end };
  }
  pos = first.end;
  return { value: { kind: 'fixed', bpm: first.value }, end: pos };
}

function scanSegment(text: string, start: number): Scanned<SegmentSpec> {
  const duration = scanDuration(text, start);
  if (!duration) {
    const bare = scanNumber(text, start);
    if (bare && text.charAt(skipSpaces(text, bare.end)) === '@') {
      fail(start, 'falta la unidad de la duración (h, m, min, s o mm:ss).', {
        length: bare.end - start,
        suggestion: `${formatNumber(bare.value)}m`,
      });
    }
    const run = digitLikeRun(text, start);
    const fixed = fixDigitTypos(run);
    const typo =
      run !== fixed ? scanDuration(fixed + text.slice(start + run.length), 0) : undefined;
    fail(start, 'se esperaba una duración, p. ej. 10m, 90s, 1h o 7:30.', {
      length: Math.max(1, typo ? typo.end : run.length),
      ...(typo ? { suggestion: fixed + text.slice(start + run.length, start + typo.end) } : {}),
    });
  }
  if (duration.value <= 0) {
    fail(start, 'la duración debe ser mayor que 0.', { length: duration.end - start });
  }
  let pos = skipSpaces(text, duration.end);
  if (text.charAt(pos) !== '@') {
    const bpm = scanNumber(text, pos);
    const durationText = text.slice(start, duration.end).trim();
    fail(pos, 'falta «@» entre la duración y el BPM.', {
      ...(bpm ? { suggestion: `${durationText}@${formatNumber(bpm.value)}` } : {}),
    });
  }
  const bpm = scanBpmSpec(text, skipSpaces(text, pos + 1));
  pos = skipSpaces(text, bpm.end);
  const segment: SegmentSpec = { durationSec: duration.value, bpm: bpm.value };
  if (text.charAt(pos) === '[') {
    const close = text.indexOf(']', pos);
    if (close === -1) fail(pos, 'falta «]» para cerrar la lista de estilos.');
    const styles = parseStyleList(text.slice(pos + 1, close));
    if (styles.length === 0)
      fail(pos, 'la lista de estilos está vacía.', { length: close - pos + 1 });
    segment.styles = styles;
    pos = close + 1;
  }
  return { value: segment, end: pos };
}

/** Index of the next "," outside a [styles] list, or the text length. */
function nextSegmentStart(text: string, from: number): number {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const c = text.charAt(i);
    if (c === '[') depth++;
    else if (c === ']') depth = Math.max(0, depth - 1);
    else if (c === ',' && depth === 0) return i;
  }
  return text.length;
}

/** Parses the --plan text. Reports the first problem of each segment and keeps going. */
export function parsePlan(text: string): Result<SegmentSpec[]> {
  const segments: SegmentSpec[] = [];
  const errors: SpecError[] = [];
  let pos = skipSpaces(text, 0);
  if (pos >= text.length) {
    return { ok: false, errors: [{ field: 'plan', message: 'el plan está vacío.' }] };
  }
  while (pos < text.length) {
    const segmentStart = pos;
    try {
      const seg = scanSegment(text, pos);
      pos = skipSpaces(text, seg.end);
      if (pos < text.length && text.charAt(pos) !== ',') {
        fail(pos, `carácter inesperado «${text.charAt(pos)}»; los tramos se separan con comas.`);
      }
      segments.push(seg.value);
    } catch (error) {
      if (!(error instanceof PlanSyntaxError)) throw error;
      errors.push(error.detail);
      pos = nextSegmentStart(text, segmentStart);
    }
    if (text.charAt(pos) === ',') pos = skipSpaces(text, pos + 1);
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: segments };
}

/** Parses a whole string as a BPM spec ("124", "124>128", "120-124"). */
export function parseBpmSpecText(text: string): Result<BpmSpec> {
  try {
    const start = skipSpaces(text, 0);
    const spec = scanBpmSpec(text, start);
    const end = skipSpaces(text, spec.end);
    if (end < text.length) fail(end, `carácter inesperado «${text.charAt(end)}».`);
    return { ok: true, value: spec.value };
  } catch (error) {
    if (!(error instanceof PlanSyntaxError)) throw error;
    return { ok: false, errors: [error.detail] };
  }
}
