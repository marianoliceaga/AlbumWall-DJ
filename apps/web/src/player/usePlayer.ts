import { useEffect, useRef, useState } from 'react';
import type { MixPlan } from '@batidj/core';
import { MixPlayer, type PlayerState } from './engine';
import { createWebAudioDeck, intervalTicker } from './webaudio';

const IDLE: PlayerState = { status: 'idle', index: 0, sessionSec: 0 };

/**
 * One MixPlayer for the page. It (and the AudioContext) is created on the first play, which is a
 * user gesture, as browsers require; each new plan is loaded when it is first played.
 */
export function usePlayer(plan: MixPlan | undefined, onNotice: (text: string) => void) {
  const playerRef = useRef<MixPlayer | undefined>(undefined);
  const loadedRef = useRef<MixPlan | undefined>(undefined);
  const noticeRef = useRef(onNotice);
  // The player's state belongs to the plan it was playing; a new plan starts idle.
  const [snapshot, setSnapshot] = useState<{ plan?: MixPlan; state: PlayerState }>({ state: IDLE });

  useEffect(() => {
    noticeRef.current = onNotice;
  });

  useEffect(() => {
    playerRef.current?.stop();
  }, [plan]);

  useEffect(() => () => playerRef.current?.stop(), []);

  const ready = (): MixPlayer | undefined => {
    if (!plan) return undefined;
    playerRef.current ??= new MixPlayer(createWebAudioDeck, intervalTicker, (state) => {
      setSnapshot({ ...(loadedRef.current ? { plan: loadedRef.current } : {}), state });
      if (state.notice) noticeRef.current(state.notice);
    });
    if (loadedRef.current !== plan) {
      loadedRef.current = plan;
      playerRef.current.load(plan);
    }
    return playerRef.current;
  };

  const state =
    plan && snapshot.plan === plan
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
    stop: () => playerRef.current?.stop(),
  };
}
