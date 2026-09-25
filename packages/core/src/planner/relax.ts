import type { SessionSpec } from '../types';

export interface RelaxationLevel {
  tolerancePct: number;
  allowHalfDouble: boolean;
  neighborStyles: boolean;
  /** A track's artist must not appear in this many previous tracks. */
  artistGap: number;
}

export interface RelaxationStep {
  id: string;
  /** User-facing, in Spanish. */
  message: string;
  level: RelaxationLevel;
}

export const DEFAULT_ARTIST_GAP = 4;
export const RELAXED_ARTIST_GAP = 2;
const RELAXED_TOLERANCES = [5, 8];

export function baseLevel(spec: SessionSpec): RelaxationLevel {
  return {
    tolerancePct: spec.bpmTolerancePct,
    allowHalfDouble: spec.allowHalfDouble,
    neighborStyles: false,
    artistGap: DEFAULT_ARTIST_GAP,
  };
}

/** Cumulative steps tried, in order, when the base level cannot fill the session. */
export function relaxationSteps(spec: SessionSpec): RelaxationStep[] {
  const steps: RelaxationStep[] = [];
  let level = baseLevel(spec);
  const push = (id: string, message: string, change: Partial<RelaxationLevel>) => {
    level = { ...level, ...change };
    steps.push({ id, message, level });
  };
  for (const pct of RELAXED_TOLERANCES) {
    if (pct > level.tolerancePct) {
      push(
        `tolerance-${pct}`,
        `No había pistas suficientes: la tolerancia de BPM se amplió al ${pct} %.`,
        {
          tolerancePct: pct,
        },
      );
    }
  }
  if (!level.allowHalfDouble) {
    push('halftime', 'Se activó la interpretación a mitad o doble tempo.', {
      allowHalfDouble: true,
    });
  }
  const hasStyles = spec.styles.length > 0 || (spec.segments ?? []).some((s) => s.styles?.length);
  if (hasStyles) {
    push('neighbor-styles', 'Se admitieron estilos vecinos de los pedidos.', {
      neighborStyles: true,
    });
  }
  push(
    `artist-gap-${RELAXED_ARTIST_GAP}`,
    `Se permite repetir artista con solo ${RELAXED_ARTIST_GAP} pistas de separación.`,
    { artistGap: RELAXED_ARTIST_GAP },
  );
  return steps;
}
