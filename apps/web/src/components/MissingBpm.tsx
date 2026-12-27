import { useState } from 'react';
import type { CandidateTrack } from '@batidj/core';
import { BpmEditor } from './BpmEditor';

const SHOWN = 30;

interface Props {
  tracks: CandidateTrack[];
  busy: boolean;
  onSetBpm: (trackId: string, bpm: string, key: string) => void;
  /** Local and Internet Archive tracks: the server can listen to them. */
  onAnalyze: (trackIds: string[]) => void;
}

/** Candidates the planner had to leave out for lack of BPM, so the user can fill it in. */
export function MissingBpm({ tracks, busy, onSetBpm, onAnalyze }: Props) {
  const [editing, setEditing] = useState<string | undefined>();
  if (tracks.length === 0) return null;
  const audible = (t: CandidateTrack) => t.provider === 'local' || t.provider === 'archive';
  const ids = tracks.filter(audible).map((t) => t.id);
  return (
    <details className="card missing-bpm">
      <summary>
        <h2>Pistas sin BPM ({tracks.length})</h2>
      </summary>
      <p className="hint">
        El plan no las usa. Si conoces su BPM, escríbelo; las de tu carpeta y las de Internet
        Archive también se pueden calcular escuchando el audio. Entrarán en las próximas
        replanificaciones.
      </p>
      {ids.length > 1 && (
        <button type="button" className="secondary" disabled={busy} onClick={() => onAnalyze(ids)}>
          Calcular todas ({ids.length})
        </button>
      )}
      <ul>
        {tracks.slice(0, SHOWN).map((track) => (
          <li key={track.id}>
            <span>
              <strong>{track.title}</strong>
              <span className="muted"> · {track.artists.join(', ') || 'Artista desconocido'}</span>
            </span>
            {editing === track.id ? (
              <BpmEditor
                track={track}
                onSave={(bpm, key) => onSetBpm(track.id, bpm, key)}
                onClose={() => setEditing(undefined)}
              />
            ) : (
              <span className="missing-actions">
                {audible(track) && (
                  <button
                    type="button"
                    className="secondary small-button"
                    disabled={busy}
                    onClick={() => onAnalyze([track.id])}
                  >
                    Calcular
                  </button>
                )}
                <button
                  type="button"
                  className="secondary small-button"
                  onClick={() => setEditing(track.id)}
                >
                  Poner BPM
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {tracks.length > SHOWN && <p className="hint">Y {tracks.length - SHOWN} más.</p>}
    </details>
  );
}
