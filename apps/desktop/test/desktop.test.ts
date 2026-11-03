import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dataLocation, dataPaths, PORTABLE_DATA_FOLDER } from '../src/paths';
import { startServer } from '../src/server';
import { loadSettings, resolveMusicDir, saveSettings } from '../src/settings';

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'batidj-desktop-'));
}

describe('data location', () => {
  it('keeps the data next to the portable .exe', () => {
    const exeDir = join('E:', 'Apps');
    expect(
      dataLocation({ PORTABLE_EXECUTABLE_DIR: exeDir }, '/home/u/.config/AlbumWall-DJ'),
    ).toEqual({
      dir: join(exeDir, PORTABLE_DATA_FOLDER),
      portable: true,
    });
  });

  it("uses Electron's user folder otherwise", () => {
    expect(dataLocation({}, '/home/u/.config/AlbumWall-DJ')).toEqual({
      dir: '/home/u/.config/AlbumWall-DJ',
      portable: false,
    });
  });

  it('puts settings, corrections, caches and the browser profile inside it', () => {
    const paths = dataPaths('/data');
    expect(paths).toEqual({
      settings: join('/data', 'settings.json'),
      overrides: join('/data', 'overrides.json'),
      cache: join('/data', 'cache'),
      browser: join('/data', 'navegador'),
    });
  });
});

describe('settings', () => {
  it('round-trips and ignores missing or broken files', async () => {
    const dir = await tempDir();
    const path = join(dir, 'sub', 'settings.json');
    expect(await loadSettings(path)).toEqual({});
    await saveSettings(path, { musicDir: '/music' });
    expect(await loadSettings(path)).toEqual({ musicDir: '/music' });
    await writeFile(path, '{ not json');
    expect(await loadSettings(path)).toEqual({});
    await writeFile(path, JSON.stringify({ musicDir: 42 }));
    expect(await loadSettings(path)).toEqual({});
  });

  it('uses the saved music folder while it exists, else the system one on a first run', async () => {
    const saved = await tempDir();
    const system = await tempDir();
    expect(resolveMusicDir({ musicDir: saved }, system)).toBe(saved);
    expect(resolveMusicDir({ musicDir: join(saved, 'gone') }, system)).toBeUndefined();
    expect(resolveMusicDir({}, system)).toBe(system);
    expect(resolveMusicDir({}, join(system, 'missing'))).toBeUndefined();
    expect(resolveMusicDir({})).toBeUndefined();
  });
});

describe('startServer', () => {
  async function setup() {
    const dataDir = await tempDir();
    const webDist = await tempDir();
    await writeFile(join(webDist, 'index.html'), '<!doctype html><title>AlbumWall-DJ</title>');
    const musicDir = await tempDir();
    await mkdir(join(musicDir, 'Techno'));
    return { dataDir, webDist, musicDir };
  }

  async function occupy(): Promise<{ server: Server; port: number }> {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    return { server, port: address.port };
  }

  it('serves the app and its API on the loopback interface, with data in the data folder', async () => {
    const { dataDir, webDist, musicDir } = await setup();
    const blocker = await occupy();
    blocker.server.close();
    const server = await startServer({ dataDir, webDist, musicDir, port: blocker.port });
    try {
      expect(server.port).toBe(blocker.port);
      expect(server.url).toBe(`http://127.0.0.1:${blocker.port}/`);
      expect(await (await fetch(server.url)).text()).toContain('<title>AlbumWall-DJ</title>');
      const config = (await (await fetch(`${server.url}api/config`)).json()) as {
        musicDir: string;
      };
      expect(config.musicDir).toBe(musicDir);
      const put = await fetch(`${server.url}api/overrides/local%3Aa.mp3`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ bpm: 128 }),
      });
      expect(put.status).toBe(200);
      expect(JSON.parse(await readFile(dataPaths(dataDir).overrides, 'utf8'))).toEqual({
        'local:a.mp3': { bpm: 128 },
      });
    } finally {
      await server.close();
    }
  });

  it('falls back to a free port when the preferred one is taken', async () => {
    const { dataDir, webDist } = await setup();
    const blocker = await occupy();
    try {
      const server = await startServer({ dataDir, webDist, port: blocker.port });
      expect(server.port).not.toBe(blocker.port);
      const config = (await (await fetch(`${server.url}api/config`)).json()) as {
        musicDir: string | null;
      };
      expect(config.musicDir).toBeNull();
      await server.close();
    } finally {
      blocker.server.close();
    }
  });
});
