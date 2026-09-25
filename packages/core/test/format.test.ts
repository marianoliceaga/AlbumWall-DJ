import { describe, expect, it } from 'vitest';
import {
  createRng,
  formatDurationToken,
  formatPlan,
  parsePlan,
  type BpmSpec,
  type SegmentSpec,
} from '../src/index';

describe('formatPlan', () => {
  it('writes the shortest duration token', () => {
    expect([3600, 5400, 600, 45, 450, 0].map(formatDurationToken)).toEqual([
      '1h',
      '90m',
      '10m',
      '45s',
      '7:30',
      '0m',
    ]);
  });

  it('formats every segment kind', () => {
    expect(
      formatPlan([
        { durationSec: 600, bpm: { kind: 'fixed', bpm: 118 } },
        { durationSec: 900, bpm: { kind: 'ramp', from: 124, to: 128.5 } },
        {
          durationSec: 300,
          bpm: { kind: 'range', min: 120, max: 124 },
          styles: ['nu disco', 'house'],
        },
      ]),
    ).toBe('10m@118, 15m@124>128.5, 5m@120-124[nu disco, house]');
  });

  it('round-trips through parsePlan', () => {
    const rng = createRng(99);
    const bpm = () => 60 + Math.round(rng() * 1200) / 10;
    for (let run = 0; run < 200; run++) {
      const segments: SegmentSpec[] = Array.from({ length: 1 + Math.floor(rng() * 5) }, () => {
        const kind = Math.floor(rng() * 3);
        const a = bpm();
        const b = Math.round((a + 1 + rng() * 20) * 10) / 10;
        const spec: BpmSpec =
          kind === 0
            ? { kind: 'fixed', bpm: a }
            : kind === 1
              ? { kind: 'ramp', from: b, to: a }
              : { kind: 'range', min: a, max: b };
        const segment: SegmentSpec = { durationSec: 1 + Math.floor(rng() * 7200), bpm: spec };
        if (rng() < 0.3)
          segment.styles = ['deep house', 'techno'].slice(0, 1 + Math.floor(rng() * 2));
        return segment;
      });
      expect(parsePlan(formatPlan(segments))).toEqual({ ok: true, value: segments });
    }
  });
});
