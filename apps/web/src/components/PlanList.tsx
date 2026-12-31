import { useState } from 'react';
import { formatClock, PROVIDER_POLICIES, type BpmSource, type TimelineItem } from '@batidj/core';
import { BpmEditor } from './BpmEditor';

const SOURCE_LABELS: Record<BpmSource, string> = {
  manual: 'corregido a mano',
  audius: 'Audius',
  tags: 'etiquetas',
  getsongbpm: 'GetSongBPM',
  deezer: 'Deezer',
  analysis: 'análisis',
  synthetic: 'sintético',
};

function signed(n: number): string {
  const v = Number(n.toFixed(1));
  return v > 0 ? `+${v}` : v < 0 ? `−${Math.abs(v)}` : '0';
}

export interface PlanActions {
  onPlay: (index: number) => void;
  onTogglePin: (index: number) => void;
  onSwap: (index: number) => void;
  onVeto: (index: number) => void;
  onSetBpm: (trackId: string, bpm: string, key: string) => void;
  onClearBpm: (trackId: string) => void;
}

interface Props extends PlanActions {
  timeline: TimelineItem[];
  activeIndex?: number;
  /** Entries up to this index have started: they can no longer be changed. */
  keep: number;
  playing: boolean;
  busy: boolean;
}

/** The plan as a table: the complete, accessible view of the chart, and where live changes happen. */
export function PlanList({ timeline, activeIndex, keep, playing, busy, ...actions }: Props) {
  const [editing, setEditing] = useState<string | undefined>();
  return (
    <div className="card plan-list">
      <h2>Pistas</h2>
      <p className="hint">
        Fija las pistas que quieras conservar: al aplicar cambios o quitar otras, se quedan en su
        sitio. «Otra» cambia una pista por otra parecida sin tocar el resto.
      </p>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col" className="num">
                #
              </th>
              <th scope="col">Pista</th>
              <th scope="col" className="num">
                Inicio
              </th>
              <th scope="col" className="num">
                BPM
              </th>
              <th scope="col" className="num">
                Objetivo
              </th>
              <th scope="col" className="num">
                Δ %
              </th>
              <th scope="col" className="num">
                Tramo
              </th>
              <th scope="col">
                <span className="visually-hidden">Acciones</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {timeline.map(({ index, entry, startSec }) => {
              const { track } = entry;
              const trimmed = track.durationSec - (entry.cueOutSec - entry.cueInSec);
              const active = index === activeIndex;
              const started = index <= keep;
              const classes = [
                active ? 'active' : '',
                started && !active ? 'played' : '',
                entry.pinned ? 'pinned' : '',
              ]
                .filter(Boolean)
                .join(' ');
              return (
                <tr key={track.id} className={classes} aria-current={active ? 'true' : undefined}>
                  <td className="num">{index + 1}</td>
                  <td>
                    <div className="track">
                      {track.imageUrl ? (
                        <img src={track.imageUrl} alt="" width={40} height={40} loading="lazy" />
                      ) : (
                        <span className="cover-placeholder" aria-hidden="true" />
                      )}
                      <div>
                        <div className="track-title">
                          {entry.pinned && (
                            <span className="pin-badge" title="Fijada">
                              Fijada
                            </span>
                          )}
                          {track.externalUrl ? (
                            <a href={track.externalUrl} target="_blank" rel="noreferrer">
                              {track.title}
                            </a>
                          ) : (
                            track.title
                          )}
                        </div>
                        <div className="muted small">
                          {track.artists.join(', ') || 'Artista desconocido'} ·{' '}
                          {PROVIDER_POLICIES[track.provider].label}
                          {track.license && ` · ${track.license}`}
                          {trimmed > 0.5 && ` · recorte ${Math.round(trimmed)} s`}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="num">{formatClock(startSec)}</td>
                  <td className="num bpm-cell">
                    {editing === track.id ? (
                      <BpmEditor
                        track={track}
                        onSave={(bpm, key) => actions.onSetBpm(track.id, bpm, key)}
                        {...(track.bpm?.source === 'manual'
                          ? { onClear: () => actions.onClearBpm(track.id) }
                          : {})}
                        onClose={() => setEditing(undefined)}
                      />
                    ) : (
                      <button
                        type="button"
                        className="link-button bpm-button"
                        onClick={() => setEditing(track.id)}
                        disabled={busy}
                        title="Corregir el BPM a mano"
                        aria-label={`BPM ${Number(entry.effectiveBpm.toFixed(1))} de «${track.title}»; pulsa para corregirlo`}
                      >
                        {Number(entry.effectiveBpm.toFixed(1))}
                        {entry.tempoFactor === 2 && ' ×2'}
                        {entry.tempoFactor === 0.5 && ' ×½'}
                      </button>
                    )}
                    {track.bpm && editing !== track.id && (
                      <div className="muted small">
                        {SOURCE_LABELS[track.bpm.source]}
                        {track.bpm.source !== 'manual' &&
                          `, ${Math.round(track.bpm.confidence * 100)} %`}
                      </div>
                    )}
                  </td>
                  <td className="num">{Number(entry.targetBpm.toFixed(1))}</td>
                  <td className="num">{signed(entry.deviationPct)}</td>
                  <td className="num">{entry.segmentIndex + 1}</td>
                  <td>
                    <div className="row-actions">
                      <button
                        type="button"
                        className="icon-button"
                        onClick={() => actions.onPlay(index)}
                        disabled={!track.streamUrl}
                        aria-label={`Reproducir desde «${track.title}»`}
                        title={track.streamUrl ? 'Reproducir desde aquí' : 'Sin audio'}
                      >
                        {active && playing ? '♪' : '▶'}
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        onClick={() => actions.onTogglePin(index)}
                        disabled={started}
                        aria-pressed={entry.pinned}
                        aria-label={`${entry.pinned ? 'Soltar' : 'Fijar'} «${track.title}»`}
                      >
                        {entry.pinned ? 'Soltar' : 'Fijar'}
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        onClick={() => actions.onSwap(index)}
                        disabled={started || busy}
                        aria-label={`Cambiar «${track.title}» por otra parecida`}
                      >
                        Otra
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        onClick={() => actions.onVeto(index)}
                        disabled={started || busy}
                        aria-label={`Quitar «${track.title}» de la sesión`}
                      >
                        Quitar
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
