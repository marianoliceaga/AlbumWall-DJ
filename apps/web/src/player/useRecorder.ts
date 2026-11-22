import { useEffect, useRef, useState } from 'react';
import type { PlayerStatus } from './engine';
import { recordingFileName } from './recording';
import { startRecording, type MasterRecording } from './webaudio';

/** Hands a file to the browser as a download (the desktop app asks where to save it). */
function save(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  // Long enough for a save dialog and a large file to be handed over.
  setTimeout(() => URL.revokeObjectURL(url), 10 * 60 * 1000);
}

/**
 * Recording of the master while the session plays: it pauses with the player, and when it stops (by
 * hand, when the session ends or is stopped, or at the 4 GiB limit of WAV) the file is saved.
 */
export function useRecorder(
  status: PlayerStatus,
  styles: readonly string[],
  onNotice: (text: string) => void,
) {
  const [recording, setRecording] = useState<MasterRecording | undefined>(undefined);
  const [seconds, setSeconds] = useState(0);
  const [starting, setStarting] = useState(false);
  const recordingRef = useRef<MasterRecording | undefined>(undefined);
  const stylesRef = useRef(styles);
  const noticeRef = useRef(onNotice);
  useEffect(() => {
    stylesRef.current = styles;
    noticeRef.current = onNotice;
  });

  const stop = async () => {
    const current = recordingRef.current;
    if (!current) return;
    recordingRef.current = undefined;
    setRecording(undefined);
    const blob = await current.stop();
    if (blob.size <= 44) {
      noticeRef.current('La grabación quedó vacía: no se guardó ningún archivo.');
      return;
    }
    save(blob, recordingFileName(current.startedAt, stylesRef.current));
  };

  const start = async () => {
    if (recordingRef.current || starting) return;
    setStarting(true);
    try {
      const next = await startRecording(() => {
        noticeRef.current('La grabación llegó al límite de un archivo WAV (4 GB): se guarda aquí.');
        void stop();
      });
      if (!next) {
        noticeRef.current('No se puede grabar: el audio de la sesión aún no está listo.');
        return;
      }
      recordingRef.current = next;
      setSeconds(0);
      setRecording(next);
    } finally {
      setStarting(false);
    }
  };

  // Follows the player: pauses with it, saves when the session ends or is stopped.
  useEffect(() => {
    const current = recordingRef.current;
    if (!current) return;
    if (status === 'ended' || status === 'idle') void stop();
    else current.setPaused(status !== 'playing');
  }, [status, recording]);

  useEffect(() => {
    if (!recording) return;
    const id = setInterval(() => setSeconds(recording.seconds()), 500);
    return () => clearInterval(id);
  }, [recording]);

  return {
    recording: recording !== undefined,
    seconds,
    /** Recording can start once the session is playing (its audio exists). */
    canStart: !starting && (status === 'playing' || status === 'paused'),
    toggle: () => void (recordingRef.current ? stop() : start()),
  };
}
