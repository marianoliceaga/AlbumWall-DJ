import { readFileSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ArchiveProvider,
  AudiusProvider,
  HttpClient,
  LocalLibraryProvider,
  MemoryCache,
  type AudiusTrack,
  type FetchLike,
  type SourceFactory,
} from '@batidj/sources';
import { buildServer } from '../src/app';
import { parseRange, resolveLocalTrack } from '../src/local-stream';

const TECHNO = (
  JSON.parse(
    readFileSync(
      new URL(
        '../../../packages/sources/test/fixtures/audius-techno-125-132.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as { data: AudiusTrack[] }
).data;

/** Keeps tests away from the real ~/.config file. */
const noOverrides = join(tmpdir(), 'batidj-test-no-overrides', 'overrides.json');

/** One release of the Internet Archive with one track. */
const archiveHttp = () =>
  new HttpClient({
    sleep: async () => {},
    fetch: async (url) => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () =>
        url.includes('advancedsearch')
          ? {
              response: {
                docs: [
                  {
                    identifier: 'release1',
                    creator: 'Netlabel',
                    licenseurl: 'http://creativecommons.org/licenses/by/3.0/',
                  },
                ],
              },
            }
          : {
              metadata: { licenseurl: 'http://creativecommons.org/licenses/by/3.0/' },
              files: [{ name: 'dir/01 Uno.mp3', format: 'VBR MP3', length: '5:00' }],
            },
    }),
  });

function fakeSources(status = 200): SourceFactory {
  const analyses = new MemoryCache();
  const fetch: FetchLike = async (url) => {
    const first = new URL(url).searchParams.get('offset') === '0';
    return {
      ok: status === 200,
      status,
      headers: { get: () => null },
      json: async () => ({ data: first ? TECHNO : [] }),
    };
  };
  return {
    audius: async () =>
      new AudiusProvider({ http: new HttpClient({ fetch, sleep: async () => {}, maxRetries: 0 }) }),
    archive: async () => new ArchiveProvider({ http: archiveHttp(), analyses }),
    local: async (root) =>
      new LocalLibraryProvider(root, {
        analyses,
        readMetadata: async (path) => ({
          genres: ['Techno'],
          durationSec: 300,
          ...(path.endsWith('nobpm.mp3') ? {} : { bpm: 128 }),
        }),
      }),
    analysis: async () => ({
      cache: analyses,
      analyze: async (path) => {
        if (path.includes('broken')) throw new Error('cannot decode');
        return {
          bpm: 131,
          key: '4A',
          bpmConfidence: 0.8,
          keyConfidence: 0.3,
          analyzedAt: '2026-09-30T12:00:00.000Z',
        };
      },
    }),
  };
}

async function musicDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'batidj-server-'));
  await writeFile(join(root, 'a.mp3'), '0123456789');
  await writeFile(join(root, 'notes.txt'), 'secret');
  return root;
}

const request = {
  styles: ['techno'],
  bpmWindows: [{ min: 125, max: 132 }],
  allowHalfDouble: false,
};

describe('server', () => {
  it('answers the health check and refuses foreign hosts', async () => {
    const app = buildServer({ overridesPath: noOverrides, sources: fakeSources() });
    expect((await app.inject({ url: '/health' })).json()).toEqual({ status: 'ok' });
    const foreign = await app.inject({ url: '/health', headers: { host: 'evil.example' } });
    expect(foreign.statusCode).toBe(403);
    expect(
      (await app.inject({ url: '/health', headers: { host: '127.0.0.1:5173' } })).statusCode,
    ).toBe(200);
  });

  it('lists the available catalogs', async () => {
    expect(
      (
        await buildServer({ overridesPath: noOverrides, sources: fakeSources() }).inject({
          url: '/api/config',
        })
      ).json(),
    ).toEqual({
      catalogs: ['audius', 'archive', 'synthetic'],
      musicDir: null,
      playlists: [],
    });
    const withMusic = buildServer({
      overridesPath: noOverrides,
      sources: fakeSources(),
      musicDir: '/music',
    });
    expect((await withMusic.inject({ url: '/api/config' })).json().catalogs).toEqual([
      'audius',
      'archive',
      'local',
      'synthetic',
    ]);
  });

  it('plays the chosen playlists of the music folder', async () => {
    const root = await musicDir();
    await writeFile(join(root, 'b.mp3'), 'x');
    await writeFile(join(root, 'fiesta.m3u8'), 'b.mp3');
    const app = buildServer({
      overridesPath: noOverrides,
      sources: fakeSources(),
      musicDir: root,
    });
    expect((await app.inject({ url: '/api/config' })).json().playlists).toEqual([
      { id: 'fiesta.m3u8', name: 'fiesta' },
    ]);
    const ask = (playlist: string) =>
      app.inject({
        method: 'POST',
        url: '/api/candidates',
        payload: { catalogs: ['local'], request: { ...request, playlists: [playlist] } },
      });
    const { tracks } = (await ask('fiesta.m3u8')).json() as {
      tracks: { id: string; fallback?: boolean }[];
    };
    expect(tracks.filter((t) => !t.fallback).map((t) => t.id)).toEqual(['local:b.mp3']);
    expect((await ask('../otra.m3u')).statusCode).toBe(400);
  });

  it('serves and analyzes the audio of the Internet Archive', async () => {
    const asked: [string, string | undefined][] = [];
    let analyzed = '';
    const sources = fakeSources();
    const app = buildServer({
      overridesPath: noOverrides,
      sources: {
        ...sources,
        analysis: async () => {
          const { cache, analyze } = await sources.analysis();
          return {
            cache,
            analyze: async (path) => {
              analyzed = readFileSync(path, 'utf8');
              return analyze(path);
            },
          };
        },
      },
      fetchAudio: async (url, init) => {
        asked.push([String(url), new Headers(init?.headers).get('range') ?? undefined]);
        return new Response('audio!', {
          status: init?.headers ? 206 : 200,
          headers: { 'content-type': 'audio/mpeg', 'content-length': '6', 'x-other': 'no' },
        });
      },
    });
    const candidates = () =>
      app.inject({
        method: 'POST',
        url: '/api/candidates',
        payload: { catalogs: ['archive'], request },
      });
    const [track] = (await candidates()).json().tracks;
    expect(track).toMatchObject({ id: 'archive:release1/dir/01 Uno.mp3', license: 'CC BY 3.0' });
    expect(track.bpm).toBeUndefined();

    const audio = await app.inject({ url: track.streamUrl, headers: { range: 'bytes=0-' } });
    expect(audio.statusCode).toBe(206);
    expect(audio.body).toBe('audio!');
    expect(audio.headers['x-other']).toBeUndefined();
    const address = 'https://archive.org/download/release1/dir/01%20Uno.mp3';
    expect(asked).toEqual([[address, 'bytes=0-']]);

    const analyze = `/api/analyze/${encodeURIComponent(track.id)}`;
    expect((await app.inject({ method: 'POST', url: analyze })).json()).toMatchObject({
      cached: false,
      analysis: { bpm: 131 },
    });
    expect(analyzed).toBe('audio!');
    expect((await candidates()).json().tracks[0].bpm).toMatchObject({ bpm: 131 });
    expect((await app.inject({ url: '/api/archive/stream?id=archive:../x' })).statusCode).toBe(404);
  });

  it('accepts track ids with long paths', async () => {
    const id = `local:${'carpeta larga/'.repeat(20)}a.mp3`;
    const app = buildServer({
      overridesPath: noOverrides,
      sources: fakeSources(),
      musicDir: await musicDir(),
    });
    const res = await app.inject({
      method: 'POST',
      url: `/api/analyze/${encodeURIComponent(id)}`,
    });
    expect(res.json()).toEqual({ error: 'Pista no encontrada.' });
  });

  it('returns Audius candidates with stream URLs', async () => {
    const app = buildServer({ overridesPath: noOverrides, sources: fakeSources() });
    const res = await app.inject({
      method: 'POST',
      url: '/api/candidates',
      payload: { catalogs: ['audius'], request },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      tracks: { provider: string; streamUrl: string }[];
      notes: string[];
    };
    expect(body.tracks.length).toBeGreaterThan(10);
    expect(body.tracks[0]?.streamUrl).toMatch(
      /^https:\/\/api\.audius\.co\/v1\/tracks\/.+\/stream\?app_name=batidj$/,
    );
    expect(body.notes[0]).toMatch(/^Audius: \d+ pistas candidatas\.$/);
  });

  it('serves local candidates through its own stream route', async () => {
    const dir = await musicDir();
    const app = buildServer({ overridesPath: noOverrides, sources: fakeSources(), musicDir: dir });
    const res = await app.inject({
      method: 'POST',
      url: '/api/candidates',
      payload: { catalogs: ['local', 'synthetic'], request },
    });
    const body = res.json() as { tracks: { id: string; provider: string; streamUrl?: string }[] };
    const local = body.tracks.filter((t) => t.provider === 'local');
    expect(local).toEqual([
      expect.objectContaining({
        id: 'local:a.mp3',
        streamUrl: '/api/local/stream?id=local%3Aa.mp3',
      }),
    ]);
    expect(body.tracks.filter((t) => t.provider === 'synthetic')).toHaveLength(500);
  });

  it('rejects bad requests and reports failures', async () => {
    const app = buildServer({ overridesPath: noOverrides, sources: fakeSources() });
    const bad = await app.inject({
      method: 'POST',
      url: '/api/candidates',
      payload: { catalogs: ['napster'], request },
    });
    expect(bad.statusCode).toBe(400);
    const noDir = await app.inject({
      method: 'POST',
      url: '/api/candidates',
      payload: { catalogs: ['local'], request },
    });
    expect(noDir.json().error).toContain('BATIDJ_MUSIC_DIR');
    const down = buildServer({ overridesPath: noOverrides, sources: fakeSources(503) });
    const res = await down.inject({
      method: 'POST',
      url: '/api/candidates',
      payload: { catalogs: ['audius'], request },
    });
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toBe('No se pudo consultar Audius (HTTP 503).');
  });

  it('streams local files with byte ranges', async () => {
    const dir = await musicDir();
    const app = buildServer({ overridesPath: noOverrides, sources: fakeSources(), musicDir: dir });
    const url = '/api/local/stream?id=local%3Aa.mp3';
    const full = await app.inject({ url });
    expect(full.statusCode).toBe(200);
    expect(full.headers['content-type']).toBe('audio/mpeg');
    expect(full.body).toBe('0123456789');
    const part = await app.inject({ url, headers: { range: 'bytes=2-5' } });
    expect(part.statusCode).toBe(206);
    expect(part.body).toBe('2345');
    expect(part.headers['content-range']).toBe('bytes 2-5/10');
    const tail = await app.inject({ url, headers: { range: 'bytes=-3' } });
    expect(tail.body).toBe('789');
    expect((await app.inject({ url, headers: { range: 'bytes=20-' } })).statusCode).toBe(416);
  });

  it('never serves files outside the music folder or that are not audio', async () => {
    const dir = await musicDir();
    const app = buildServer({ overridesPath: noOverrides, sources: fakeSources(), musicDir: dir });
    for (const id of [
      'local:../etc/passwd.mp3',
      'local:notes.txt',
      'local:missing.mp3',
      'a.mp3',
      'local:/etc/x.mp3',
    ]) {
      const res = await app.inject({ url: `/api/local/stream?id=${encodeURIComponent(id)}` });
      expect(res.statusCode).toBe(404);
    }
    expect(resolveLocalTrack('/music', 'local:House/a.mp3')).toBe('/music/House/a.mp3');
  });

  it('serves the built web app', async () => {
    const dist = await mkdtemp(join(tmpdir(), 'batidj-dist-'));
    await writeFile(join(dist, 'index.html'), '<h1>AlbumWall-DJ</h1>');
    const res = await buildServer({
      overridesPath: noOverrides,
      sources: fakeSources(),
      webDist: dist,
    }).inject({ url: '/' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('AlbumWall-DJ');
  });
});

describe('BPM overrides', () => {
  it('stores corrections and applies them to candidates', async () => {
    const overridesPath = join(await mkdtemp(join(tmpdir(), 'batidj-ovr-')), 'overrides.json');
    const app = buildServer({ sources: fakeSources(), overridesPath });
    const id = `audius:${TECHNO[0]?.id}`;
    const url = `/api/overrides/${encodeURIComponent(id)}`;
    expect((await app.inject({ url: '/api/overrides' })).json()).toEqual({});

    const bad = await app.inject({ method: 'PUT', url, payload: { bpm: 999 } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toContain('entre 40 y 250');

    const ok = await app.inject({ method: 'PUT', url, payload: { bpm: 131.5, key: 'E minor' } });
    expect(ok.json()).toEqual({ id, override: { bpm: 131.5, key: '9A' } });

    const res = await app.inject({
      method: 'POST',
      url: '/api/candidates',
      payload: { catalogs: ['audius'], request },
    });
    const track = (res.json() as { tracks: { id: string; bpm: unknown }[] }).tracks.find(
      (t) => t.id === id,
    );
    expect(track?.bpm).toMatchObject({ bpm: 131.5, key: '9A', source: 'manual', confidence: 1 });

    const raw = await app.inject({
      method: 'POST',
      url: '/api/candidates',
      payload: { catalogs: ['audius'], request, applyOverrides: false },
    });
    const rawTrack = (
      raw.json() as { tracks: { id: string; bpm: { source: string } }[] }
    ).tracks.find((t) => t.id === id);
    expect(rawTrack?.bpm.source).toBe('audius');

    expect((await app.inject({ method: 'DELETE', url })).statusCode).toBe(204);
    expect((await app.inject({ method: 'DELETE', url })).statusCode).toBe(404);
  });
});

describe('parseRange', () => {
  it('analyzes local tracks and the catalog uses the result', async () => {
    const dir = await musicDir();
    await writeFile(join(dir, 'nobpm.mp3'), 'x');
    await writeFile(join(dir, 'broken.mp3'), 'x');
    const app = buildServer({ overridesPath: noOverrides, sources: fakeSources(), musicDir: dir });
    const analyze = (id: string) =>
      app.inject({ method: 'POST', url: `/api/analyze/${encodeURIComponent(id)}` });

    const first = await analyze('local:nobpm.mp3');
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({
      id: 'local:nobpm.mp3',
      cached: false,
      analysis: { bpm: 131, key: '4A' },
    });
    expect((await analyze('local:nobpm.mp3')).json()).toMatchObject({ cached: true });

    const res = await app.inject({
      method: 'POST',
      url: '/api/candidates',
      payload: { catalogs: ['local'], request },
    });
    const tracks = (
      res.json() as { tracks: { id: string; bpm?: { bpm: number; source: string } }[] }
    ).tracks;
    expect(tracks.find((t) => t.id === 'local:nobpm.mp3')?.bpm).toMatchObject({
      bpm: 131,
      source: 'analysis',
    });

    expect((await analyze('local:broken.mp3')).statusCode).toBe(422);
    expect((await analyze('local:missing.mp3')).statusCode).toBe(404);
    expect((await analyze('local:../notes.txt')).statusCode).toBe(404);
    const noDir = buildServer({ overridesPath: noOverrides, sources: fakeSources() });
    expect(
      (await noDir.inject({ method: 'POST', url: '/api/analyze/local%3Aa.mp3' })).statusCode,
    ).toBe(404);
  });

  it('handles open, closed, suffix and invalid ranges', () => {
    expect(parseRange(undefined, 10)).toBeUndefined();
    expect(parseRange('bytes=0-', 10)).toEqual({ start: 0, end: 9 });
    expect(parseRange('bytes=3-100', 10)).toEqual({ start: 3, end: 9 });
    expect(parseRange('bytes=-4', 10)).toEqual({ start: 6, end: 9 });
    expect(parseRange('bytes=5-2', 10)).toBe('invalid');
    expect(parseRange('items=1-2', 10)).toBe('invalid');
  });
});
