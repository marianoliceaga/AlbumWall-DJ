import { describe, expect, it } from 'vitest';
import { parseSessionInput, validateSpec, type SessionInput } from '../src/index';

function validate(input: SessionInput) {
  const parsed = parseSessionInput(input, { seed: 1 });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  return validateSpec(parsed.value);
}

describe('validateSpec', () => {
  it('names the segment outside the global range (acceptance 5)', () => {
    const { errors } = validate({ bpm: '120-128', plan: '10m@140' });
    expect(errors).toEqual([
      { field: 'plan', message: 'tramo 1 (10m@140): 140 BPM está fuera del rango global 120–128.' },
    ]);
  });

  it('checks both ends of ramps and ranges', () => {
    const { errors } = validate({ bpm: '120-128', plan: '10m@122, 5m@124>130, 5m@118-126' });
    expect(errors.map((e) => e.message)).toEqual([
      'tramo 2 (5m@124>130): 130 BPM está fuera del rango global 120–128.',
      'tramo 3 (5m@118-126): 118 BPM está fuera del rango global 120–128.',
    ]);
  });

  it('requires at least one input', () => {
    expect(validate({}).errors[0]?.field).toBe('spec');
    expect(validate({ plan: '10m@120[house]' }).errors).toEqual([]);
  });

  it('refuses --duration together with --plan', () => {
    const { errors } = validate({ duration: '60m', plan: '10m@120, 20m@124' });
    expect(errors[0]?.message).toContain('la suma de los tramos (30m)');
  });

  it('warns about segments shorter than a typical track', () => {
    const { errors, warnings } = validate({ plan: '10m@120, 90s@124' });
    expect(errors).toEqual([]);
    expect(warnings).toMatchObject([{ code: 'short-segment', segmentIndex: 1 }]);
  });

  it('limits session length and trimming', () => {
    expect(validate({ styles: 'techno', duration: '13h' }).errors[0]?.field).toBe('duration');
    expect(validate({ styles: 'techno', trim: '4m' }).errors[0]?.field).toBe('trim');
  });
});
