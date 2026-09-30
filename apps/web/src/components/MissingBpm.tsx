import { useState } from 'react';
import type { CandidateTrack } from '@batidj/core';
import { BpmEditor } from './BpmEditor';

const SHOWN = 30;

interface Props {
  tracks: CandidateTrack[];
  onSetBpm: (trackId: string, bpm: string, key: string) => void;
}

/** Candidates the planner had to leave out for lack of BPM, so the user can fill it in. */
export function MissingBpm({ tracks, onSetBpm }: Props) {
  const [editing, setEditing] = useState<string | undefined>();
  if (tracks.length === 0) return null;
  return (
    <details className="card missing-bpm">
      <summary>
        <h2>Pistas sin BPM ({tracks.length})</h2>
      </summary>
      <p className="hint">
        El plan no las usa. Si conoces su BPM, escríbelo y entrarán en las próximas
        replanificaciones.
      </p>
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
              <button
                type="button"
                className="secondary small-button"
                onClick={() => setEditing(track.id)}
              >
                Poner BPM
              </button>
            )}
          </li>
        ))}
      </ul>
      {tracks.length > SHOWN && <p className="hint">Y {tracks.length - SHOWN} más.</p>}
    </details>
  );
}
