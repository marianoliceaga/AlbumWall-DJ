import { useState } from 'react';
import {
  formatBpmSpec,
  formatDurationToken,
  formatPlan,
  parseBpmSpecText,
  parseDurationText,
  parsePlan,
  parseStyleList,
  type SegmentSpec,
} from '@batidj/core';

interface Row {
  duration: string;
  bpm: string;
  styles: string;
}

function rowsFrom(segments: SegmentSpec[]): Row[] {
  return segments.map((s) => ({
    duration: formatDurationToken(s.durationSec),
    bpm: formatBpmSpec(s.bpm),
    styles: s.styles?.join(', ') ?? '',
  }));
}

function toSegment(row: Row): SegmentSpec | string {
  const duration = parseDurationText(row.duration, 'plan');
  if (!duration.ok || duration.value <= 0) return 'Duración no válida (p. ej. 10m, 90s, 7:30).';
  const bpm = parseBpmSpecText(row.bpm);
  if (!bpm.ok) return 'BPM no válido (p. ej. 124, 124>128 o 120-124).';
  const segment: SegmentSpec = { durationSec: duration.value, bpm: bpm.value };
  const styles = parseStyleList(row.styles);
  if (styles.length > 0) segment.styles = styles;
  return segment;
}

interface Props {
  text: string;
  onChange: (text: string) => void;
}

/**
 * Table view of the --plan text. Both edit the same thing: valid row edits rewrite the text, and
 * valid text rewrites the rows. Rows being typed keep their raw value until they parse.
 */
export function SegmentEditor({ text, onChange }: Props) {
  // Rows remember the text they were last synced with; when the text changes elsewhere and parses,
  // the rows follow it (derived during render, as React recommends, instead of in an effect).
  const [synced, setSynced] = useState<{ text: string; rows: Row[] }>(() => {
    const parsed = parsePlan(text);
    return { text, rows: parsed.ok ? rowsFrom(parsed.value) : [] };
  });
  if (synced.text !== text) {
    const parsed = parsePlan(text);
    const segments = synced.rows.map(toSegment);
    const same =
      parsed.ok &&
      segments.every((s) => typeof s !== 'string') &&
      formatPlan(segments as SegmentSpec[]) === formatPlan(parsed.value);
    setSynced({ text, rows: parsed.ok && !same ? rowsFrom(parsed.value) : synced.rows });
  }
  const rows = synced.rows;

  const update = (next: Row[]) => {
    const segments = next.map(toSegment);
    if (next.length > 0 && segments.every((s) => typeof s !== 'string')) {
      const formatted = formatPlan(segments as SegmentSpec[]);
      setSynced({ text: formatted, rows: next });
      onChange(formatted);
    } else {
      setSynced({ text, rows: next });
    }
  };

  const edit = (index: number, change: Partial<Row>) =>
    update(rows.map((row, i) => (i === index ? { ...row, ...change } : row)));

  return (
    <div className="segments">
      <table>
        <thead>
          <tr>
            <th scope="col">Tramo</th>
            <th scope="col">Duración</th>
            <th scope="col">BPM</th>
            <th scope="col">Estilos</th>
            <th scope="col">
              <span className="visually-hidden">Acciones</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => {
            const problem = toSegment(row);
            return (
              <tr key={i}>
                <td className="num">{i + 1}</td>
                <td>
                  <input
                    aria-label={`Duración del tramo ${i + 1}`}
                    value={row.duration}
                    onChange={(e) => edit(i, { duration: e.target.value })}
                    size={6}
                  />
                </td>
                <td>
                  <input
                    aria-label={`BPM del tramo ${i + 1}`}
                    value={row.bpm}
                    onChange={(e) => edit(i, { bpm: e.target.value })}
                    size={8}
                  />
                  {typeof problem === 'string' && <div className="cell-error">{problem}</div>}
                </td>
                <td>
                  <input
                    aria-label={`Estilos del tramo ${i + 1}`}
                    value={row.styles}
                    onChange={(e) => edit(i, { styles: e.target.value })}
                    placeholder="—"
                  />
                </td>
                <td>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Quitar el tramo ${i + 1}`}
                    onClick={() => update(rows.filter((_, j) => j !== i))}
                    disabled={rows.length === 1}
                  >
                    ×
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <button
        type="button"
        className="secondary"
        onClick={() => {
          const last = rows[rows.length - 1];
          update([
            ...rows,
            { duration: '10m', bpm: last?.bpm.split(/[>-]/).pop() ?? '124', styles: '' },
          ]);
        }}
      >
        Añadir tramo
      </button>
      <p className="hint">
        BPM fijo (<code>124</code>), rampa (<code>124&gt;128</code>) o rango libre (
        <code>120-124</code>). Sin estilos, el tramo usa los de la sesión.
      </p>
    </div>
  );
}
