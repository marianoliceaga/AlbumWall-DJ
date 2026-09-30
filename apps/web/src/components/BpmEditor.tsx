import { useState } from 'react';
import type { CandidateTrack } from '@batidj/core';

interface Props {
  track: CandidateTrack;
  onSave: (bpm: string, key: string) => void;
  onClear?: () => void;
  onClose: () => void;
}

/** Inline form to correct a track's BPM (and key) by hand. */
export function BpmEditor({ track, onSave, onClear, onClose }: Props) {
  const [bpm, setBpm] = useState(track.bpm ? String(track.bpm.bpm) : '');
  const [key, setKey] = useState(track.bpm?.key ?? '');
  return (
    <form
      className="bpm-editor"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(bpm, key);
        onClose();
      }}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      <label>
        <span className="visually-hidden">BPM de «{track.title}»</span>
        <input
          value={bpm}
          onChange={(e) => setBpm(e.target.value)}
          inputMode="decimal"
          size={5}
          autoFocus
          placeholder="BPM"
        />
      </label>
      <label>
        <span className="visually-hidden">Tonalidad de «{track.title}»</span>
        <input value={key} onChange={(e) => setKey(e.target.value)} size={4} placeholder="8A" />
      </label>
      <button type="submit" className="primary small-button">
        Guardar
      </button>
      {onClear && (
        <button
          type="button"
          className="secondary small-button"
          onClick={() => {
            onClear();
            onClose();
          }}
        >
          Restaurar
        </button>
      )}
      <button type="button" className="link-button small" onClick={onClose}>
        Cancelar
      </button>
    </form>
  );
}
