import { describe, expect, it } from 'vitest';
import { integratedLoudness } from '../src/index';

function sine(amplitude: number, seconds: number, rate: number, hz = 997): Float32Array {
  const out = new Float32Array(Math.round(seconds * rate));
  for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * hz * i) / rate);
  return out;
}

describe('integratedLoudness', () => {
  it.each([48000, 44100, 22050])(
    'reads the reference tone: a 997 Hz sine at −20 dBFS on both channels is −20 LUFS (%s Hz)',
    (rate) => {
      const tone = sine(0.1, 10, rate);
      expect(integratedLoudness([tone, tone], rate)).toBeCloseTo(-20, 1);
      // On one channel only it is 3 dB quieter, as the standard says (−3.01 LKFS at full scale).
      expect(integratedLoudness([tone, new Float32Array(tone.length)], rate)).toBeCloseTo(
        -23.01,
        1,
      );
    },
  );

  it('counts a mono file as playing from both speakers', () => {
    expect(integratedLoudness([sine(0.1, 10, 22050)], 22050)).toBeCloseTo(-20, 1);
  });

  it('weights highs up and deep lows down, like the ear', () => {
    const rate = 48000;
    const at = (hz: number) => integratedLoudness([sine(0.1, 10, rate, hz)], rate) as number;
    expect(at(4000)).toBeGreaterThan(at(997) + 3);
    expect(at(25)).toBeLessThan(at(997) - 3);
  });

  it('ignores silence and quiet passages through its gates', () => {
    const rate = 22050;
    const loud = sine(0.1, 10, rate);
    const withSilence = new Float32Array(loud.length * 2);
    withSilence.set(loud);
    expect(integratedLoudness([withSilence], rate)).toBeCloseTo(-20, 1);
    // A passage 30 dB down falls under the relative gate (10 LU below the loud part).
    const withQuiet = new Float32Array(loud.length * 2);
    withQuiet.set(loud);
    withQuiet.set(sine(0.1 / 31.6, 10, rate), loud.length);
    expect(integratedLoudness([withQuiet], rate)).toBeCloseTo(-20, 1);
  });

  it('gives nothing for silence or less than one block', () => {
    expect(integratedLoudness([new Float32Array(22050 * 5)], 22050)).toBeUndefined();
    expect(integratedLoudness([sine(0.5, 0.2, 22050)], 22050)).toBeUndefined();
  });
});
