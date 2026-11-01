import { analyzeAudio, type TrackAnalysis } from '@batidj/analysis';
import { playbackTimeline, type MixPlan } from '@batidj/core';
import { describe, expect, it } from 'vitest';
import { AnalyzingBeatSource, gridFrom, UnplayableError, WINDOW_SEC } from '../src/player/analyzer';
import { drums, RATE } from '../../../packages/analysis/test/synth';

const analysis = (extra: Partial<TrackAnalysis>): TrackAnalysis => ({
  bpm: 128,
  beatSec: 1.2,
  bpmConfidence: 0.8,
  keyConfidence: 0,
  windowStartSec: 0,
  windowSec: 30,
  pattern: [1],
  ...extra,
});

function plan(): MixPlan {
  const track = (i: number, bpm: number) => ({
    id: `t${i}`,
    provider: 'local' as const,
    uri: `u${i}`,
    title: `T${i}`,
    artists: [],
    durationSec: 60,
    styles: [],
    streamUrl: `/audio/${i}`,
    bpm: { bpm, source: 'tags' as const, confidence: 0.85, resolvedAt: '2026-09-30T12:00:00.000Z' },
  });
  const entry = (i: number, bpm: number, startSec: number) => ({
    track: track(i, bpm),
    startSec,
    cueInSec: 0,
    cueOutSec: 60,
    effectiveBpm: bpm,
    tempoFactor: 1 as const,
    targetBpm: bpm,
    deviationPct: 0,
    segmentIndex: 0,
    pinned: false,
  });
  return {
    durationSec: 112,
    infinite: false,
    crossfadeSec: 8,
    entries: [entry(0, 126, 0), entry(1, 128, 52)],
    segments: [],
    warnings: [],
    relaxations: [],
    seed: 1,
  };
}

describe('gridFrom', () => {
  it('turns an analysis into a grid on the track clock', () => {
    expect(gridFrom(analysis({}), 100, 128)).toEqual({
      bpm: 128,
      beatSec: 101.2,
      fromSec: 100,
      toSec: 130,
      pattern: [1],
    });
  });

  it('scales a result an octave away and drops its pattern', () => {
    expect(gridFrom(analysis({ bpm: 64.1 }), 0, 128)).toMatchObject({ bpm: 128.2 });
    expect(gridFrom(analysis({ bpm: 64.1 }), 0, 128)?.pattern).toBeUndefined();
  });

  it('rejects weak or contradicting results', () => {
    expect(gridFrom(analysis({ bpmConfidence: 0.1 }), 0, 128)).toBeUndefined();
    expect(gridFrom(analysis({ bpm: 140 }), 0, 128)).toBeUndefined();
    const { bpm: _bpm, ...noTempo } = analysis({});
    void _bpm;
    expect(gridFrom(noTempo, 0, 128)).toBeUndefined();
    expect(gridFrom(analysis({ bpm: 140 }), 0)).toMatchObject({ bpm: 140 });
  });
});

describe('AnalyzingBeatSource', () => {
  it('measures both ends of each prepared track, once', async () => {
    const decoded: string[] = [];
    const source = new AnalyzingBeatSource(
      async (url) => {
        decoded.push(url);
        const bpm = url.endsWith('0') ? 126 : 128;
        return { channels: [drums({ bpm, seconds: 60, firstBeatSec: 0.25 })], sampleRate: RATE };
      },
      async (audio, preferredBpm) =>
        analyzeAudio(audio.channels, audio.sampleRate, {
          startSec: 0,
          windowSec: WINDOW_SEC,
          ...(preferredBpm ? { preferredBpm } : {}),
        }),
    );
    const [a, b] = playbackTimeline(plan());
    if (!a || !b) throw new Error('no timeline');
    source.prepare(a);
    source.prepare(b);
    source.prepare(a);
    expect(source.grid(a, 'in')).toBeUndefined();
    await source.idle();
    expect(decoded).toEqual(['/audio/0', '/audio/1']);
    const out = source.grid(a, 'out');
    expect(out?.fromSec).toBe(60 - WINDOW_SEC);
    expect(Math.abs((out?.bpm ?? 0) - 126)).toBeLessThan(0.15);
    // Beats of the synthetic track fall at 0.25 + n × 60/126.
    const period = 60 / 126;
    const offset = ((((out?.beatSec ?? 0) - 0.25) % period) + period) % period;
    expect(Math.min(offset, period - offset)).toBeLessThan(0.025);
    expect(source.grid(b, 'in')?.fromSec).toBe(0);
  });

  it('finds where each track is audible and measures the end grid there', async () => {
    const source = new AnalyzingBeatSource(
      async () => {
        // 50 s of drums followed by 10 s of silence.
        const audio = new Float32Array(RATE * 60);
        audio.set(drums({ bpm: 128, seconds: 50, noiseFloor: 0 }));
        return { channels: [audio], sampleRate: RATE };
      },
      async (audio) =>
        analyzeAudio(audio.channels, audio.sampleRate, { startSec: 0, windowSec: WINDOW_SEC }),
    );
    const [a] = playbackTimeline(plan());
    if (!a) throw new Error('no timeline');
    source.prepare(a);
    await source.idle();
    const cues = source.cues(a);
    expect(cues?.inSec).toBe(0);
    expect(cues?.outSec).toBeGreaterThan(49);
    expect(cues?.outSec).toBeLessThanOrEqual(50.5);
    expect(source.grid(a, 'out')?.toSec).toBeCloseTo(cues?.outSec ?? 0, 1);
    // Its loudness, for leveling: the silent tail is gated out.
    const lufs = source.loudness(a) as number;
    expect(lufs).toBeLessThan(0);
    expect(lufs).toBeGreaterThan(-40);
  });

  it('marks tracks whose audio cannot be fetched as unplayable, but not ones it cannot decode', async () => {
    const source = new AnalyzingBeatSource(
      async (url) => {
        if (url.endsWith('0')) throw new UnplayableError('HTTP 404');
        throw new Error('EncodingError');
      },
      async () => analysis({}),
    );
    const [a, b] = playbackTimeline(plan());
    if (!a || !b) throw new Error('no timeline');
    source.prepare(a);
    source.prepare(b);
    await source.idle();
    expect(source.unplayable(a)).toBe(true);
    expect(source.unplayable(b)).toBe(false);
  });

  it('leaves tracks it cannot decode without grids', async () => {
    const source = new AnalyzingBeatSource(
      async () => {
        throw new Error('CORS');
      },
      async () => analysis({}),
    );
    const [a] = playbackTimeline(plan());
    if (!a) throw new Error('no timeline');
    source.prepare(a);
    await source.idle();
    expect(source.grid(a, 'in')).toBeUndefined();
    expect(source.cues(a)).toBeUndefined();
  });
});
