import { describe, expect, it } from 'vitest';
import type { CandidateTrack, MixPlan, SessionSpec } from '@batidj/core';
import { DEFAULT_FORM } from '../src/form';
import {
  parseSessionFile,
  serializeSession,
  sessionFileName,
  SESSION_FILE_FORMAT,
  type SavedSession,
} from '../src/sessionFile';

const track: CandidateTrack = {
  id: 'local:a.wav',
  provider: 'local',
  uri: 'local:a.wav',
  title: 'A',
  artists: ['X'],
  durationSec: 300,
  styles: ['techno'],
  streamUrl: '/api/local/stream?id=local%3Aa.wav',
};

const saved: SavedSession = {
  form: { ...DEFAULT_FORM, styles: 'techno, deep house', catalogs: ['local'] },
  spec: { styles: ['techno', 'deep house'] } as unknown as SessionSpec,
  catalogs: ['local'],
  rawPool: [track],
  plan: { entries: [{ track, startSec: 0 }], seed: 7 } as unknown as MixPlan,
  notes: ['Archivos locales: 1 pistas.'],
  vetoed: ['local:b.wav'],
};

describe('session files', () => {
  it('brings back exactly what was saved', () => {
    const text = serializeSession(saved, new Date('2026-11-22T21:05:00Z'));
    const file = JSON.parse(text) as Record<string, unknown>;
    expect(file).toMatchObject({
      format: SESSION_FILE_FORMAT,
      version: 1,
      savedAt: '2026-11-22T21:05:00.000Z',
    });
    const result = parseSessionFile(text);
    expect(result).toEqual({ ok: true, saved });
  });

  it('says why a file cannot be opened', () => {
    const error = (text: string) => {
      const r = parseSessionFile(text);
      return r.ok ? undefined : r.error;
    };
    expect(error('not json')).toMatch(/no es JSON válido/);
    expect(error(JSON.stringify({ spec: {}, plan: {} }))).toMatch(/no es una sesión guardada/);
    expect(error(JSON.stringify({ format: SESSION_FILE_FORMAT, version: 99 }))).toMatch(
      /más nueva/,
    );
    expect(error(JSON.stringify({ format: SESSION_FILE_FORMAT, version: 1, form: {} }))).toMatch(
      /incompleta o dañada/,
    );
  });

  it('names the file after the date and the styles', () => {
    expect(sessionFileName(['deep house', 'r&b/soul'], new Date(2026, 10, 22, 21, 5))).toBe(
      'AlbumWall-DJ sesion 2026-11-22 21-05 deep house, r&b soul.json',
    );
    // Without accents: some browsers drop a download name that has them.
    expect(
      sessionFileName(['reggaetón', 'cumbia electrónica'], new Date(2026, 10, 22, 21, 5)),
    ).toBe('AlbumWall-DJ sesion 2026-11-22 21-05 reggaeton, cumbia electronica.json');
  });
});
