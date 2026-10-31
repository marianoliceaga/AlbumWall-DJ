import { describe, expect, it } from 'vitest';
import type { MixPlan, PlanEntry, ProviderId } from '@batidj/core';
import { MixPlayer, type BeatSource, type Deck, type PlayerState } from '../src/player/engine';

class FakeDeck implements Deck {
  url: string | undefined;
  pos = 0;
  playing = false;
  gain = 1;
  mediaDuration: number | undefined;
  isEnded = false;
  fails = new Set<string>();
  /** Like a real media element, also report a failed load through the error event. */
  errorEvents = false;
  rateValue = 1;
  /** Seconds that pass after play() or a seek before the media really moves (decoder latency). */
  latencySec = 0;
  private waiting = 0;
  readonly rates: number[] = [];
  seeks = 0;
  readonly fades: [string, 'in' | 'out', number][] = [];
  private errorListener: (() => void) | undefined;

  load(url: string) {
    this.url = url;
    this.pos = 0;
    this.isEnded = false;
  }
  async play(atSec: number) {
    if (this.url && this.fails.has(this.url)) {
      if (this.errorEvents) this.errorListener?.();
      throw new Error('cannot play');
    }
    this.pos = atSec;
    this.playing = true;
    this.waiting = this.latencySec;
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
  setRate(rate: number) {
    this.rateValue = rate;
    this.rates.push(rate);
  }
  rate() {
    return this.rateValue;
  }
  seek(atSec: number) {
    this.pos = atSec;
    this.seeks++;
    this.waiting = this.latencySec;
  }
  onError(listener: () => void) {
    this.errorListener = listener;
  }
  advance(sec: number) {
    if (!this.playing) return;
    if (this.waiting > 0) {
      this.waiting -= sec;
      return;
    }
    this.pos += sec * this.rateValue;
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

async function setup(plan: MixPlan, beats?: BeatSource, latencySec = 0) {
  const decks: FakeDeck[] = [];
  const states: PlayerState[] = [];
  const player = new MixPlayer(
    () => {
      const d = new FakeDeck();
      d.latencySec = latencySec;
      decks.push(d);
      return d;
    },
    { every: () => () => {} },
    (s) => states.push(s),
    beats,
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

/** Grids known in advance: each track's own tempo, with its first beat at `offsetSec`. */
function knownGrids(bpms: Record<string, { bpm: number; offsetSec: number }>): BeatSource & {
  prepared: string[];
} {
  const prepared: string[] = [];
  return {
    prepared,
    prepare: (item) => void prepared.push(item.entry.track.id),
    grid: (item) => {
      const known = bpms[item.entry.track.id];
      return known
        ? {
            bpm: known.bpm,
            beatSec: known.offsetSec,
            fromSec: 0,
            toSec: item.entry.track.durationSec,
          }
        : undefined;
    },
  };
}

/** Distance, in seconds, between the beats of two decks playing tracks with the given grids. */
function beatOffset(
  out: FakeDeck,
  outGrid: { bpm: number; offsetSec: number },
  inc: FakeDeck,
  inGrid: { bpm: number; offsetSec: number },
): number {
  const outPhase = (out.pos - outGrid.offsetSec) / (60 / outGrid.bpm);
  const inPhase = (inc.pos - inGrid.offsetSec) / (60 / inGrid.bpm);
  const d = inPhase - outPhase;
  return Math.abs(d - Math.round(d)) * (60 / outGrid.bpm);
}

describe('MixPlayer beat matching', () => {
  const grids = { t0: { bpm: 128, offsetSec: 0.21 }, t1: { bpm: 125, offsetSec: 0.37 } };

  it('prepares the current and the next entry', async () => {
    const beats = knownGrids(grids);
    const { player, flush } = await setup(planOf([entry(0, 'local'), entry(1, 'local')], 8), beats);
    await player.play();
    await flush();
    expect(beats.prepared).toEqual(['t0', 't1']);
  });

  it('starts the incoming track on the beat at the outgoing tempo, then eases back', async () => {
    const { player, decks, states, run, flush } = await setup(
      planOf([entry(0, 'local'), entry(1, 'local')], 8),
      knownGrids(grids),
    );
    await player.play();
    await flush();
    const [a, b] = decks as [FakeDeck, FakeDeck];
    let worst = 0;
    let fadeSteps = 0;
    await run(215, () => {
      if (a.playing && b.playing) {
        fadeSteps++;
        worst = Math.max(worst, beatOffset(a, grids.t0, b, grids.t1));
      }
    });
    expect(fadeSteps).toBeGreaterThan(60);
    expect(worst).toBeLessThan(0.005);
    expect(b.rates[0]).toBeCloseTo(128 / 125, 6);
    expect(states.some((s) => s.beatMatched && s.tempoPct === 2.4)).toBe(true);
    // After the fade the new track slows back to its own tempo.
    expect(b.rateValue).toBe(1);
    expect(states.at(-1)).toMatchObject({ beatMatched: false, tempoPct: 0 });
  });

  it.each([0.23, 0.45])(
    'catches up with a slow start (%s s) by jumping while still quiet',
    async (latency) => {
      const { player, decks, run, flush } = await setup(
        planOf([entry(0, 'local'), entry(1, 'local')], 8),
        knownGrids(grids),
        latency,
      );
      await player.play();
      await flush();
      const [a, b] = decks as [FakeDeck, FakeDeck];
      const offsets: number[] = [];
      let together = 0;
      await run(200, () => {
        if (!a.playing || !b.playing) return;
        // Judged once the new track is audible: after the quiet first part of the fade.
        if (++together > 20) offsets.push(beatOffset(a, grids.t0, b, grids.t1));
      });
      expect(offsets.length).toBeGreaterThan(40);
      expect(b.seeks).toBeGreaterThan(0);
      expect(b.seeks).toBeLessThanOrEqual(3);
      expect(Math.max(...offsets)).toBeLessThan(0.02);
    },
  );

  it('plays half-time tracks against double-time ones', async () => {
    const dnb = { t0: { bpm: 174, offsetSec: 0.1 }, t1: { bpm: 86, offsetSec: 0.2 } };
    const { player, decks, run, flush } = await setup(
      planOf([entry(0, 'local'), entry(1, 'local')], 8),
      knownGrids(dnb),
    );
    await player.play();
    await flush();
    const [a, b] = decks as [FakeDeck, FakeDeck];
    let worst = 0;
    await run(196, () => {
      if (a.playing && b.playing)
        worst = Math.max(worst, beatOffset(a, dnb.t0, b, { bpm: 172, offsetSec: 0.2 }));
    });
    expect(b.rates[0]).toBeCloseTo(174 / 172, 6);
    expect(worst).toBeLessThan(0.005);
  });

  it('leaves the tempo alone when the gap is too big, sync is off or grids are missing', async () => {
    const far = await setup(
      planOf([entry(0, 'local'), entry(1, 'local')], 8),
      knownGrids({ t0: { bpm: 128, offsetSec: 0 }, t1: { bpm: 110, offsetSec: 0 } }),
    );
    await far.player.play();
    await far.flush();
    await far.run(200);
    expect(far.decks.every((d) => d.rates.every((r) => r === 1))).toBe(true);

    const off = await setup(planOf([entry(0, 'local'), entry(1, 'local')], 8), knownGrids(grids));
    off.player.setBeatSync(false);
    await off.player.play();
    await off.flush();
    await off.run(200);
    expect(off.decks.every((d) => d.rates.every((r) => r === 1))).toBe(true);

    const missing = await setup(
      planOf([entry(0, 'local'), entry(1, 'local')], 8),
      knownGrids({ t0: grids.t0 }),
    );
    await missing.player.play();
    await missing.flush();
    await missing.run(200);
    expect(missing.states.some((s) => s.beatMatched)).toBe(false);
  });
});

describe('MixPlayer mix points', () => {
  /** Tracks of 200 s that sound from 5 s and fade out after 180 s. */
  const cues: BeatSource = {
    prepare: () => {},
    grid: () => undefined,
    cues: () => ({ inSec: 5, outSec: 180 }),
  };

  it('ends the crossfade where the outgoing track stops being audible', async () => {
    const { player, decks, run, flush } = await setup(
      planOf([entry(0, 'local'), entry(1, 'local')], 8),
      cues,
    );
    await player.play();
    await flush();
    const [a, b] = decks as [FakeDeck, FakeDeck];
    // Starts past the leading silence.
    expect(a.pos).toBe(5);
    let handOverAt: number | undefined;
    let overlapEndAt: number | undefined;
    await run(200, () => {
      if (handOverAt === undefined && b.playing) handOverAt = a.pos;
      if (handOverAt !== undefined && overlapEndAt === undefined && !a.playing)
        overlapEndAt = b.pos;
    });
    // The 8 s fade runs from 172 s to 180 s of the outgoing track, not into its fade-out (192–200 s).
    expect(handOverAt).toBeCloseTo(172, 0);
    expect(overlapEndAt).toBeCloseTo(5 + 8, 0);
    expect(decks.flatMap((d) => d.fades).map(([url, dir, s]) => [url, dir, s])).toEqual([
      ['https://audio/0', 'out', 8],
      ['https://audio/1', 'in', 8],
    ]);
  });

  it('follows the plan when nothing is known about the audio', async () => {
    const { player, decks, run, flush } = await setup(
      planOf([entry(0, 'local'), entry(1, 'local')], 8),
      { prepare: () => {}, grid: () => undefined },
    );
    await player.play();
    await flush();
    const [a, b] = decks as [FakeDeck, FakeDeck];
    expect(a.pos).toBe(0);
    let handOverAt: number | undefined;
    await run(200, () => {
      if (handOverAt === undefined && b.playing) handOverAt = a.pos;
    });
    expect(handOverAt).toBeCloseTo(192, 0);
  });
});

describe('MixPlayer replacements', () => {
  /** Replaces the entry at the asked index with track `with`, keeping the others. */
  function replacer(base: PlanEntry[], ids: number[]) {
    const calls: number[] = [];
    let n = 0;
    const replace = (index: number): MixPlan | undefined => {
      calls.push(index);
      const id = ids[n++];
      if (id === undefined) return undefined;
      const entries = base.map((e, i) => (i === index ? entry(id, 'local') : e));
      base.splice(0, base.length, ...entries);
      return planOf(entries, 8);
    };
    return { replace, calls };
  }

  it('plays a replacement in the slot of a track that fails, fading in during the crossfade', async () => {
    const entries = [entry(0, 'audius'), entry(1, 'audius'), entry(2, 'local')];
    const { player, decks, states, run, flush } = await setup(planOf([...entries], 8));
    for (const d of decks) d.fails.add('https://audio/1');
    const { replace, calls } = replacer(entries, [7]);
    player.setReplacer(replace);
    await player.play();
    await flush();
    let together = 0;
    await run(200, (sounding) => {
      if (sounding.includes('https://audio/0') && sounding.includes('https://audio/7')) together++;
    });
    expect(calls).toEqual([1]);
    expect(player.snapshot.index).toBe(1);
    expect(
      states.some(
        (s) => s.notice === 'No se pudo reproducir «Tema 1»; en su lugar suena «Tema 7».',
      ),
    ).toBe(true);
    // Still a crossfade: the replacement fades in while the first track fades out.
    expect(together).toBeGreaterThan(50);
    expect(
      decks.flatMap((d) => d.fades).some(([url, dir]) => url === 'https://audio/7' && dir === 'in'),
    ).toBe(true);
  });

  it('replaces the first track too', async () => {
    const entries = [entry(0, 'audius'), entry(1, 'audius')];
    const { player, decks, flush } = await setup(planOf([...entries], 8));
    for (const d of decks) d.fails.add('https://audio/0');
    player.setReplacer(replacer(entries, [5]).replace);
    await player.play();
    await flush();
    expect(player.snapshot.index).toBe(0);
    expect(decks.some((d) => d.url === 'https://audio/5' && d.playing && d.gain === 1)).toBe(true);
  });

  it('skips the slot when there is no replacement or replacements keep failing', async () => {
    const none = await setup(planOf([entry(0, 'audius'), entry(1, 'audius')], 0));
    for (const d of none.decks) d.fails.add('https://audio/0');
    none.player.setReplacer(() => undefined);
    await none.player.play();
    await none.flush();
    expect(none.states.some((s) => s.notice === 'No se pudo reproducir «Tema 0»; se salta.')).toBe(
      true,
    );
    expect(none.player.snapshot.index).toBe(1);

    const entries = [entry(0, 'audius'), entry(1, 'audius')];
    const failing = await setup(planOf([...entries], 0));
    for (const d of failing.decks)
      ['https://audio/0', 'https://audio/5', 'https://audio/6', 'https://audio/7'].forEach((u) =>
        d.fails.add(u),
      );
    const { replace, calls } = replacer(entries, [5, 6, 7, 8]);
    failing.player.setReplacer(replace);
    await failing.player.play();
    await failing.flush();
    expect(calls).toEqual([0, 0, 0]);
    expect(failing.player.snapshot.index).toBe(1);
    expect(failing.decks.some((d) => d.url === 'https://audio/1' && d.playing)).toBe(true);
  });

  it('replaces the next track ahead of time when its audio could not be fetched', async () => {
    const entries = [entry(0, 'audius'), entry(1, 'audius'), entry(2, 'local')];
    const beats: BeatSource = {
      prepare: () => {},
      grid: () => undefined,
      unplayable: (item) => item.entry.track.id === 't1',
    };
    const { player, decks, states, run, flush } = await setup(planOf([...entries], 8), beats);
    const { replace, calls } = replacer(entries, [9]);
    player.setReplacer(replace);
    await player.play();
    await flush();
    await run(1);
    expect(calls).toEqual([1]);
    expect(
      states.some((s) => s.notice === '«Tema 1» no se puede reproducir; se cambia por «Tema 9».'),
    ).toBe(true);
    // The first track keeps playing and the transition goes into the replacement as planned.
    expect(decks[0]?.url).toBe('https://audio/0');
    await run(200);
    expect(decks.flatMap((d) => d.fades).map(([url, dir, s]) => [url, dir, s])).toContainEqual([
      'https://audio/9',
      'in',
      8,
    ]);
  });
});

describe('MixPlayer failure reports', () => {
  it('counts a failure reported twice (error event and rejected play) once', async () => {
    const entries = [entry(0, 'audius'), entry(1, 'audius'), entry(2, 'audius')];
    const { player, decks, states, flush } = await setup(planOf([...entries], 0));
    for (const d of decks) {
      d.errorEvents = true;
      d.fails.add('https://audio/0');
    }
    const asked: number[] = [];
    player.setReplacer((index) => {
      asked.push(index);
      return planOf(
        entries.map((e, i) => (i === index ? entry(5, 'local') : e)),
        0,
      );
    });
    await player.play();
    await flush();
    expect(asked).toEqual([0]);
    expect(player.snapshot.index).toBe(0);
    expect(decks.some((d) => d.url === 'https://audio/5' && d.playing)).toBe(true);
    expect(states.filter((s) => s.notice).map((s) => s.notice)).toEqual([
      'No se pudo reproducir «Tema 0»; en su lugar suena «Tema 5».',
    ]);
  });

  it('skips one track, not two, when a doubly reported failure has no replacement', async () => {
    const { player, decks, flush } = await setup(
      planOf([entry(0, 'audius'), entry(1, 'audius'), entry(2, 'audius')], 0),
    );
    for (const d of decks) {
      d.errorEvents = true;
      d.fails.add('https://audio/0');
    }
    await player.play();
    await flush();
    expect(player.snapshot.index).toBe(1);
    expect(decks.some((d) => d.url === 'https://audio/1' && d.playing)).toBe(true);
  });
});
