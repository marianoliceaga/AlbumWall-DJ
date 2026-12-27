import { useEffect, useRef, useState } from 'react';
import type { MixPlan } from '@batidj/core';
import { decodeForAnalysis, workerAnalyzer } from './analysis-browser';
import { AnalyzingBeatSource } from './analyzer';
import { MixPlayer, type PlayerState, type Replacer } from './engine';
import type { DropMode } from './transitions';
import {
  createWebAudioDeck,
  createWebAudioEffects,
  intervalTicker,
  setMasterProcessing,
} from './webaudio';

const IDLE: PlayerState = {
  status: 'idle',
  index: 0,
  sessionSec: 0,
  beatMatched: false,
  tempoPct: 0,
  canDrop: { next: false, here: false },
};

/**
 * One MixPlayer for the page. It (and the AudioContext) is created on the first play, which is a
 * user gesture, as browsers require. A new session (`sessionId`) stops playback; a replanned plan of
 * the same session is swapped in without interrupting the track that is playing. With `beatSync`,
 * upcoming tracks are analyzed in the background and crossfades land on the beat. When a track
 * cannot be played, `replace` is asked for another one in its slot. With `normalize`, every track is
 * leveled to −14 LUFS and the session goes through a compressor and a limiter at −3 dBFS.
 */
export function usePlayer(
  plan: MixPlan | undefined,
  sessionId: number,
  onNotice: (text: string) => void,
  beatSync: boolean,
  replace: Replacer,
  normalize: boolean,
) {
  const playerRef = useRef<MixPlayer | undefined>(undefined);
  const loadedRef = useRef<{ sessionId: number; plan: MixPlan } | undefined>(undefined);
  const noticeRef = useRef(onNotice);
  const replaceRef = useRef(replace);
  const [snapshot, setSnapshot] = useState<{ sessionId?: number; state: PlayerState }>({
    state: IDLE,
  });

  useEffect(() => {
    noticeRef.current = onNotice;
    replaceRef.current = replace;
  });

  useEffect(() => {
    playerRef.current?.stop();
  }, [sessionId]);

  useEffect(() => {
    const loaded = loadedRef.current;
    if (plan && playerRef.current && loaded?.sessionId === sessionId && loaded.plan !== plan) {
      loadedRef.current = { sessionId, plan };
      playerRef.current.update(plan);
    }
  }, [plan, sessionId]);

  useEffect(() => () => playerRef.current?.stop(), []);

  useEffect(() => {
    playerRef.current?.setBeatSync(beatSync);
  }, [beatSync]);

  useEffect(() => {
    playerRef.current?.setNormalize(normalize);
    setMasterProcessing(normalize);
  }, [normalize]);

  const ready = (): MixPlayer | undefined => {
    if (!plan) return undefined;
    // The worker itself only starts with the first analysis.
    const analyzer = workerAnalyzer();
    playerRef.current ??= new MixPlayer(
      createWebAudioDeck,
      intervalTicker,
      (state) => {
        setSnapshot({
          ...(loadedRef.current ? { sessionId: loadedRef.current.sessionId } : {}),
          state,
        });
        if (state.notice) noticeRef.current(state.notice);
      },
      new AnalyzingBeatSource(decodeForAnalysis, analyzer.window, analyzer.structure),
      createWebAudioEffects(),
    );
    playerRef.current.setBeatSync(beatSync);
    playerRef.current.setNormalize(normalize);
    setMasterProcessing(normalize);
    playerRef.current.setReplacer((index) => {
      const next = replaceRef.current(index);
      // The player already switched to this plan: don't make it reload when React passes it back.
      if (next && loadedRef.current) loadedRef.current = { ...loadedRef.current, plan: next };
      return next;
    });
    const loaded = loadedRef.current;
    if (loaded?.sessionId !== sessionId || loaded.plan !== plan) {
      loadedRef.current = { sessionId, plan };
      playerRef.current.load(plan);
    }
    return playerRef.current;
  };

  const state =
    plan && snapshot.sessionId === sessionId
      ? snapshot.state
      : { ...IDLE, sessionSec: plan?.entries[0]?.startSec ?? 0 };

  return {
    state,
    /** Plays from `index`, or resumes (or starts from the top) when no index is given. */
    play: (index?: number) => {
      const player = ready();
      if (!player) return;
      const resume = index === undefined && player.snapshot.status === 'paused';
      void player.play(resume ? undefined : (index ?? 0));
    },
    pause: () => playerRef.current?.pause(),
    skip: () => playerRef.current?.skip(),
    /** Builds up and drops into the next track (`next`) or back into this one (`here`). */
    drop: (mode: DropMode) => playerRef.current?.drop(mode),
    stop: () => playerRef.current?.stop(),
  };
}
