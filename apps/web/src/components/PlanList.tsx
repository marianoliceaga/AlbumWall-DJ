import { formatClock, PROVIDER_POLICIES, type BpmSource, type TimelineItem } from '@batidj/core';

const SOURCE_LABELS: Record<BpmSource, string> = {
  manual: 'manual',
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

interface Props {
  timeline: TimelineItem[];
  activeIndex?: number;
  playing: boolean;
  onPlay: (index: number) => void;
}

/** The plan as a table: the accessible, complete view of what the chart shows. */
export function PlanList({ timeline, activeIndex, playing, onPlay }: Props) {
  return (
    <div className="card plan-list">
      <h2>Pistas</h2>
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
                <span className="visually-hidden">Reproducir</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {timeline.map(({ index, entry, startSec }) => {
              const { track } = entry;
              const trimmed = track.durationSec - (entry.cueOutSec - entry.cueInSec);
              const active = index === activeIndex;
              return (
                <tr
                  key={track.id}
                  className={active ? 'active' : ''}
                  aria-current={active ? 'true' : undefined}
                >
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
                          {trimmed > 0.5 && ` · recorte ${Math.round(trimmed)} s`}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="num">{formatClock(startSec)}</td>
                  <td className="num">
                    {Number(entry.effectiveBpm.toFixed(1))}
                    {entry.tempoFactor === 2 && ' ×2'}
                    {entry.tempoFactor === 0.5 && ' ×½'}
                    {track.bpm && (
                      <div className="muted small">
                        {SOURCE_LABELS[track.bpm.source]}, {Math.round(track.bpm.confidence * 100)}{' '}
                        %
                      </div>
                    )}
                  </td>
                  <td className="num">{Number(entry.targetBpm.toFixed(1))}</td>
                  <td className="num">{signed(entry.deviationPct)}</td>
                  <td className="num">{entry.segmentIndex + 1}</td>
                  <td>
                    <button
                      type="button"
                      className="icon-button"
                      onClick={() => onPlay(index)}
                      disabled={!track.streamUrl}
                      aria-label={`Reproducir desde «${track.title}»`}
                      title={track.streamUrl ? 'Reproducir desde aquí' : 'Sin audio'}
                    >
                      {active && playing ? '♪' : '▶'}
                    </button>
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
