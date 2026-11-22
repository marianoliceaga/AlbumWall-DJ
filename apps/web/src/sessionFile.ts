import type { CandidateTrack, MixPlan, SessionSpec } from '@batidj/core';
import type { Catalog } from './api';
import type { FormState } from './form';

/** Marks a file as an AlbumWall-DJ session, and the version of its layout. */
export const SESSION_FILE_FORMAT = 'albumwall-dj-session';
export const SESSION_FILE_VERSION = 1;

/** What a saved session holds: enough to bring back the very same session, ready to play. */
export interface SavedSession {
  form: FormState;
  spec: SessionSpec;
  catalogs: Catalog[];
  /** Candidates with the sources' own BPM (the user's corrections are applied again on opening). */
  rawPool: CandidateTrack[];
  plan: MixPlan;
  notes: string[];
  vetoed: string[];
}

interface SessionFile extends SavedSession {
  format: typeof SESSION_FILE_FORMAT;
  version: number;
  savedAt: string;
}

export function serializeSession(saved: SavedSession, now = new Date()): string {
  const file: SessionFile = {
    format: SESSION_FILE_FORMAT,
    version: SESSION_FILE_VERSION,
    savedAt: now.toISOString(),
    ...saved,
  };
  return JSON.stringify(file, null, 2);
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Reads a saved session, or says (in Spanish) why the file cannot be opened. */
export function parseSessionFile(
  text: string,
): { ok: true; saved: SavedSession } | { ok: false; error: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: 'El archivo no es una sesión de AlbumWall-DJ (no es JSON válido).' };
  }
  if (!isObject(data) || data.format !== SESSION_FILE_FORMAT)
    return { ok: false, error: 'El archivo no es una sesión guardada de AlbumWall-DJ.' };
  if (typeof data.version !== 'number' || data.version > SESSION_FILE_VERSION)
    return {
      ok: false,
      error:
        'La sesión se guardó con una versión más nueva de AlbumWall-DJ: actualiza la aplicación.',
    };
  const { form, spec, catalogs, rawPool, plan, notes, vetoed } = data;
  const valid =
    isObject(form) &&
    isObject(spec) &&
    Array.isArray(catalogs) &&
    Array.isArray(rawPool) &&
    isObject(plan) &&
    Array.isArray(plan.entries) &&
    Array.isArray(notes) &&
    Array.isArray(vetoed);
  if (!valid) return { ok: false, error: 'La sesión guardada está incompleta o dañada.' };
  return {
    ok: true,
    saved: {
      form: form as unknown as FormState,
      spec: spec as unknown as SessionSpec,
      catalogs: catalogs as Catalog[],
      rawPool: rawPool as CandidateTrack[],
      plan: plan as unknown as MixPlan,
      notes: notes as string[],
      vetoed: vetoed as string[],
    },
  };
}

/** "AlbumWall-DJ sesion 2026-11-22 21-05 deep house, tech house.json", safe on every system. */
export function sessionFileName(styles: readonly string[], now = new Date()): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const stamp =
    `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ` +
    `${two(now.getHours())}-${two(now.getMinutes())}`;
  const label = styles
    .slice(0, 3)
    .join(', ')
    // Plain ASCII: some browsers drop a download name with accents ("download").
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^\x20-\x7e]+/g, ' ')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return `AlbumWall-DJ sesion ${stamp}${label ? ` ${label}` : ''}.json`;
}
