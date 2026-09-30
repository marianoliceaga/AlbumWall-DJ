import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  bpmWindowsFor,
  parseSessionInput,
  planMix,
  playbackTimeline,
  sessionCurve,
  stylesOf,
  toM3U,
  validateSpec,
  type CandidateTrack,
  type MixPlan,
  type SessionSpec,
  type SpecError,
  type TargetCurve,
} from '@batidj/core';
import { fetchCandidates, getConfig, type Catalog } from './api';
import { PlanChart } from './components/PlanChart';
import { PlanList } from './components/PlanList';
import { PlayerBar } from './components/PlayerBar';
import { Notices } from './components/Notices';
import { SessionForm } from './components/SessionForm';
import { DEFAULT_FORM, toSessionInput, type FormState } from './form';
import { usePlayer } from './player/usePlayer';

interface Session {
  spec: SessionSpec;
  plan: MixPlan;
  curve: TargetCurve;
  notes: string[];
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
  URL.revokeObjectURL(url);
}

export function App() {
  const [form, setForm] = useState<FormState>(DEFAULT_FORM);
  const [catalogs, setCatalogs] = useState<Catalog[]>(['audius', 'synthetic']);
  const [serverDown, setServerDown] = useState(false);
  const [errors, setErrors] = useState<SpecError[]>([]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | undefined>();
  const [session, setSession] = useState<Session | undefined>();
  const [playerNotices, setPlayerNotices] = useState<string[]>([]);

  useEffect(() => {
    getConfig()
      .then((config) => {
        setCatalogs(config.catalogs);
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
  const player = usePlayer(session?.plan, addNotice);
  const timeline = useMemo(() => (session ? playbackTimeline(session.plan) : []), [session]);

  const generate = async (seed?: number) => {
    const { input, errors: formErrors } = toSessionInput(form);
    const parsed = parseSessionInput(input, { seed: seed ?? randomSeed() });
    const allErrors = [
      ...formErrors,
      ...(parsed.ok ? validateSpec(parsed.value).errors : parsed.errors),
    ];
    setErrors(allErrors);
    if (!parsed.ok || allErrors.length > 0) return;
    const spec = parsed.value;

    setBusy(true);
    setFailure(undefined);
    try {
      const windows = bpmWindowsFor(spec);
      const { tracks, notes } = await fetchCandidates(form.catalogs, {
        styles: stylesOf(spec),
        ...(windows ? { bpmWindows: windows } : {}),
        allowHalfDouble: spec.allowHalfDouble,
      });
      const plan = planMix(spec, tracks as CandidateTrack[]);
      setPlayerNotices([]);
      setSession({ spec, plan, curve: sessionCurve(spec, tracks), notes });
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const totalSec = timeline.length > 0 ? (timeline[timeline.length - 1]?.endSec ?? 0) : 0;
  const hasAudius = timeline.some((i) => i.entry.track.provider === 'audius');
  const active = player.state.status === 'idle' ? undefined : player.state.index;

  return (
    <div className="app">
      <header className="app-header">
        <h1>BatiDJ</h1>
        <p className="muted">Sesiones automáticas por estilos, BPM y tramos de tiempo.</p>
      </header>

      {serverDown && (
        <Notices
          tone="warning"
          title="Sin servidor"
          items={[
            'No hay conexión con el servidor de BatiDJ: solo está disponible el catálogo sintético. Arráncalo con «pnpm dev».',
          ]}
        />
      )}

      <main className="layout">
        <SessionForm
          form={form}
          onChange={setForm}
          onSubmit={() => void generate()}
          errors={errors}
          availableCatalogs={catalogs}
          busy={busy}
        />

        <div className="results">
          {failure && (
            <Notices tone="warning" title="No se pudo generar la sesión" items={[failure]} />
          )}
          {!session && !failure && (
            <div className="card empty">
              <h2>Tu sesión aparecerá aquí</h2>
              <p className="muted">
                Elige estilos, un rango de BPM o un plan por tramos y pulsa «Generar sesión». BatiDJ
                buscará pistas, las ordenará para que el BPM siga la curva y las reproducirá con
                fundidos.
              </p>
            </div>
          )}
          {session && (
            <>
              <div className="card">
                <div className="session-head">
                  <h2>
                    {timeline.length} pistas · semilla {session.plan.seed}
                  </h2>
                  <div className="actions">
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => void generate()}
                      disabled={busy}
                    >
                      Otra versión
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() =>
                        download(
                          `batidj-${session.plan.seed}.json`,
                          'application/json',
                          JSON.stringify({ spec: session.spec, plan: session.plan }, null, 2),
                        )
                      }
                    >
                      Descargar JSON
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
              </div>
              <Notices
                tone="warning"
                title="Avisos"
                items={[...playerNotices, ...session.plan.warnings.map((w) => w.message)]}
              />
              <PlanList
                timeline={timeline}
                {...(active !== undefined ? { activeIndex: active } : {})}
                playing={player.state.status === 'playing'}
                onPlay={(index) => player.play(index)}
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
            </>
          )}
        </div>
      </main>

      {session && (
        <PlayerBar
          state={player.state}
          timeline={timeline}
          totalSec={totalSec}
          crossfadeSec={session.plan.crossfadeSec}
          onPlay={() => player.play()}
          onPause={player.pause}
          onSkip={player.skip}
          onStop={player.stop}
        />
      )}
    </div>
  );
}
