import { describe, expect, it } from 'vitest';
import type { MixPlan, PlanEntry, ProviderId } from '@batidj/core';
import { MixPlayer, type Deck, type PlayerState } from '../src/player/engine';

class FakeDeck implements Deck {
  url: string | undefined;
  pos = 0;
  playing = false;
  gain = 1;
  mediaDuration: number | undefined;
  isEnded = false;
  fails = new Set<string>();
  readonly fades: [string, 'in' | 'out', number][] = [];
  private errorListener: (() => void) | undefined;

  load(url: string) {
    this.url = url;
    this.pos = 0;
    this.isEnded = false;
  }
  async play(atSec: number) {
    if (this.url && this.fails.has(this.url)) throw new Error('cannot play');
    this.pos = atSec;
    this.playing = true;
  }
  pause() {
    this.playing = false;
  }
  async resume() {
    this.playing = true;
  }
  stop() {
    this.playing = false;
    this.url = undefined;
  }
  position() {
    return this.pos;
  }
  duration() {
    return this.mediaDuration;
  }
  ended() {
    return this.isEnded;
  }
  setGain(value: number) {
    this.gain = value;
  }
  fade(direction: 'in' | 'out', durationSec: number) {
    this.fades.push([this.url ?? '', direction, durationSec]);
    this.gain = direction === 'in' ? 1 : 0.0001;
  }
  onError(listener: () => void) {
    this.errorListener = listener;
  }
  advance(sec: number) {
    if (!this.playing) return;
    this.pos += sec;
    if (this.mediaDuration !== undefined && this.pos >= this.mediaDuration) {
      this.pos = this.mediaDuration;
      this.isEnded = true;
      this.playing = false;
    }
  }
}

function entry(
  i: number,
  provider: ProviderId,
  options: Partial<PlanEntry> & { url?: string | null } = {},
): PlanEntry {
  const { url, ...rest } = options;
  return {
    track: {
      id: `t${i}`,
      provider,
      uri: `u${i}`,
      title: `Tema ${i}`,
      artists: ['A'],
      durationSec: 200,
      styles: [],
      ...(url === null ? {} : { streamUrl: url ?? `https://audio/${i}` }),
    },
    startSec: 0,
    cueInSec: 0,
    cueOutSec: 200,
    effectiveBpm: 120,
    tempoFactor: 1,
    targetBpm: 120,
    deviationPct: 0,
    segmentIndex: 0,
    pinned: false,
    ...rest,
  };
}

function planOf(entries: PlanEntry[], crossfadeSec: number): MixPlan {
  return {
    durationSec: 600,
    infinite: false,
    crossfadeSec,
    entries,
    segments: [],
    warnings: [],
    relaxations: [],
    seed: 1,
  };
}

async function setup(plan: MixPlan) {
  const decks: FakeDeck[] = [];
  const states: PlayerState[] = [];
  const player = new MixPlayer(
    () => {
      const d = new FakeDeck();
      decks.push(d);
      return d;
    },
    { every: () => () => {} },
    (s) => states.push(s),
  );
  player.load(plan);
  /** Lets pending promise callbacks (deck.play resolutions) run. */
  const flush = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  /** Advances time in 0.1 s steps, recording which URLs sound at each step. */
  const run = async (seconds: number, onStep?: (sounding: string[]) => void) => {
    for (let step = 0; step < Math.round(seconds * 10); step++) {
      for (const d of decks) d.advance(0.1);
      player.tick();
      await flush();
      onStep?.(decks.filter((d) => d.playing && d.url).map((d) => d.url as string));
    }
  };
  return { player, decks, states, run, flush };
}

describe('MixPlayer', () => {
  it('crossfades consecutive tracks and ends after the last fade', async () => {
    const { player, decks, states, run, flush } = await setup(
      planOf([entry(0, 'audius'), entry(1, 'local'), entry(2, 'audius')], 8),
    );
    await player.play();
    await flush();
    let maxTogether = 0;
    let overlapSteps = 0;
    await run(600, (sounding) => {
      maxTogether = Math.max(maxTogether, sounding.length);
      if (sounding.length === 2) overlapSteps++;
    });
    expect(maxTogether).toBe(2);
    expect(overlapSteps * 0.1).toBeGreaterThan(14);
    expect(overlapSteps * 0.1).toBeLessThan(17);
    const fadeIns = decks.flatMap((d) => d.fades).filter(([, dir]) => dir === 'in');
    expect(fadeIns.map(([url, , s]) => [url, s]).sort()).toEqual([
      ['https://audio/1', 8],
      ['https://audio/2', 8],
    ]);
    expect(states.at(-1)?.status).toBe('ended');
  });

  it('never overlaps a track whose provider forbids it', async () => {
    const { player, run, flush } = await setup(
      planOf([entry(0, 'audius'), entry(1, 'spotify'), entry(2, 'audius')], 8),
    );
    await player.play();
    await flush();
    let maxTogether = 0;
    await run(620, (sounding) => (maxTogether = Math.max(maxTogether, sounding.length)));
    expect(maxTogether).toBe(1);
  });

  it('skips entries without audio and says so when none has any', async () => {
    const withGap = await setup(
      planOf([entry(0, 'synthetic', { url: null }), entry(1, 'audius')], 0),
    );
    await withGap.player.play();
    await withGap.flush();
    expect(withGap.decks[0]?.url).toBe('https://audio/1');
    expect(withGap.player.snapshot.index).toBe(1);

    const none = await setup(planOf([entry(0, 'synthetic', { url: null })], 0));
    await none.player.play();
    expect(none.states.at(-1)).toMatchObject({
      status: 'ended',
      notice: 'Ninguna pista de la sesión tiene audio.',
    });
  });

  it('skips on demand with a short fade', async () => {
    const { player, decks, run, flush } = await setup(
      planOf([entry(0, 'audius'), entry(1, 'audius')], 8),
    );
    await player.play();
    await flush();
    await run(50);
    player.skip();
    await flush();
    expect(decks.flatMap((d) => d.fades).map(([url, dir, s]) => [url, dir, s])).toEqual([
      ['https://audio/0', 'out', 2],
      ['https://audio/1', 'in', 2],
    ]);
    expect(player.snapshot.index).toBe(1);
  });

  it('pauses and resumes without moving on', async () => {
    const { player, decks, run, flush } = await setup(
      planOf([entry(0, 'audius'), entry(1, 'audius')], 0),
    );
    await player.play();
    await flush();
    await run(10);
    player.pause();
    await run(500);
    expect(decks[0]?.pos).toBeCloseTo(10, 5);
    expect(player.snapshot.status).toBe('paused');
    await player.play();
    await run(1);
    expect(player.snapshot.status).toBe('playing');
    expect(decks[0]?.pos).toBeCloseTo(11, 5);
  });

  it('follows the real media length and honours trims', async () => {
    const { player, decks, run, flush } = await setup(
      planOf([entry(0, 'audius'), entry(1, 'audius', { cueOutSec: 150 }), entry(2, 'audius')], 0),
    );
    await player.play();
    await flush();
    (decks[0] as FakeDeck).mediaDuration = 190;
    await run(190.5);
    expect(player.snapshot.index).toBe(1);
    await run(150.5);
    expect(player.snapshot.index).toBe(2);
  });

  it('moves on when a track fails to play', async () => {
    const { player, decks, states, flush } = await setup(
      planOf([entry(0, 'audius'), entry(1, 'audius')], 0),
    );
    for (const d of decks) d.fails.add('https://audio/0');
    await player.play();
    await flush();
    expect(states.some((s) => s.notice === 'No se pudo reproducir «Tema 0»; se salta.')).toBe(true);
    expect(player.snapshot.index).toBe(1);
    expect(decks.some((d) => d.url === 'https://audio/1' && d.playing)).toBe(true);
  });

  it('follows a replanned session without interrupting the current track', async () => {
    const { player, decks, run, flush } = await setup(
      planOf([entry(0, 'audius'), entry(1, 'audius'), entry(2, 'audius')], 0),
    );
    await player.play();
    await flush();
    await run(50);
    player.update(planOf([entry(0, 'audius'), entry(5, 'audius'), entry(6, 'audius')], 0));
    expect(decks[0]?.url).toBe('https://audio/0');
    expect(decks[0]?.pos).toBeCloseTo(50, 5);
    await run(151);
    expect(player.snapshot.index).toBe(1);
    expect(decks.some((d) => d.url === 'https://audio/5' && d.playing)).toBe(true);
  });

  it('reloads when the replanned session changed the current track', async () => {
    const { player, run, flush, states } = await setup(
      planOf([entry(0, 'audius'), entry(1, 'audius')], 0),
    );
    await player.play();
    await flush();
    await run(10);
    player.update(planOf([entry(7, 'audius'), entry(1, 'audius')], 0));
    expect(states.at(-1)?.status).toBe('idle');
  });
});
