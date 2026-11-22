import { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyOverrides,
  bpmWindowsFor,
  extendPlan,
  planMix,
  replanAfter,
  sessionCurve,
  stylesOf,
  swapEntry,
  withAnalysis,
  type AudioAnalysisSummary,
  type BpmOverrides,
  type CandidateTrack,
  type MixPlan,
  type SessionSpec,
  type TargetCurve,
} from '@batidj/core';
import {
  analyzeTrack,
  deleteOverride,
  fetchCandidates,
  getOverrides,
  saveOverride,
  type Catalog,
} from './api';

export interface Session {
  /** Changes on every «Generar sesión»; replans keep it. */
  id: number;
  spec: SessionSpec;
  catalogs: Catalog[];
  /** Candidates with the sources' own BPM. */
  rawPool: CandidateTrack[];
  /** Candidates with the user's corrections applied: what the planner sees. */
  pool: CandidateTrack[];
  plan: MixPlan;
  curve: TargetCurve;
  notes: string[];
  /** Tracks the user removed or swapped out; never planned again in this session. */
  vetoed: string[];
}

/** How far a continuous session plans ahead, and when it extends. */
export const EXTEND_BY_SEC = 3600;
export const EXTEND_WHEN_LEFT_SEC = 900;

async function candidatesFor(spec: SessionSpec, catalogs: Catalog[]) {
  const windows = bpmWindowsFor(spec);
  return fetchCandidates(catalogs, {
    styles: stylesOf(spec),
    ...(windows ? { bpmWindows: windows } : {}),
    allowHalfDouble: spec.allowHalfDouble,
  });
}

function mergePools(a: readonly CandidateTrack[], b: readonly CandidateTrack[]): CandidateTrack[] {
  const byId = new Map(a.map((t) => [t.id, t]));
  for (const t of b) byId.set(t.id, t);
  return [...byId.values()];
}

/** Entries keep the pool's version of their track, so corrected BPM shows everywhere. */
function refreshTracks(plan: MixPlan, pool: readonly CandidateTrack[]): MixPlan {
  const byId = new Map(pool.map((t) => [t.id, t]));
  return {
    ...plan,
    entries: plan.entries.map((e) => ({ ...e, track: byId.get(e.track.id) ?? e.track })),
  };
}

/**
 * The session with the entry at `index` (a track that cannot be played) replaced by a similar one
 * that has audio: same slot, tempo and styles, from any of the session's sources. The failed track
 * is vetoed so it never comes back. Undefined when no candidate fits.
 */
export function replaceUnplayable(session: Session, index: number): Session | undefined {
  const failed = session.plan.entries[index];
  if (!failed) return undefined;
  const vetoed = session.vetoed.includes(failed.track.id)
    ? session.vetoed
    : [...session.vetoed, failed.track.id];
  const playable = session.pool.filter((t) => t.streamUrl);
  const plan = swapEntry(session.spec, playable, session.plan, index, index - 1, {
    excludeIds: vetoed,
  });
  const replacement = plan.entries[index];
  if (!replacement?.track.streamUrl) return undefined;
  // With nothing that fits, the planner pulls the next planned track forward: that is a skip.
  if (session.plan.entries.some((e) => e.track.id === replacement.track.id)) return undefined;
  return { ...session, vetoed, plan };
}

/**
 * The session being built and played, and every live change to it. `keep` is the last entry that
 * has started (the one playing), or -1 when nothing is playing: everything up to it stays as is.
 */
export function useSession() {
  const [session, setSession] = useState<Session | undefined>();
  /** The latest session, for the player, which needs an answer before React re-renders. */
  const sessionRef = useRef<Session | undefined>(undefined);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);
  const [overrides, setOverrides] = useState<BpmOverrides>({});
  const [busy, setBusy] = useState<string | undefined>();
  const [failure, setFailure] = useState<string | undefined>();

  useEffect(() => {
    getOverrides()
      .then(setOverrides)
      .catch(() => {});
  }, []);

  const run = useCallback(async (label: string, work: () => Promise<void> | void) => {
    setBusy(label);
    setFailure(undefined);
    try {
      await work();
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(undefined);
    }
  }, []);

  const generate = (spec: SessionSpec, catalogs: Catalog[]) =>
    run('Buscando pistas…', async () => {
      const { tracks, notes } = await candidatesFor(spec, catalogs);
      const pool = applyOverrides(tracks, overrides);
      setSession((previous) => ({
        id: (previous?.id ?? 0) + 1,
        spec,
        catalogs,
        rawPool: tracks,
        pool,
        plan: planMix(spec, pool),
        curve: sessionCurve(spec, pool),
        notes,
        vetoed: [],
      }));
    });

  /**
   * Brings back a saved session (see sessionFile.ts) as a new session, exactly as it was saved:
   * same tracks in the same order, removed tracks and notes. The user's current BPM corrections
   * are applied to its candidates again. Tracks whose audio is gone are replaced when they play.
   */
  const restore = (
    saved: Pick<Session, 'spec' | 'catalogs' | 'rawPool' | 'plan' | 'notes' | 'vetoed'>,
  ) => {
    const pool = applyOverrides(saved.rawPool, overrides);
    setFailure(undefined);
    setSession((previous) => ({
      id: (previous?.id ?? 0) + 1,
      ...saved,
      pool,
      curve: sessionCurve(saved.spec, pool),
    }));
  };

  /** New spec (or sources) from the form, applied to what has not played yet. */
  const apply = (spec: SessionSpec, catalogs: Catalog[], keep: number) =>
    run('Aplicando cambios…', async () => {
      if (!session) return;
      const { tracks, notes } = await candidatesFor(spec, catalogs);
      const rawPool = mergePools(session.rawPool, tracks);
      const pool = applyOverrides(rawPool, overrides);
      const plan = replanAfter(spec, pool, session.plan, keep, { excludeIds: session.vetoed });
      setSession({
        ...session,
        spec,
        catalogs,
        rawPool,
        pool,
        plan,
        curve: sessionCurve(spec, pool),
        notes,
      });
    });

  const replan = (label: string, change: (s: Session) => Partial<Session>) =>
    run(label, () => setSession((s) => (s ? { ...s, ...change(s) } : s)));

  const togglePin = (index: number) =>
    setSession((s) =>
      s
        ? {
            ...s,
            plan: {
              ...s.plan,
              entries: s.plan.entries.map((e, i) =>
                i === index ? { ...e, pinned: !e.pinned } : e,
              ),
            },
          }
        : s,
    );

  const veto = (index: number, keep: number) =>
    replan('Replanificando…', (s) => {
      const id = s.plan.entries[index]?.track.id;
      if (!id) return {};
      const vetoed = [...s.vetoed, id];
      return { vetoed, plan: replanAfter(s.spec, s.pool, s.plan, keep, { excludeIds: vetoed }) };
    });

  const swap = (index: number, keep: number) =>
    replan('Buscando otra parecida…', (s) => {
      const id = s.plan.entries[index]?.track.id;
      if (!id) return {};
      return {
        vetoed: [...s.vetoed, id],
        plan: swapEntry(s.spec, s.pool, s.plan, index, keep, { excludeIds: s.vetoed }),
      };
    });

  const clearVetoes = (keep: number) =>
    replan('Replanificando…', (s) => ({
      vetoed: [],
      plan: replanAfter(s.spec, s.pool, s.plan, keep),
    }));

  const withOverrides = async (next: BpmOverrides, keep: number) => {
    setOverrides(next);
    setSession((s) => {
      if (!s) return s;
      const pool = applyOverrides(s.rawPool, next);
      const plan = replanAfter(s.spec, pool, refreshTracks(s.plan, pool), keep, {
        excludeIds: s.vetoed,
      });
      return { ...s, pool, plan, curve: sessionCurve(s.spec, pool) };
    });
  };

  const setBpm = (trackId: string, bpm: string, key: string, keep: number) =>
    run('Guardando BPM…', async () => {
      const override = await saveOverride(trackId, bpm, key);
      await withOverrides({ ...overrides, [trackId]: override }, keep);
    });

  const clearBpm = (trackId: string, keep: number) =>
    run('Restaurando BPM…', async () => {
      await deleteOverride(trackId);
      const { [trackId]: _removed, ...rest } = overrides;
      void _removed;
      await withOverrides(rest, keep);
    });

  /** Local tracks without BPM: the server analyzes their audio, then what has not played is replanned. */
  const analyze = (trackIds: string[], keep: number) =>
    run('Analizando el audio…', async () => {
      const results = new Map<string, AudioAnalysisSummary>();
      let unreadable = 0;
      for (const [i, id] of trackIds.entries()) {
        if (trackIds.length > 1) setBusy(`Analizando el audio (${i + 1} de ${trackIds.length})…`);
        try {
          results.set(id, await analyzeTrack(id));
        } catch {
          unreadable++;
        }
      }
      setSession((s) => {
        if (!s) return s;
        const rawPool = s.rawPool.map((t) => {
          const analysis = results.get(t.id);
          return analysis ? withAnalysis(t, analysis) : t;
        });
        const pool = applyOverrides(rawPool, overrides);
        const plan = replanAfter(s.spec, pool, refreshTracks(s.plan, pool), keep, {
          excludeIds: s.vetoed,
        });
        return { ...s, rawPool, pool, plan, curve: sessionCurve(s.spec, pool) };
      });
      const noBeat = [...results.values()].filter((a) => !a.bpm).length;
      const problems = [
        unreadable > 0 ? `${unreadable} no se pudieron leer` : '',
        noBeat > 0 ? `en ${noBeat} no se encontró un pulso claro (pon el BPM a mano)` : '',
      ].filter(Boolean);
      if (problems.length > 0) throw new Error(`Análisis: ${problems.join('; ')}.`);
    });

  /**
   * Called by the player when an entry cannot be played: puts a similar track in its slot and
   * returns the new plan (undefined when there is none, and the player skips the entry).
   */
  const replaceFailed = (index: number): MixPlan | undefined => {
    const current = sessionRef.current;
    const next = current ? replaceUnplayable(current, index) : undefined;
    if (!next) return undefined;
    sessionRef.current = next;
    setSession(next);
    return next.plan;
  };

  /** Continuous sessions: plan another hour when the end of the plan gets close. */
  const extend = () =>
    setSession((s) =>
      s
        ? {
            ...s,
            plan: extendPlan(s.spec, s.pool, s.plan, EXTEND_BY_SEC, { excludeIds: s.vetoed }),
          }
        : s,
    );

  return {
    session,
    overrides,
    busy,
    failure,
    generate,
    restore,
    apply,
    togglePin,
    veto,
    swap,
    clearVetoes,
    setBpm,
    clearBpm,
    analyze,
    replaceFailed,
    extend,
  };
}
