import { describe, expect, it } from 'vitest';
import type { MixPoints } from '@batidj/analysis';
import type { MixPlan, PlanEntry, ProviderId } from '@batidj/core';
import {
  levelGain,
  MixPlayer,
  type BeatSource,
  type Deck,
  type Effects,
  type PlayerState,
} from '../src/player/engine';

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
  /** Scheduled gain moves: [url, target, seconds, delay, curve]. */
  readonly ramps: [string, number, number, number, string][] = [];
  /** Low EQ changes: [url, on, delay]. */
  readonly lowCuts: [string, boolean, number][] = [];
  lowCut = false;
  /** High-pass moves: [url, hz, seconds, delay]. */
  readonly highPasses: [string, number, number, number][] = [];
  /** Leveling moves: [url, gain, ramp seconds]. */
  readonly levels: [string, number, number][] = [];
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
  ramp(to: number, durationSec: number, delaySec: number, curve: string) {
    this.ramps.push([this.url ?? '', to, durationSec, delaySec, curve]);
    this.gain = to;
  }
  setLowCut(on: boolean, delaySec: number) {
    this.lowCuts.push([this.url ?? '', on, delaySec]);
    this.lowCut = on;
  }
  sweepHighPass(hz: number, durationSec: number, delaySec: number) {
    this.highPasses.push([this.url ?? '', hz, durationSec, delaySec]);
  }
  setLevel(gain: number, rampSec: number) {
    this.levels.push([this.url ?? '', gain, rampSec]);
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

async function setup(plan: MixPlan, beats?: BeatSource, latencySec = 0, effects?: Effects) {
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
    effects,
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
  it('fades into each track (the default transition) and ends after the last one', async () => {
    const { player, decks, states, run, flush } = await setup(
      planOf([entry(0, 'audius'), entry(1, 'local'), entry(2, 'audius')], 8),
    );
    await player.play();
    await flush();
    let overlapSteps = 0;
    await run(600, (sounding) => {
      if (sounding.length === 2) overlapSteps++;
    });
    const ramps = decks
      .flatMap((d) => d.ramps)
      .map(([url, to, sec, , curve]) => [url, to, sec, curve])
      .sort((x, y) => String(x).localeCompare(String(y)));
    // Each outgoing track drops and fades over the 8 s crossfade; the next one comes in at full
    // volume three quarters of the way through, so they only overlap for the last 2 s.
    expect(ramps).toEqual([
      ['https://audio/0', 0, 8, 'fade-out'],
      ['https://audio/1', 0, 8, 'fade-out'],
      ['https://audio/1', 1, 0.02, 'linear'],
      ['https://audio/2', 1, 0.02, 'linear'],
    ]);
    expect(overlapSteps * 0.1).toBeGreaterThan(3.5);
    expect(overlapSteps * 0.1).toBeLessThan(4.5);
    expect(states.some((s) => s.nextTransition === 'fade')).toBe(true);
    expect(states.some((s) => s.transition === 'fade')).toBe(true);
    expect(states.at(-1)).toMatchObject({ status: 'ended', transition: undefined });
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
    cues: () => ({ inSec: 5, outSec: 180, loudSec: 20, endSec: 195 }),
  };

  it('ends the transition where the outgoing track stops being audible', async () => {
    const { player, decks, run, flush } = await setup(
      planOf([entry(0, 'local'), entry(1, 'local')], 8),
      cues,
    );
    await player.play();
    await flush();
    const [a, b] = decks as [FakeDeck, FakeDeck];
    // Starts past the leading silence.
    expect(a.pos).toBe(5);
    let fadeAt: number | undefined;
    let beganAt: number | undefined;
    let releasedAt: number | undefined;
    let inAtEntry: number | undefined;
    await run(200, () => {
      const ramp = a.ramps[0];
      if (fadeAt === undefined && ramp) fadeAt = a.pos + (ramp[3] ?? 0);
      if (beganAt === undefined && b.playing) beganAt = a.pos;
      if (inAtEntry === undefined && b.gain === 1 && b.playing) inAtEntry = b.pos;
      if (beganAt !== undefined && releasedAt === undefined && !a.playing) releasedAt = b.pos;
    });
    // The 8 s fade runs from 172 s to 180 s of the outgoing track, not into its fade-out (192–200 s).
    expect(fadeAt).toBeCloseTo(172, 1);
    // The next track starts silently 1.5 s early, to sound from its audible start (5 s) at 178 s.
    expect(beganAt).toBeCloseTo(176.5, 0);
    expect(inAtEntry).toBeCloseTo(5, 0);
    expect(releasedAt).toBeCloseTo(7, 0);
  });

  it('fades on the plan when nothing is known about the audio', async () => {
    const { player, decks, run, flush } = await setup(
      planOf([entry(0, 'local'), entry(1, 'local')], 8),
      { prepare: () => {}, grid: () => undefined },
    );
    await player.play();
    await flush();
    const [a, b] = decks as [FakeDeck, FakeDeck];
    expect(a.pos).toBe(0);
    let fadeAt: number | undefined;
    let beganAt: number | undefined;
    await run(200, () => {
      const ramp = a.ramps[0];
      if (fadeAt === undefined && ramp) fadeAt = a.pos + (ramp[3] ?? 0);
      if (beganAt === undefined && b.playing) beganAt = a.pos;
    });
    expect(fadeAt).toBeCloseTo(192, 1);
    expect(beganAt).toBeCloseTo(198, 0);
  });
});

/** An entry whose track has these styles. */
function styled(e: PlanEntry, styles: string[]): PlanEntry {
  return { ...e, track: { ...e.track, styles } };
}

/** Grids from knownGrids plus mix points per track id. */
function analyzed(
  bpms: Record<string, { bpm: number; offsetSec: number }>,
  points: Record<string, MixPoints>,
): BeatSource {
  return { ...knownGrids(bpms), cues: (item) => points[item.entry.track.id] };
}

/** First scheduled move to `to` on a deck, as [deck position when it lands, ramp]. */
function landing(deck: FakeDeck, at: number[], to: number): number | undefined {
  const i = deck.ramps.findIndex((r) => r[1] === to);
  return i < 0 ? undefined : at[i];
}

describe('MixPlayer transitions', () => {
  const house = { t0: { bpm: 128, offsetSec: 0.21 }, t1: { bpm: 125, offsetSec: 0.37 } };

  it('swaps basslines between house tracks, on the beat', async () => {
    const { player, decks, states, run, flush } = await setup(
      planOf([styled(entry(0, 'local'), ['house']), styled(entry(1, 'local'), ['deep house'])], 8),
      knownGrids(house),
    );
    await player.play();
    await flush();
    const [a, b] = decks as [FakeDeck, FakeDeck];
    let worst = 0;
    let together = 0;
    let swappedAt: number | undefined;
    await run(215, () => {
      if (a.playing && b.playing) {
        together++;
        worst = Math.max(worst, beatOffset(a, house.t0, b, house.t1));
      }
      if (swappedAt === undefined && a.lowCut) swappedAt = a.pos;
    });
    const beat = 60 / 128;
    const x = 0.21 + Math.floor((200 - 0.21) / beat) * beat;
    // 80 beats from start to end, the incoming bass cut until the swap 32 beats before the end.
    expect(together * 0.1).toBeCloseTo(80 * beat, 0);
    expect(worst).toBeLessThan(0.005);
    expect(b.lowCuts.map(([, on]) => on)).toEqual([true, false]);
    expect((swappedAt ?? 0) + (a.lowCuts.find(([, on]) => on)?.[2] ?? 0) * 1).toBeCloseTo(
      x - 32 * beat,
      1,
    );
    expect(states.some((s) => s.nextTransition === 'bass-swap')).toBe(true);
    expect(states.some((s) => s.transition === 'bass-swap' && s.beatMatched)).toBe(true);
    expect(b.lowCut).toBe(false);
    expect(b.rateValue).toBe(1);
  });

  it('beatmixes other genres for one phrase', async () => {
    const { player, states, run, flush } = await setup(
      planOf([styled(entry(0, 'local'), ['pop']), styled(entry(1, 'local'), ['pop'])], 8),
      knownGrids(house),
    );
    await player.play();
    await flush();
    await run(215);
    expect(states.some((s) => s.transition === 'phrase' && s.beatMatched)).toBe(true);
  });

  it.each([0, 0.2])(
    'cuts on the beat between songs whose tempos differ (start latency %s s)',
    async (latency) => {
      const grids = { t0: { bpm: 128, offsetSec: 0.21 }, t1: { bpm: 100, offsetSec: 0.1 } };
      const points = {
        t0: { inSec: 0, loudSec: 0, outSec: 190, endSec: 199 },
        t1: { inSec: 0, loudSec: 0.5, outSec: 190, endSec: 199 },
      };
      const { player, decks, states, run, flush } = await setup(
        planOf(
          [styled(entry(0, 'local'), ['reggaeton']), styled(entry(1, 'local'), ['cumbia'])],
          8,
        ),
        analyzed(grids, points),
        latency,
      );
      await player.play();
      await flush();
      const [a, b] = decks as [FakeDeck, FakeDeck];
      const beat = 60 / 128;
      const x = 0.21 + Math.floor((190 - 0.21) / beat) * beat;
      const aAt: number[] = [];
      let inAtX: number | undefined;
      await run(200, () => {
        while (aAt.length < a.ramps.length) aAt.push(a.pos + (a.ramps[aAt.length]?.[3] ?? 0));
        // Where the incoming track is when the outgoing one reaches x (both move at rate 1).
        if (inAtX === undefined && a.pos >= x) inAtX = b.pos - (a.pos - x);
      });
      // The outgoing track goes, and the next one comes in, on the outgoing beat at x...
      expect(landing(a, aAt, 0)).toBeCloseTo(x, 2);
      expect(b.ramps.find((r) => r[1] === 1)).toBeDefined();
      // ...on its own beat nearest to where it gets loud (0.7 s), whatever its start latency.
      expect(inAtX).toBeCloseTo(0.7, 1);
      expect(states.some((s) => s.transition === 'cut')).toBe(true);
      expect(b.rates.every((r) => r === 1)).toBe(true);
    },
  );

  it('plays a clean ending to its last beat and starts the next track with a bang', async () => {
    const grids = { t0: { bpm: 120, offsetSec: 0 }, t1: { bpm: 90, offsetSec: 0 } };
    const points = {
      t0: { inSec: 0, loudSec: 0, outSec: 195.2, endSec: 196.1 },
      t1: { inSec: 1, loudSec: 4, outSec: 190, endSec: 199 },
    };
    const { player, decks, states, run, flush } = await setup(
      planOf([entry(0, 'local'), entry(1, 'local')], 8),
      analyzed(grids, points),
    );
    await player.play();
    await flush();
    const [a, b] = decks as [FakeDeck, FakeDeck];
    const bAt: number[] = [];
    let releasedAt: number | undefined;
    await run(200, () => {
      while (bAt.length < b.ramps.length) bAt.push(b.pos + (b.ramps[bAt.length]?.[3] ?? 0));
      if (releasedAt === undefined && b.playing && !a.playing) releasedAt = b.pos;
    });
    expect(states.some((s) => s.transition === 'end-to-end')).toBe(true);
    // The outgoing track sounds until 196.1 s: the next one comes in on the following beat (196.5 s),
    // at its first loud beat (4 s), skipping its quiet intro.
    expect(landing(b, bAt, 1)).toBeCloseTo(4, 1);
    expect(releasedAt).toBeCloseTo(4, 0);
  });

  it('brings the next track in at once when skipping while it is still silent', async () => {
    const { player, decks, run, flush } = await setup(
      planOf([styled(entry(0, 'local'), ['techno']), styled(entry(1, 'local'), ['techno'])], 8),
      knownGrids(house),
    );
    await player.play();
    await flush();
    const [a, b] = decks as [FakeDeck, FakeDeck];
    await run(165);
    expect(b.playing && b.gain === 0).toBe(true);
    player.skip();
    expect(player.snapshot.index).toBe(1);
    expect(b.fades.map(([, dir, sec]) => [dir, sec])).toEqual([['in', 2]]);
    expect(a.fades.map(([, dir, sec]) => [dir, sec])).toEqual([['out', 2]]);
    expect(b.lowCut).toBe(false);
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

  it('plays a replacement in the slot of a track that fails, fading in during the transition', async () => {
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
    // The replacement fades in over what was left of the transition (2 s) while the first track
    // fades out.
    expect(together).toBeGreaterThan(15);
    const fades = decks.flatMap((d) => d.fades).map(([url, dir]) => [url, dir]);
    expect(fades).toContainEqual(['https://audio/7', 'in']);
    expect(fades).toContainEqual(['https://audio/0', 'out']);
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
    expect(decks.flatMap((d) => d.ramps).map(([url, to]) => [url, to])).toContainEqual([
      'https://audio/9',
      1,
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

describe('MixPlayer leveling', () => {
  /** Loudness per track id; `late` ones are only known after `known` is set. */
  function loudness(values: Record<string, number>) {
    const state = { known: true, late: new Set<string>() };
    const source: BeatSource = {
      prepare: () => {},
      grid: () => undefined,
      loudness: (item) => {
        const id = item.entry.track.id;
        return state.late.has(id) && !state.known ? undefined : values[id];
      },
    };
    return { source, state };
  }

  it('levels each track to −14 LUFS, turning quiet ones up by 6 dB at most', () => {
    expect(20 * Math.log10(levelGain(-8))).toBeCloseTo(-6, 9);
    expect(20 * Math.log10(levelGain(-17))).toBeCloseTo(3, 9);
    expect(20 * Math.log10(levelGain(-30))).toBeCloseTo(6, 9);
  });

  it('starts every track at its level, and leaves unknown ones as they are', async () => {
    const { source } = loudness({ t0: -8, t1: -20 });
    const { player, decks, run, flush } = await setup(
      planOf([entry(0, 'local'), entry(1, 'local'), entry(2, 'local')], 8),
      source,
    );
    await player.play();
    await flush();
    await run(600);
    const starts = decks
      .flatMap((d) => d.levels)
      .filter(([, , ramp]) => ramp === 0)
      .map(([url, gain]) => [url, Math.round(20 * Math.log10(gain) * 10) / 10]);
    expect(starts).toEqual(
      expect.arrayContaining([
        ['https://audio/0', -6],
        ['https://audio/1', 6],
        ['https://audio/2', 0],
      ]),
    );
  });

  it('eases to a level that arrives late, and back to unity when switched off', async () => {
    const { source, state } = loudness({ t0: -11 });
    state.known = false;
    state.late.add('t0');
    const { player, decks, run, flush } = await setup(
      planOf([entry(0, 'local'), entry(1, 'local')], 8),
      source,
    );
    await player.play();
    await flush();
    await run(1);
    const deck = decks[0] as FakeDeck;
    expect(deck.levels).toEqual([['https://audio/0', 1, 0]]);
    state.known = true;
    await run(0.2);
    expect(deck.levels.at(-1)?.[2]).toBe(2);
    expect(20 * Math.log10(deck.levels.at(-1)?.[1] ?? 0)).toBeCloseTo(-3, 9);
    player.setNormalize(false);
    expect(deck.levels.at(-1)).toEqual(['https://audio/0', 1, 2]);
    await run(1);
    expect(deck.levels).toHaveLength(3);
  });
});

/** Effects that only record what they were asked: [what, seconds, delay]. */
function fakeEffects() {
  const calls: [string, number, number][] = [];
  const effects: Effects = {
    riser: (sec, delay) => void calls.push(['riser', sec, delay]),
    cancel: () => void calls.push(['cancel', 0, 0]),
  };
  return { effects, calls };
}

describe('MixPlayer drops', () => {
  const grids = { t0: { bpm: 128, offsetSec: 0.21 }, t1: { bpm: 100, offsetSec: 0.1 } };
  const points = {
    t0: { inSec: 0, loudSec: 0, outSec: 195, endSec: 199 },
    t1: { inSec: 0, loudSec: 4.1, outSec: 195, endSec: 199 },
  };
  const beat = 60 / 128;

  /** Records, per deck, the deck position at which each scheduled change lands. */
  function landings(deck: FakeDeck) {
    const ramps: [number, number][] = [];
    const filters: [number, number][] = [];
    return {
      ramps,
      filters,
      step: () => {
        while (ramps.length < deck.ramps.length) {
          const r = deck.ramps[ramps.length] as FakeDeck['ramps'][number];
          ramps.push([deck.pos + r[3] * deck.rateValue, r[1]]);
        }
        while (filters.length < deck.highPasses.length) {
          const h = deck.highPasses[filters.length] as FakeDeck['highPasses'][number];
          filters.push([deck.pos + h[3] * deck.rateValue, h[1]]);
        }
      },
    };
  }

  it('builds up for 8 bars from the next beat, then drops the next track in where it gets loud', async () => {
    const { effects, calls } = fakeEffects();
    const { player, decks, states, run, flush } = await setup(
      planOf([entry(0, 'local'), entry(1, 'local')], 8),
      analyzed(grids, points),
      0,
      effects,
    );
    await player.play();
    await flush();
    await run(60);
    expect(player.snapshot.canDrop).toEqual({ next: true, here: true });
    const [a, b] = decks as [FakeDeck, FakeDeck];
    const pressedAt = a.pos;
    const seen = landings(a);
    let inAtDrop: number | undefined;
    expect(player.drop('next')).toBe(true);
    await run(1, seen.step);
    const start = seen.filters[0]?.[0] ?? 0;
    // The next beat of the playing track (0.21 + n × 60/128 s) after the press.
    expect(start).toBeGreaterThan(pressedAt);
    expect(start - pressedAt).toBeLessThan(beat + 0.31);
    expect(Math.abs(((start - 0.21) / beat) % 1)).toBeLessThan(1e-6);
    const dropAt = start + 32 * beat;
    await run(19, () => {
      seen.step();
      if (inAtDrop === undefined && a.pos >= dropAt - 1e-9) inAtDrop = b.pos - (a.pos - dropAt);
    });
    // Filter sweep and riser over 31 beats, then silence one beat before the drop.
    expect(a.highPasses[0]?.[1]).toBe(1200);
    expect(a.highPasses[0]?.[2]).toBeCloseTo(31 * beat, 6);
    const riser = calls.find(([what]) => what === 'riser');
    expect(riser?.[1]).toBeCloseTo(31 * beat, 6);
    expect(seen.ramps.find(([, to]) => to === 0)?.[0]).toBeCloseTo(dropAt - beat, 2);
    // The next track lands on the drop, at its own tempo, on its beat nearest to where it gets
    // loud (4.1 s → 4.3 s on a 100 BPM grid from 0.1 s).
    expect(inAtDrop).toBeCloseTo(4.3, 1);
    expect(b.rates.every((r) => r === 1)).toBe(true);
    expect(player.snapshot.index).toBe(1);
    expect(a.playing).toBe(false);
    expect(states.some((s) => s.drop === 'next' && s.transition === 'drop')).toBe(true);
    expect(player.snapshot.drop).toBeUndefined();
  });

  it('drops back into the same track, with its filter open and its volume back', async () => {
    const { effects } = fakeEffects();
    const { player, decks, run, flush } = await setup(
      planOf([entry(0, 'local'), entry(1, 'local')], 8),
      analyzed(grids, points),
      0,
      effects,
    );
    await player.play();
    await flush();
    await run(30);
    const [a] = decks as [FakeDeck];
    const seen = landings(a);
    expect(player.drop('here')).toBe(true);
    expect(player.snapshot.canDrop).toEqual({ next: false, here: false });
    await run(20, seen.step);
    const start = seen.filters[0]?.[0] ?? 0;
    const dropAt = start + 32 * beat;
    expect(seen.filters.at(-1)).toEqual([expect.closeTo(dropAt, 2), 10]);
    expect(seen.ramps.at(-1)).toEqual([expect.closeTo(dropAt, 2), 1]);
    expect(player.snapshot).toMatchObject({ index: 0, drop: undefined });
    expect(player.snapshot.canDrop.here).toBe(true);
  });

  it('shortens the build-up to the whole bars left, and offers nothing under one bar', async () => {
    // Without a crossfade there is no planned transition to wait for: only the end limits it.
    const { player, decks, run, flush } = await setup(
      planOf([entry(0, 'local'), entry(1, 'local')], 0),
      analyzed(grids, points),
    );
    await player.play();
    await flush();
    const [a] = decks as [FakeDeck];
    // 195 s audible: about 3.5 bars (≈ 6.6 s) left from 188.4 s.
    await run(188.4);
    expect(player.drop('next')).toBe(true);
    await run(1);
    const sweep = a.highPasses[0] as FakeDeck['highPasses'][number];
    expect(sweep[2]).toBeCloseTo((3 * 4 - 1) * beat, 6);

    const late = await setup(
      planOf([entry(0, 'local'), entry(1, 'local')], 0),
      analyzed(grids, points),
    );
    await late.player.play();
    await late.flush();
    await late.run(193.5);
    expect(late.player.snapshot.canDrop.next).toBe(false);
    expect(late.player.drop('next')).toBe(false);
  });

  it('keeps an in-track drop clear of the planned transition', async () => {
    const { player, run, flush } = await setup(
      planOf([entry(0, 'local'), entry(1, 'local')], 8),
      analyzed(grids, points),
    );
    await player.play();
    await flush();
    // The fade into the next track starts at 187 s: a bar of build-up no longer fits before it.
    await run(185.5);
    expect(player.snapshot.canDrop).toEqual({ next: true, here: false });
  });

  it('calls the drop off when skipping or pausing', async () => {
    for (const action of ['skip', 'pause'] as const) {
      const { effects, calls } = fakeEffects();
      const { player, decks, run, flush } = await setup(
        planOf([entry(0, 'local'), entry(1, 'local')], 8),
        analyzed(grids, points),
        0,
        effects,
      );
      await player.play();
      await flush();
      await run(30);
      const [a] = decks as [FakeDeck];
      player.drop('here');
      await run(5);
      calls.length = 0;
      player[action]();
      expect(calls.map(([what]) => what)).toContain('cancel');
      expect(a.highPasses.at(-1)?.[1]).toBe(10);
      expect(player.snapshot.drop).toBeUndefined();
    }
  });
});
