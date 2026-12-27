import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  parseSessionInput,
  playbackTimeline,
  toM3U,
  validateSpec,
  type SessionSpec,
  type SpecError,
} from '@batidj/core';
import { getConfig, type Catalog, type ServerConfig } from './api';
import { MissingBpm } from './components/MissingBpm';
import { Notices } from './components/Notices';
import { PlanChart } from './components/PlanChart';
import { PlanList } from './components/PlanList';
import { PlayerBar } from './components/PlayerBar';
import { SessionForm } from './components/SessionForm';
import { DEFAULT_FORM, sourcesOf, toSessionInput, type FormState } from './form';
import { usePlayer } from './player/usePlayer';
import { useRecorder } from './player/useRecorder';
import { EXTEND_WHEN_LEFT_SEC, useSession } from './session';
import { parseSessionFile, serializeSession, sessionFileName } from './sessionFile';

/** Player switches remembered in this browser (on unless turned off). */
const BEAT_SYNC_KEY = 'batidj.beatSync';
const NORMALIZE_KEY = 'batidj.normalize';

function useStoredSwitch(key: string): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(key) !== 'off';
    } catch {
      return true;
    }
  });
  const change = (value: boolean) => {
    setOn(value);
    try {
      localStorage.setItem(key, value ? 'on' : 'off');
    } catch {
      // Private mode or blocked storage: the choice just lasts for this visit.
    }
  };
  return [on, change];
}

function randomSeed(): number {
  return Math.floor(Math.random() * 0x100000000);
}

function download(name: string, type: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  // Revoked right away, the browser can lose the file name ("download"): give it time.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function App() {
  const [form, setForm] = useState<FormState>(DEFAULT_FORM);
  const [catalogs, setCatalogs] = useState<Catalog[]>(['audius', 'synthetic']);
  const [serverDown, setServerDown] = useState(false);
  const [errors, setErrors] = useState<SpecError[]>([]);
  const [playerNotices, setPlayerNotices] = useState<string[]>([]);
  const [playlists, setPlaylists] = useState<NonNullable<ServerConfig['playlists']>>([]);
  const keepRef = useRef(-1);
  const live = useSession(useCallback(() => keepRef.current, []));
  const { session } = live;

  useEffect(() => {
    getConfig()
      .then((config) => {
        setCatalogs(config.catalogs);
        setPlaylists(config.playlists ?? []);
        if (config.musicDir) setForm((f) => ({ ...f, catalogs: ['audius', 'local'] }));
      })
      .catch(() => {
        setServerDown(true);
        setCatalogs(['synthetic']);
        setForm((f) => ({ ...f, catalogs: ['synthetic'] }));
      });
  }, []);

  const addNotice = useCallback(
    (text: string) => setPlayerNotices((list) => [text, ...list].slice(0, 5)),
    [],
  );
  const [beatSync, changeBeatSync] = useStoredSwitch(BEAT_SYNC_KEY);
  const [normalize, changeNormalize] = useStoredSwitch(NORMALIZE_KEY);
  const player = usePlayer(
    session?.plan,
    session?.id ?? 0,
    addNotice,
    beatSync,
    live.replaceFailed,
    normalize,
  );
  const recorder = useRecorder(player.state.status, session ? session.spec.styles : [], addNotice);

  // Saving and opening sessions: buttons here, and Archivo → Guardar/Abrir sesión in the desktop app.
  const [fileError, setFileError] = useState<string | undefined>();
  const fileInput = useRef<HTMLInputElement>(null);
  const saveSession = () => {
    if (!session) {
      setFileError('No hay ninguna sesión que guardar: genera una primero.');
      return;
    }
    setFileError(undefined);
    const { spec, catalogs: sources, rawPool, plan, notes, vetoed } = session;
    download(
      sessionFileName(spec.styles),
      'application/json',
      serializeSession({ form, spec, catalogs: sources, rawPool, plan, notes, vetoed }),
    );
  };
  const openSession = () => fileInput.current?.click();
  const onSessionFile = async (file: File | undefined) => {
    if (!file) return;
    const result = parseSessionFile(await file.text());
    if (!result.ok) {
      setFileError(`No se pudo abrir «${file.name}»: ${result.error}`);
      return;
    }
    setFileError(undefined);
    const { form: savedForm, ...saved } = result.saved;
    // Sessions saved by earlier versions lack the newer fields.
    setForm({ ...DEFAULT_FORM, ...savedForm });
    live.restore(saved);
  };
  const menuActions = useRef({ saveSession, openSession });
  useEffect(() => {
    menuActions.current = { saveSession, openSession };
  });
  useEffect(() => {
    const onMenu = (event: Event) => {
      const action = (event as CustomEvent<string>).detail;
      if (action === 'save-session') menuActions.current.saveSession();
      if (action === 'open-session') menuActions.current.openSession();
    };
    window.addEventListener('albumwall:menu', onMenu);
    return () => window.removeEventListener('albumwall:menu', onMenu);
  }, []);
  const timeline = useMemo(() => (session ? playbackTimeline(session.plan) : []), [session]);
  const started = player.state.status === 'playing' || player.state.status === 'paused';
  /** Last entry that has started; everything up to it stays when replanning. */
  const keep = started ? player.state.index : -1;
  useEffect(() => {
    keepRef.current = keep;
  }, [keep]);

  /** The form as a validated spec, or undefined after showing its errors. */
  const specFromForm = (seed: number): SessionSpec | undefined => {
    const { input, errors: formErrors } = toSessionInput(form);
    const parsed = parseSessionInput(input, { seed });
    if (parsed.ok && form.playlistOnly) parsed.value.playlist = true;
    const all = [...formErrors, ...(parsed.ok ? validateSpec(parsed.value).errors : parsed.errors)];
    setErrors(all);
    return parsed.ok && all.length === 0 ? parsed.value : undefined;
  };

  const generate = () => {
    const spec = specFromForm(randomSeed());
    if (!spec) return;
    setPlayerNotices([]);
    const sources = sourcesOf(form);
    void live.generate(spec, sources.catalogs, sources.playlists);
  };

  const apply = () => {
    if (!session) return;
    const spec = specFromForm(session.spec.seed);
    const sources = sourcesOf(form);
    if (spec) void live.apply(spec, sources.catalogs, sources.playlists, keep);
  };

  // Continuous sessions grow while they play.
  const { plan } = session ?? {};
  const nearEnd =
    plan?.infinite && started && player.state.sessionSec > plan.durationSec - EXTEND_WHEN_LEFT_SEC;
  useEffect(() => {
    if (nearEnd) live.extend();
    // live.extend is recreated on each render; the trigger is reaching the end of the horizon.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nearEnd]);

  const totalSec = timeline.length > 0 ? (timeline[timeline.length - 1]?.endSec ?? 0) : 0;
  const hasAudius = timeline.some((i) => i.entry.track.provider === 'audius');
  const hasArchive = timeline.some((i) => i.entry.track.provider === 'archive');
  const active = player.state.status === 'idle' ? undefined : player.state.index;
  const pinnedCount = session?.plan.entries.filter((e) => e.pinned).length ?? 0;
  const missing = useMemo(() => session?.pool.filter((t) => !t.bpm) ?? [], [session]);
  const busy = live.busy !== undefined;

  return (
    <div className="app">
      <header className="app-header">
        <h1>AlbumWall-DJ</h1>
        <p className="muted">Sesiones automáticas por estilos, BPM y tramos de tiempo.</p>
      </header>

      {serverDown && (
        <Notices
          tone="warning"
          title="Sin servidor"
          items={[
            'No hay conexión con el servidor de AlbumWall-DJ: solo está disponible el catálogo sintético. Arráncalo con «pnpm start» o «pnpm dev».',
          ]}
        />
      )}

      <main className="layout">
        <SessionForm
          form={form}
          onChange={setForm}
          onSubmit={generate}
          errors={errors}
          availableCatalogs={catalogs}
          playlists={playlists}
          busy={busy}
          {...(session
            ? {
                onApply: apply,
                applyLabel: started ? 'Aplicar cambios desde la pista actual' : 'Aplicar cambios',
              }
            : {})}
        />

        <div className="results">
          {live.busy && (
            <p className="status-line" role="status">
              {live.busy}
            </p>
          )}
          {!live.busy && live.analyzing && (
            <p className="status-line" role="status">
              {live.analyzing}
            </p>
          )}
          {live.failure && (
            <Notices tone="warning" title="No se pudo completar" items={[live.failure]} />
          )}
          {fileError && <Notices tone="warning" title="Sesión" items={[fileError]} />}
          <input
            ref={fileInput}
            type="file"
            accept=".json,application/json"
            hidden
            aria-hidden="true"
            onChange={(e) => {
              void onSessionFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          {!session && !live.failure && (
            <div className="card empty">
              <h2>Tu sesión aparecerá aquí</h2>
              <p className="muted">
                Elige estilos, un rango de BPM o un plan por tramos y pulsa «Generar sesión».
                AlbumWall-DJ buscará pistas, las ordenará para que el BPM siga la curva y las
                mezclará como un DJ.
              </p>
              <p>
                <button type="button" className="secondary" onClick={openSession}>
                  Abrir sesión…
                </button>
              </p>
            </div>
          )}
          {session && (
            <>
              <div className="card">
                <div className="session-head">
                  <h2>
                    {timeline.length} pistas
                    {pinnedCount > 0 && ` · ${pinnedCount} fijadas`}
                    {session.vetoed.length > 0 && ` · ${session.vetoed.length} quitadas`}
                    <span className="muted small"> · semilla {session.plan.seed}</span>
                  </h2>
                  <div className="actions">
                    {session.vetoed.length > 0 && (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => void live.clearVetoes(keep)}
                        disabled={busy}
                      >
                        Recuperar quitadas
                      </button>
                    )}
                    <button type="button" className="secondary" onClick={saveSession}>
                      Guardar sesión
                    </button>
                    <button type="button" className="secondary" onClick={openSession}>
                      Abrir sesión…
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      disabled={!timeline.some((i) => i.entry.track.streamUrl)}
                      onClick={() =>
                        download(
                          `batidj-${session.plan.seed}.m3u`,
                          'audio/x-mpegurl',
                          toM3U(session.plan, (e) =>
                            e.track.streamUrl
                              ? new URL(e.track.streamUrl, window.location.origin).href
                              : e.track.uri,
                          ),
                        )
                      }
                    >
                      Descargar M3U
                    </button>
                  </div>
                </div>
                {timeline.length === 0 && live.analyzing ? (
                  <p className="muted">
                    Las pistas sin BPM se están analizando: aparecerán aquí a medida que terminen.
                  </p>
                ) : timeline.length === 0 ? (
                  <p className="muted">
                    No se ha encontrado ninguna pista que encaje. Prueba con otros estilos, un rango
                    de BPM más amplio u otra fuente.
                  </p>
                ) : (
                  <PlanChart
                    plan={session.plan}
                    timeline={timeline}
                    curve={session.curve}
                    {...(session.spec.segments ? { segments: session.spec.segments } : {})}
                    {...(active !== undefined
                      ? { playheadSec: player.state.sessionSec, activeIndex: active }
                      : {})}
                    onSelect={(index) => player.play(index)}
                  />
                )}
              </div>
              <Notices
                tone="warning"
                title="Avisos"
                items={[...playerNotices, ...session.plan.warnings.map((w) => w.message)]}
              />
              {timeline.length > 0 && (
                <PlanList
                  timeline={timeline}
                  {...(active !== undefined ? { activeIndex: active } : {})}
                  keep={keep}
                  playing={player.state.status === 'playing'}
                  busy={busy}
                  onPlay={(index) => player.play(index)}
                  onTogglePin={live.togglePin}
                  onSwap={(index) => void live.swap(index, keep)}
                  onVeto={(index) => void live.veto(index, keep)}
                  onSetBpm={(id, bpm, key) => void live.setBpm(id, bpm, key, keep)}
                  onClearBpm={(id) => void live.clearBpm(id, keep)}
                />
              )}
              <MissingBpm
                tracks={missing}
                busy={busy}
                onSetBpm={(id, bpm, key) => void live.setBpm(id, bpm, key, keep)}
                onAnalyze={(ids) => void live.analyze(ids, keep)}
              />
              <Notices title="Fuentes" items={session.notes} />
              {hasAudius && (
                <p className="attribution muted small">
                  Música de artistas de{' '}
                  <a href="https://audius.co" target="_blank" rel="noreferrer">
                    Audius
                  </a>
                  ; cada título enlaza a su página.
                </p>
              )}
              {hasArchive && (
                <p className="attribution muted small">
                  Música de{' '}
                  <a href="https://archive.org" target="_blank" rel="noreferrer">
                    Internet Archive
                  </a>{' '}
                  con licencias Creative Commons o de dominio público: cada pista muestra la suya y
                  su título enlaza a la publicación.
                </p>
              )}
            </>
          )}
        </div>
      </main>

      {session && timeline.length > 0 && (
        <PlayerBar
          state={player.state}
          timeline={timeline}
          totalSec={totalSec}
          crossfadeSec={session.plan.crossfadeSec}
          beatSync={beatSync}
          onBeatSync={changeBeatSync}
          normalize={normalize}
          onNormalize={changeNormalize}
          onPlay={() => player.play()}
          onPause={player.pause}
          onSkip={player.skip}
          onDrop={player.drop}
          recorder={recorder}
          onStop={player.stop}
        />
      )}
    </div>
  );
}
