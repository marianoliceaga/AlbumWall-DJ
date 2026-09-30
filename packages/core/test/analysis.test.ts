import { describe, expect, it } from 'vitest';
import { withAnalysis, type AudioAnalysisSummary, type CandidateTrack } from '../src/index';

const AT = '2026-09-30T12:00:00.000Z';

function track(extra: Partial<CandidateTrack> = {}): CandidateTrack {
  return {
    id: 'local:Techno/a.mp3',
    provider: 'local',
    uri: 'file:///music/Techno/a.mp3',
    title: 'A',
    artists: [],
    durationSec: 300,
    styles: ['techno'],
    ...extra,
  };
}

const analysis = (extra: Partial<AudioAnalysisSummary> = {}): AudioAnalysisSummary => ({
  bpm: 128,
  key: '8A',
  bpmConfidence: 0.9,
  keyConfidence: 0.5,
  analyzedAt: AT,
  ...extra,
});

describe('withAnalysis', () => {
  it('gives a track without tempo the analyzed BPM and key', () => {
    expect(withAnalysis(track(), analysis()).bpm).toEqual({
      bpm: 128,
      key: '8A',
      source: 'analysis',
      confidence: 0.77,
      resolvedAt: AT,
    });
  });

  it('moves half time to the style range, with less confidence', () => {
    const result = withAnalysis(track({ styles: ['drum and bass'] }), analysis({ bpm: 87 }));
    expect(result.bpm).toMatchObject({ bpm: 174, octaveAdjusted: true, source: 'analysis' });
    expect(result.bpm?.confidence).toBeLessThan(0.7);
  });

  it('never overrides tags, but fills in a missing key', () => {
    const tagged = track({
      bpm: { bpm: 126, source: 'tags', confidence: 0.85, resolvedAt: AT },
    });
    expect(withAnalysis(tagged, analysis()).bpm).toEqual({ ...tagged.bpm, key: '8A' });
    const withKey = track({
      bpm: { bpm: 126, key: '5A', source: 'tags', confidence: 0.85, resolvedAt: AT },
    });
    expect(withAnalysis(withKey, analysis())).toBe(withKey);
  });

  it('drops a key it is not sure about', () => {
    expect(withAnalysis(track(), analysis({ keyConfidence: 0.05 })).bpm?.key).toBeUndefined();
  });

  it('leaves the track alone when no tempo was found', () => {
    const t = track();
    expect(withAnalysis(t, analysis({ bpm: undefined, key: undefined }))).toBe(t);
  });
});
