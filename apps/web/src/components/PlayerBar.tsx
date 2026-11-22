import { formatClock, type TimelineItem } from '@batidj/core';
import type { PlayerState } from '../player/engine';
import { TRANSITION_LABELS, type DropMode } from '../player/transitions';

interface Props {
  state: PlayerState;
  timeline: TimelineItem[];
  totalSec: number;
  crossfadeSec: number;
  beatSync: boolean;
  onBeatSync: (on: boolean) => void;
  normalize: boolean;
  onNormalize: (on: boolean) => void;
  onPlay: () => void;
  onPause: () => void;
  onSkip: () => void;
  onDrop: (mode: DropMode) => void;
  /** Recording of the master (see useRecorder). */
  recorder: { recording: boolean; seconds: number; canStart: boolean; toggle: () => void };
  onStop: () => void;
}

export function PlayerBar({
  state,
  timeline,
  totalSec,
  crossfadeSec,
  beatSync,
  onBeatSync,
  normalize,
  onNormalize,
  onPlay,
  onPause,
  onSkip,
  onDrop,
  recorder,
  onStop,
}: Props) {
  const item = timeline[state.index];
  const track = item?.entry.track;
  const playable = timeline.some((i) => i.entry.track.streamUrl);
  const playing = state.status === 'playing';
  const progress = totalSec > 0 ? Math.min(1, Math.max(0, state.sessionSec / totalSec)) : 0;
  const transition =
    state.drop === 'here'
      ? ' · drop en esta pista'
      : state.transition
        ? ` · transición: ${TRANSITION_LABELS[state.transition]}`
        : state.nextTransition && state.status === 'playing'
          ? ` · próxima transición: ${TRANSITION_LABELS[state.nextTransition]}`
          : '';
  const tempo =
    state.tempoPct !== 0
      ? ` · tempo ${state.tempoPct > 0 ? '+' : '−'}${Math.abs(state.tempoPct).toFixed(1).replace('.', ',')} %`
      : '';

  return (
    <section className="player-bar" aria-label="Reproductor">
      <div className="now-playing">
        {track?.imageUrl ? (
          <img src={track.imageUrl} alt="" width={48} height={48} />
        ) : (
          <span className="cover-placeholder large" aria-hidden="true" />
        )}
        <div className="now-text">
          <div className="track-title">
            {track ? (
              track.externalUrl ? (
                <a href={track.externalUrl} target="_blank" rel="noreferrer">
                  {track.title}
                </a>
              ) : (
                track.title
              )
            ) : (
              '—'
            )}
          </div>
          <div className="muted small">
            {track
              ? `${track.artists.join(', ')} · ${Number(item.entry.effectiveBpm.toFixed(1))} BPM`
              : ''}
          </div>
        </div>
      </div>
      <div className="transport">
        <div className="buttons">
          {playing ? (
            <button type="button" className="primary round" onClick={onPause} aria-label="Pausa">
              ❚❚
            </button>
          ) : (
            <button
              type="button"
              className="primary round"
              onClick={onPlay}
              disabled={!playable}
              aria-label="Reproducir"
            >
              ▶
            </button>
          )}
          <button
            type="button"
            className="icon-button"
            onClick={onSkip}
            disabled={!playing}
            aria-label="Siguiente pista"
          >
            ⏭
          </button>
          <button
            type="button"
            className="icon-button"
            onClick={onStop}
            disabled={state.status === 'idle'}
            aria-label="Detener"
          >
            ■
          </button>
          <button
            type="button"
            className="drop-button"
            onClick={() => onDrop('next')}
            disabled={!state.canDrop.next}
            aria-pressed={state.drop === 'next'}
            title="Tensión de hasta 8 compases (filtro y ruido que sube), un golpe de silencio y entra la siguiente pista a tope, donde suena fuerte."
          >
            Drop ▸ siguiente
          </button>
          <button
            type="button"
            className="drop-button"
            onClick={() => onDrop('here')}
            disabled={!state.canDrop.here}
            aria-pressed={state.drop === 'here'}
            title="Tensión de hasta 8 compases sobre esta pista, un golpe de silencio y vuelve a sonar entera."
          >
            Drop aquí
          </button>
          <button
            type="button"
            className="record-button"
            onClick={recorder.toggle}
            disabled={!recorder.recording && !recorder.canStart}
            aria-pressed={recorder.recording}
            title={
              recorder.recording
                ? 'Detener la grabación y guardar el archivo WAV'
                : 'Grabar el master de la mezcla (lo que suena, en WAV de 16 bits) hasta que lo detengas'
            }
          >
            {recorder.recording ? `■ ${formatClock(recorder.seconds)}` : '● Grabar'}
          </button>
        </div>
        <div className="progress">
          <span className="num small">{formatClock(Math.max(0, state.sessionSec))}</span>
          <div
            className="progress-track"
            role="progressbar"
            aria-label="Avance de la sesión"
            aria-valuemin={0}
            aria-valuemax={Math.round(totalSec)}
            aria-valuenow={Math.round(state.sessionSec)}
          >
            <div className="progress-fill" style={{ width: `${progress * 100}%` }} />
          </div>
          <span className="num small">{formatClock(totalSec)}</span>
        </div>
      </div>
      <div className="player-meta muted small">
        <span className="meta-text">
          {playable
            ? crossfadeSec > 0
              ? `Transiciones automáticas (fundido de ${crossfadeSec} s)`
              : 'Pistas una tras otra'
            : 'Esta sesión no tiene audio (catálogo sintético)'}
          {transition}
          {state.beatMatched && ' · golpes cuadrados'}
          {tempo}
          {state.status === 'ended' && ' · sesión terminada'}
        </span>
        {playable && (
          <div className="player-switches">
            {crossfadeSec > 0 && (
              <label
                className="switch"
                title="Permite mezclas con los golpes cuadrados (mezcla de una frase y cambio de bajos): ajusta el tempo de la pista que entra al de la que sale."
              >
                <input
                  type="checkbox"
                  checked={beatSync}
                  onChange={(e) => onBeatSync(e.target.checked)}
                />
                Cuadrar golpes
              </label>
            )}
            <label
              className="switch"
              title="Iguala el volumen de todas las pistas (−14 LUFS) y pasa la sesión por un compresor suave y un limitador: ningún pico supera −3 dBFS."
            >
              <input
                type="checkbox"
                checked={normalize}
                onChange={(e) => onNormalize(e.target.checked)}
              />
              Normalizar (−3 dB)
            </label>
          </div>
        )}
      </div>
    </section>
  );
}
