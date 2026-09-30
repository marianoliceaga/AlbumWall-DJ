import { describe, expect, it } from 'vitest';
import { buildTargetCurve, parseSessionInput, type SessionInput } from '../src/index';

function curve(input: SessionInput, poolBpms?: number[]) {
  const spec = parseSessionInput(input, { seed: 1 });
  if (!spec.ok) throw new Error('bad spec');
  return buildTargetCurve(spec.value, poolBpms ? { poolBpms } : {});
}

describe('buildTargetCurve', () => {
  it('uses cumulative boundaries and the segment kinds', () => {
    const c = curve({ plan: '10m@118, 20m@122, 15m@124>128, 5m@120-124' });
    expect(c.boundariesSec).toEqual([600, 1800, 2700, 3000]);
    expect(c.durationSec).toBe(3000);
    expect(c.segmentAt(0)).toBe(0);
    expect(c.segmentAt(599.9)).toBe(0);
    expect(c.segmentAt(600)).toBe(1);
    expect(c.segmentAt(5000)).toBe(3);
    expect(c.at(300)).toEqual({ ideal: 118, min: 118, max: 118 });
    expect(c.at(1800).ideal).toBe(124);
    expect(c.at(2250).ideal).toBe(126);
    expect(c.at(2800)).toEqual({ ideal: 122, min: 120, max: 124 });
  });

  it('shapes a range-only session', () => {
    const asc = curve({ bpm: '120-130', duration: '100m' });
    expect(asc.at(0).ideal).toBe(120);
    expect(asc.at(2100).ideal).toBeCloseTo(125);
    expect(asc.at(4200).ideal).toBe(130);
    expect(asc.at(5999).ideal).toBe(130);

    const desc = curve({ bpm: '120-130', duration: '100m', shape: 'desc' });
    expect(desc.at(0).ideal).toBe(130);
    expect(desc.at(4200).ideal).toBe(120);

    expect(curve({ bpm: '120-130', shape: 'flat' }).at(100)).toEqual({
      ideal: 125,
      min: 120,
      max: 130,
    });

    const wave = curve({ bpm: '120-130', shape: 'wave' });
    expect(wave.at(0).ideal).toBeCloseTo(125);
    expect(wave.at(300).ideal).toBeCloseTo(130);
    expect(wave.at(900).ideal).toBeCloseTo(120);
  });

  it('defaults to 60 minutes and plans continuous sessions over a horizon', () => {
    expect(curve({ bpm: '120-130' }).durationSec).toBe(3600);
    const inf = curve({ bpm: '120-130', duration: 'inf' });
    expect(inf).toMatchObject({ durationSec: 3600, infinite: true, boundariesSec: [3600] });
  });

  it('centres a styles-only session on the pool quartiles', () => {
    expect(curve({ styles: 'house' }, [118, 120, 122, 124, 126]).at(0)).toEqual({
      ideal: 122,
      min: 120,
      max: 124,
    });
  });
});
