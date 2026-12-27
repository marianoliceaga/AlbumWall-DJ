import type { CurveShape, SessionInput, SpecError, SpecField } from '@batidj/core';
import type { Catalog } from './api';

export type LengthMode = 'duration' | 'plan';

/** Everything the session form holds, as typed. */
export interface FormState {
  styles: string;
  bpmMin: string;
  bpmMax: string;
  mode: LengthMode;
  duration: string;
  plan: string;
  shape: CurveShape;
  tolerance: string;
  halftime: boolean;
  trim: string;
  crossfade: string;
  seed: string;
  catalogs: Catalog[];
  /** Plays only the chosen playlists of the music folder, instead of the other sources. */
  playlistOnly: boolean;
  playlists: string[];
}

export const DEFAULT_FORM: FormState = {
  styles: '',
  bpmMin: '125',
  bpmMax: '132',
  mode: 'duration',
  duration: '60m',
  plan: '10m@118, 20m@122, 15m@124>128, 5m@120',
  shape: 'asc',
  tolerance: '3',
  halftime: true,
  trim: '0',
  crossfade: '8s',
  seed: '',
  catalogs: ['audius'],
  playlistOnly: false,
  playlists: [],
};

/** Where the session's tracks come from: the chosen playlists live in the music folder. */
export function sourcesOf(form: FormState): { catalogs: Catalog[]; playlists: string[] } {
  return form.playlistOnly
    ? { catalogs: ['local'], playlists: form.playlists }
    : { catalogs: form.catalogs, playlists: [] };
}

export function hasSources(form: FormState): boolean {
  return form.playlistOnly ? form.playlists.length > 0 : form.catalogs.length > 0;
}

/** The form as raw session options, plus problems the options parser cannot see. */
export function toSessionInput(form: FormState): { input: SessionInput; errors: SpecError[] } {
  const errors: SpecError[] = [];
  const input: SessionInput = {
    shape: form.shape,
    halftime: form.halftime,
    bpmTolerance: form.tolerance,
    trim: form.trim || '0',
    crossfade: form.crossfade || '0',
  };
  if (form.styles.trim()) input.styles = form.styles;
  const min = form.bpmMin.trim();
  const max = form.bpmMax.trim();
  if (min && max) input.bpm = `${min}-${max}`;
  else if (min || max)
    errors.push({ field: 'bpm', message: 'indica el mínimo y el máximo, o deja los dos vacíos.' });
  if (form.mode === 'plan') input.plan = form.plan;
  else if (form.duration.trim()) input.duration = form.duration;
  if (form.seed.trim()) input.seed = form.seed;
  return { input, errors };
}

export function errorsFor(errors: readonly SpecError[], field: SpecField): SpecError[] {
  return errors.filter((e) => e.field === field);
}
