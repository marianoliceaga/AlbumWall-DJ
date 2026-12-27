import { describe, expect, it } from 'vitest';
import { matchBeats, type BeatGrid } from '../src/player/beats';
import {
  buildScript,
  dropScript,
  dropTiming,
  inTrackDropSteps,
  fadeOutCurve,
  firstAt,
  planTransition,
  preferredTransitions,
  type TransitionContext,
} from '../src/player/transitions';

const grid = (bpm: number, beatSec = 0): BeatGrid => ({ bpm, beatSec, fromSec: 0, toSec: 400 });

/** Outgoing track at 100 s, audible until 300 s; incoming audible from 2 s, 300 s long. */
function context(change: {
  out?: Partial<TransitionContext['out']>;
  in?: Partial<TransitionContext['in']>;
  match?: boolean;
  fadeSec?: number;
}): TransitionContext {
  const ctx: TransitionContext = {
    out: {
      position: 100,
      rate: 1,
      end: 300,
      styles: [],
      ...change.out,
    },
    in: { start: 2, end: 300, styles: [], ...change.in },
    fadeSec: change.fadeSec ?? 8,
  };
  if (change.match && ctx.out.grid && ctx.in.grid)
    ctx.match = matchBeats(ctx.out.grid, ctx.out.rate, ctx.in.grid);
  return ctx;
}

describe('preferredTransitions', () => {
  it('fades when nothing is known', () => {
    expect(preferredTransitions(context({}))).toEqual(['fade']);
  });

  it('swaps basslines between four-on-the-floor tracks whose tempos match', () => {
    const ctx = context({
      out: { grid: grid(124), styles: ['tech house'] },
      in: { grid: grid(126), styles: ['Techno'] },
      match: true,
    });
    expect(preferredTransitions(ctx)).toEqual(['bass-swap', 'phrase', 'fade']);
  });

  it('beatmixes other matching tempos for a phrase', () => {
    const songs = {
      out: { grid: grid(96), styles: ['reggaeton'] },
      in: { grid: grid(95), styles: ['trap latino'] },
      match: true,
    };
    expect(preferredTransitions(context(songs))).toEqual(['phrase', 'fade']);
    // A next song that starts strong can also be cut, after the phrase beatmix.
    const strong = context({ ...songs, in: { ...songs.in, loud: 2.5 } });
    expect(preferredTransitions(strong)).toEqual(['phrase', 'cut', 'fade']);
  });

  it('cuts between songs whose tempos do not match when the next one starts strong', () => {
    const base = {
      out: { grid: grid(128), styles: ['pop'] },
      in: { grid: grid(96), styles: ['cumbia villera'], loud: 3 },
    };
    expect(preferredTransitions(context(base))).toEqual(['cut', 'fade']);
    // A long intro, an unknown genre or dance music: in doubt, fade.
    expect(preferredTransitions(context({ ...base, in: { ...base.in, loud: 30 } }))).toEqual([
      'fade',
    ]);
    expect(preferredTransitions(context({ ...base, in: { ...base.in, styles: [] } }))).toEqual([
      'fade',
    ]);
    expect(
      preferredTransitions(context({ ...base, out: { ...base.out, styles: ['techno'] } })),
    ).toEqual(['fade']);
  });
});

describe('style families', () => {
  it('knows the catalog styles: bass swap for its dance families, cuts for its songs', () => {
    const dance = context({
      out: { grid: grid(124), styles: ['Organic House'] },
      in: { grid: grid(125), styles: ['Hardgroove'] },
      match: true,
    });
    expect(preferredTransitions(dance)[0]).toBe('bass-swap');
    const songs = context({
      out: { grid: grid(128), styles: ['RKT'] },
      in: { grid: grid(96), styles: ['Afrobeats'], loud: 2 },
    });
    expect(preferredTransitions(songs)).toEqual(['cut', 'fade']);
  });
});

describe('scripts', () => {
  it('fade: drops the outgoing track over the crossfade and brings the next one in at full volume', () => {
    const script = buildScript('fade', context({}));
    expect(script).toMatchObject({
      kind: 'fade',
      endAt: 300,
      audibleAt: 298,
      beginAt: 298 - 1.5,
      inStart: 0.5,
      inRate: 1,
      matched: false,
    });
    expect(script?.steps).toEqual([
      { at: 292, deck: 'out', gain: { to: 0, sec: 8, curve: 'fade-out' } },
      { at: 298, deck: 'in', gain: { to: 1, sec: 0.02, curve: 'linear' } },
    ]);
  });

  it('fade: comes in on a beat of the outgoing track and on the first beat of the next one', () => {
    const script = buildScript(
      'fade',
      context({ out: { grid: grid(120, 0.1) }, in: { grid: grid(90, 0.3) } }),
    );
    // Beats every 0.5 s from 0.1 s: the fade ends on 299.6 s and the entry lands on 297.6 s.
    expect(script?.endAt).toBeCloseTo(299.6, 6);
    expect(script?.audibleAt).toBeCloseTo(297.6, 6);
    // The incoming beat at or after its audible start (2 s): 2.3 s.
    expect(script?.inStart).toBeCloseTo(2.3 - 1.5, 6);
  });

  it('cut: instant switch on the last loud beat, coming in where the next track gets loud', () => {
    const ctx = context({
      out: { grid: grid(120, 0) },
      in: { grid: grid(100, 0.2), loud: 6.1 },
    });
    const cut = buildScript('cut', ctx);
    expect(cut?.endAt).toBeCloseTo(300, 6);
    expect(cut?.audibleAt).toBeCloseTo(300, 6);
    // Nearest incoming beat to 6.1 s is 6.2 s.
    expect((cut?.inStart ?? 0) + 1.5).toBeCloseTo(6.2, 6);
    expect(cut?.steps.map((s) => [s.deck, s.at, s.gain?.to])).toEqual([
      ['out', cut?.endAt, 0],
      ['in', cut?.endAt, 1],
    ]);
  });

  it('bass swap: 4 silent bars, 8 bars without the incoming bass, swap, 8 bars to fade out', () => {
    const ctx = context({ out: { grid: grid(125, 0) }, in: { grid: grid(124, 0.1) }, match: true });
    const script = buildScript('bass-swap', ctx);
    const beat = 60 / 125;
    const x = 300 - (300 % beat);
    expect(script).toMatchObject({ kind: 'bass-swap', inLowCut: true, matched: true });
    expect(script?.inRate).toBeCloseTo(125 / 124, 9);
    expect(script?.beginAt).toBeCloseTo(x - 80 * beat, 6);
    expect(script?.audibleAt).toBeCloseTo(x - 64 * beat, 6);
    expect(script?.endAt).toBeCloseTo(x, 6);
    const swaps = script?.steps.filter((s) => s.lowCut !== undefined);
    expect(swaps?.map((s) => [s.deck, s.lowCut])).toEqual([
      ['out', true],
      ['in', false],
    ]);
    expect(swaps?.[0]?.at).toBeCloseTo(x - 32 * beat, 6);
    const fadeOut = script?.steps.find((s) => s.deck === 'out' && s.gain?.to === 0);
    expect(fadeOut?.at).toBeCloseTo(x - 16 * beat, 6);
    expect(fadeOut?.gain?.sec).toBeCloseTo(16 * beat, 6);
  });

  it('phrase: 4 silent bars, 8 bars together, one bar to mix out', () => {
    const ctx = context({ out: { grid: grid(100, 0) }, in: { grid: grid(100, 0) }, match: true });
    const script = buildScript('phrase', ctx);
    expect(script?.beginAt).toBeCloseTo(300 - 52 * 0.6, 6);
    expect(script?.audibleAt).toBeCloseTo(300 - 36 * 0.6, 6);
    expect(script?.inLowCut).toBe(false);
  });

  it('refuses a beatmix that would take more than half of a short incoming track', () => {
    const ctx = context({
      out: { grid: grid(125, 0) },
      in: { grid: grid(125, 0), end: 60 },
      match: true,
    });
    expect(buildScript('bass-swap', ctx)).toBeUndefined();
    expect(buildScript('phrase', ctx)).toBeDefined();
  });
});

describe('planTransition', () => {
  const dance = {
    out: { grid: grid(125, 0), styles: ['house'] },
    in: { grid: grid(125, 0), styles: ['house'] },
    match: true,
  };

  it('takes the best transition that still fits', () => {
    expect(planTransition(context(dance)).kind).toBe('bass-swap');
    // Too late for the 80 beats of a bassline swap, still in time for the 52 of a phrase.
    const late = context({ ...dance, out: { ...dance.out, position: 300 - 60 * 0.48 } });
    expect(planTransition(late).kind).toBe('phrase');
    expect(firstAt(planTransition(late))).toBeGreaterThanOrEqual(late.out.position);
  });

  it('shortens the fade when even that no longer fits', () => {
    const script = planTransition(context({ out: { position: 297 } }));
    expect(script.kind).toBe('fade');
    expect(script.steps[0]).toMatchObject({ at: 297, gain: { sec: 3 } });
  });
});

describe('helpers', () => {
  it('fades out boldly at first, then slowly', () => {
    expect(fadeOutCurve(0)).toBe(1);
    expect(fadeOutCurve(0.1)).toBeCloseTo(0.5, 9);
    expect(fadeOutCurve(0.75)).toBeLessThan(0.05);
    expect(fadeOutCurve(1)).toBe(0);
    for (let p = 0; p < 1; p += 0.01)
      expect(fadeOutCurve(p + 0.01)).toBeLessThanOrEqual(fadeOutCurve(p));
  });
});

describe('dropTiming', () => {
  const g = grid(120, 0.1); // a beat every 0.5 s from 0.1 s

  it('starts on the next beat and lands 8 bars later, with a beat of silence before', () => {
    const t = dropTiming({ position: 50, rate: 1, grid: g }, 200);
    expect(t?.startAt).toBeCloseTo(50.6, 9);
    expect(t?.bars).toBe(8);
    expect(t?.dropAt).toBeCloseTo(50.6 + 32 * 0.5, 9);
    expect(t?.silenceAt).toBeCloseTo(50.6 + 31 * 0.5, 9);
  });

  it('shortens to the whole bars that fit, and gives up under one bar', () => {
    expect(dropTiming({ position: 50, rate: 1, grid: g }, 57)?.bars).toBe(3);
    expect(dropTiming({ position: 50, rate: 1, grid: g }, 52)).toBeUndefined();
  });

  it('follows the catalog tempo when there is no beat grid', () => {
    const t = dropTiming({ position: 50, rate: 1, bpm: 100 }, 200);
    expect(t?.startAt).toBeCloseTo(50.3, 9);
    expect((t?.dropAt ?? 0) - (t?.startAt ?? 0)).toBeCloseTo(32 * 0.6, 9);
    expect(dropTiming({ position: 50, rate: 1 }, 200)).toBeUndefined();
  });

  it('in the same track: sweep and riser, silence, then the filter opens and the sound is back', () => {
    const t = dropTiming({ position: 50, rate: 1, grid: g }, 200);
    if (!t) throw new Error('no timing');
    const steps = inTrackDropSteps(t, 1);
    expect(steps.map((x) => x.at)).toEqual([t.startAt, t.silenceAt, t.dropAt]);
    expect(steps[0]?.highPass?.hz).toBe(1200);
    expect(steps[0]?.highPass?.sec).toBeCloseTo(15.5, 9);
    expect(steps[0]?.riser?.sec).toBeCloseTo(15.5, 9);
    expect(steps[1]?.gain?.to).toBe(0);
    expect(steps[2]).toMatchObject({ gain: { to: 1 }, highPass: { hz: 10, sec: 0 } });
  });
});

describe('transitions on phrases', () => {
  const g = grid(120); // a beat every 0.5 s, a phrase of 8 bars every 16 s
  const dance = {
    out: { grid: g, styles: ['house'], end: 300 },
    in: { grid: g, styles: ['house'], start: 0 },
    match: true,
  };
  const phrases = (...list: [number, 'intro' | 'groove' | 'drop' | 'break' | 'outro'][]) =>
    list.map(([startSec, kind]) => ({ startSec, kind }));

  it('swaps the basslines where a phrase of both tracks starts', () => {
    const script = planTransition(
      context({
        ...dance,
        out: { ...dance.out, phrases: phrases([0, 'groove'], [276, 'outro']) },
        in: { ...dance.in, phrases: phrases([0, 'intro'], [32, 'groove']) },
      }),
    );
    expect(script.kind).toBe('bass-swap');
    const swapAt = script.steps.find((s) => s.lowCut === true)?.at as number;
    expect(swapAt).toBeCloseTo(276, 6);
    // The incoming track is then at the start of its groove.
    expect(script.inStart + (swapAt - script.beginAt)).toBeCloseTo(32, 6);
    expect(script.endAt).toBeCloseTo(292, 6);
  });

  it('halves its first part when the intro is short', () => {
    const script = buildScript(
      'bass-swap',
      context({
        ...dance,
        out: { ...dance.out, phrases: phrases([0, 'groove'], [284, 'outro']) },
        in: { ...dance.in, phrases: phrases([0, 'intro'], [12, 'groove'], [140, 'break']) },
      }),
    );
    const swapAt = script?.steps.find((s) => s.lowCut === true)?.at as number;
    expect(swapAt).toBeCloseTo(284, 6);
    expect(swapAt - (script?.audibleAt ?? 0)).toBeCloseTo(8, 6);
    expect((script?.inStart ?? 0) + swapAt - (script?.beginAt ?? 0)).toBeCloseTo(12, 6);
  });

  it('gives up at most 45 s of the outgoing track', () => {
    const script = buildScript(
      'bass-swap',
      context({ ...dance, out: { ...dance.out, phrases: phrases([0, 'groove'], [200, 'outro']) } }),
    );
    expect(script?.endAt).toBeGreaterThanOrEqual(300 - 45);
  });

  it('cuts and fades at the last phrase when it is near the end', () => {
    const base = { out: { phrases: phrases([0, 'groove'], [288, 'outro']) } };
    const fade = buildScript('fade', context(base));
    expect(fade?.audibleAt).toBeCloseTo(288, 6);
    expect(fade?.endAt).toBeCloseTo(290, 6);
    const cut = buildScript('cut', context({ out: { ...base.out, grid: g } }));
    expect(cut?.endAt).toBeCloseTo(288, 6);
    // Too far from the end, or already past: as without phrases.
    const far = { phrases: phrases([0, 'groove'], [270, 'outro']) };
    expect(buildScript('fade', context({ out: far }))?.endAt).toBeCloseTo(300, 6);
    const late = context({ out: { ...base.out, position: 285 } });
    expect(buildScript('fade', late)?.endAt).toBeCloseTo(300, 6);
  });

  it('drops the next track on its first drop when enough music is left after it', () => {
    const timing = dropTiming({ position: 100, rate: 1, grid: g }, 300);
    if (!timing) throw new Error('no timing');
    const landing = (drop: number) => {
      const script = dropScript(context({ in: { drop, end: 200 } }), timing);
      return script.inStart + (timing.dropAt - script.beginAt);
    };
    expect(landing(61.3)).toBeCloseTo(61.3, 6);
    expect(landing(150)).toBeCloseTo(2, 6);
  });
});
