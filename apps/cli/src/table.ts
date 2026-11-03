import {
  formatClock,
  formatSegment,
  type BpmSource,
  type MixPlan,
  type PlanEntry,
  type SessionSpec,
} from '@batidj/core';

const SOURCE_LABELS: Record<BpmSource, string> = {
  manual: 'manual',
  audius: 'audius',
  tags: 'etiquetas',
  getsongbpm: 'gsb',
  deezer: 'deezer',
  analysis: 'análisis',
  synthetic: 'sint',
};

const TRACK_WIDTH = 42;

function num(n: number, decimals = 1): string {
  return String(Number(n.toFixed(decimals)));
}

function signed(n: number, decimals = 1): string {
  const rounded = Number(n.toFixed(decimals));
  const text = num(Math.abs(rounded), decimals);
  return rounded > 0 ? `+${text}` : rounded < 0 ? `−${text}` : text;
}

function truncate(text: string, width: number): string {
  return text.length <= width ? text : `${text.slice(0, width - 1)}…`;
}

export type Align = 'left' | 'right';

export function renderTable(headers: string[], rows: string[][], align: Align[]): string {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  const line = (cells: string[]) =>
    cells
      .map((c, i) => (align[i] === 'right' ? c.padStart(widths[i] ?? 0) : c.padEnd(widths[i] ?? 0)))
      .join('  ')
      .trimEnd();
  return [line(headers), line(widths.map((w) => '─'.repeat(w))), ...rows.map(line)].join('\n');
}

function effectiveLabel(entry: PlanEntry): string {
  const factor = entry.tempoFactor === 2 ? ' ×2' : entry.tempoFactor === 0.5 ? ' ×½' : '';
  return num(entry.effectiveBpm) + factor;
}

function entryRow(entry: PlanEntry, index: number): string[] {
  const bpm = entry.track.bpm;
  const trimmed = entry.track.durationSec - (entry.cueOutSec - entry.cueInSec);
  return [
    String(index + 1),
    formatClock(entry.startSec),
    truncate(`${entry.track.title} — ${entry.track.artists.join(', ')}`, TRACK_WIDTH),
    bpm
      ? `${num(bpm.bpm, 2)} (${SOURCE_LABELS[bpm.source]}, ${Math.round(bpm.confidence * 100)} %)`
      : '—',
    effectiveLabel(entry),
    num(entry.targetBpm),
    signed(entry.deviationPct),
    String(entry.segmentIndex + 1),
    trimmed > 0.5 ? `−${Math.round(trimmed)} s` : '—',
  ];
}

function describeSession(spec: SessionSpec): string {
  const parts: string[] = [];
  if (spec.styles.length > 0) parts.push(spec.styles.join(', '));
  if (spec.bpmRange)
    parts.push(`${num(spec.bpmRange.min)}–${num(spec.bpmRange.max)} BPM (${spec.shape})`);
  return parts.join(' · ') || 'sesión';
}

export interface TableMeta {
  catalogLabel: string;
  /** Per-source summary lines (how many candidates each catalog gave). */
  sourceNotes?: string[];
}

/** Human-readable plan: tracks, per-segment summary, warnings and how to repeat it. */
export function formatPlanTable(plan: MixPlan, spec: SessionSpec, meta: TableMeta): string {
  const out: string[] = [];
  const length = plan.infinite
    ? `sesión continua (próximos ${formatClock(plan.durationSec)})`
    : `plan de ${formatClock(plan.durationSec)}`;
  out.push(`AlbumWall-DJ · ${length} · semilla ${plan.seed} · catálogo ${meta.catalogLabel}`, '');

  if (plan.entries.length > 0) {
    out.push(
      renderTable(
        [
          '#',
          'Inicio',
          'Pista',
          'BPM (fuente, confianza)',
          'Efectivo',
          'Objetivo',
          'Δ %',
          'Tramo',
          'Recorte',
        ],
        plan.entries.map(entryRow),
        ['right', 'right', 'left', 'right', 'right', 'right', 'right', 'right', 'right'],
      ),
    );
  } else {
    out.push('No se ha podido colocar ninguna pista.');
  }

  const segments = spec.segments ?? [];
  out.push(
    '',
    renderTable(
      ['Tramo', 'Pedido', 'Fin pedido', 'Fin real', 'Error', 'BPM medio'],
      plan.segments.map((s, i) => {
        const segment = segments[i];
        const error = s.actualEndSec - s.requestedEndSec;
        return [
          String(i + 1),
          segment ? formatSegment(segment) : describeSession(spec),
          formatClock(s.requestedEndSec),
          formatClock(s.actualEndSec),
          `${signed(Math.round(error), 0)} s`,
          s.meanBpm > 0 ? num(s.meanBpm) : '—',
        ];
      }),
      ['right', 'left', 'right', 'right', 'right', 'right'],
    ),
  );

  if (meta.sourceNotes?.length) {
    out.push('', 'Fuentes:', ...meta.sourceNotes.map((n) => `  • ${n}`));
  }
  if (plan.warnings.length > 0) {
    out.push('', 'Avisos:', ...plan.warnings.map((w) => `  • ${w.message}`));
  }
  if (plan.entries.some((e) => e.track.provider === 'audius')) {
    out.push(
      '',
      'Música de artistas de Audius (audius.co); con --json cada pista incluye el enlace a su página.',
    );
  }
  out.push('', `Repite este plan con --seed ${plan.seed}.`, '');
  return out.join('\n');
}
