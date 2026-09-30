export type SpecField =
  | 'styles'
  | 'bpm'
  | 'duration'
  | 'plan'
  | 'shape'
  | 'bpmTolerance'
  | 'trim'
  | 'crossfade'
  | 'seed'
  | 'spec';

/** A user-facing problem with the session spec. Messages are in Spanish. */
export interface SpecError {
  field: SpecField;
  message: string;
  /** 0-based offset in the field's text, when it points at a spot. */
  position?: number;
  length?: number;
  /** Corrected text for the offending token. */
  suggestion?: string;
}

export type Result<T, E = SpecError[]> = { ok: true; value: T } | { ok: false; errors: E };

export const FIELD_LABELS: Record<SpecField, string> = {
  styles: '--styles',
  bpm: '--bpm',
  duration: '--duration',
  plan: '--plan',
  shape: '--shape',
  bpmTolerance: '--bpm-tol',
  trim: '--trim',
  crossfade: '--crossfade',
  seed: '--seed',
  spec: '--spec',
};

/**
 * Renders an error for a terminal, with a caret under the offending spot when the source text
 * is known:
 *
 *   --plan: 10m@118, 15m@12O
 *                       ^^^
 *   Posición 13: se esperaba un número de BPM. ¿Quisiste decir «120»?
 */
export function formatSpecError(error: SpecError, sourceText?: string): string {
  const label = FIELD_LABELS[error.field];
  const lines: string[] = [];
  if (sourceText !== undefined && error.position !== undefined) {
    const prefix = `${label}: `;
    lines.push(prefix + sourceText);
    lines.push(
      ' '.repeat(prefix.length + error.position) + '^'.repeat(Math.max(1, error.length ?? 1)),
    );
    lines.push(`Posición ${error.position + 1}: ${error.message}`);
  } else {
    lines.push(`${label}: ${error.message}`);
  }
  if (error.suggestion !== undefined) {
    lines[lines.length - 1] += ` ¿Quisiste decir «${error.suggestion}»?`;
  }
  return lines.join('\n');
}
