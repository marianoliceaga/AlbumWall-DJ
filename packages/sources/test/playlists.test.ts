import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { listPlaylists, LocalLibraryProvider, parseM3U, readPlaylists } from '../src/index';

let root: string;
const file = (name: string) => join(root, name);

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'albumwall-playlists-'));
  await mkdir(file('House/Deep'), { recursive: true });
  await mkdir(file('Listas'));
  for (const name of ['uno.mp3', 'House/Deep/dos.mp3', 'canción.mp3', 'fuera.mp3'])
    await writeFile(file(name), 'x');
  await writeFile(
    file('Listas/Fiesta.m3u8'),
    [
      '\uFEFF#EXTM3U',
      '#EXTINF:300,Uno',
      '../UNO.mp3',
      '..\\House\\Deep\\dos.mp3',
      pathToFileURL(file('canción.mp3')).href,
      'https://example.com/radio',
      '../../otra carpeta/tres.mp3',
      '',
    ].join('\r\n'),
  );
  // Older programs write .m3u in the Windows code page.
  await writeFile(file('vieja.m3u'), Buffer.from('canción.mp3\r\n', 'latin1'));
});

describe('playlists of the music folder', () => {
  it('lists the M3U files by name', async () => {
    expect(await listPlaylists(root)).toEqual([
      { id: 'Listas/Fiesta.m3u8', name: 'Fiesta' },
      { id: 'vieja.m3u', name: 'vieja' },
    ]);
  });

  it('matches relative, Windows and file addresses, whatever the case', async () => {
    const tracks = await readPlaylists(root, ['Listas/Fiesta.m3u8']);
    expect(tracks.has('local:uno.mp3')).toBe(true);
    expect(tracks.has('local:House/Deep/dos.mp3')).toBe(true);
    expect(tracks.has('local:canción.mp3')).toBe(true);
    expect(tracks.has('local:fuera.mp3')).toBe(false);
    expect(tracks.size).toBe(4);
    expect((await readPlaylists(root, ['vieja.m3u'])).has('local:canción.mp3')).toBe(true);
  });

  it('never reads a file that is not one of the listed playlists', async () => {
    await expect(readPlaylists(root, ['../secreto.m3u'])).rejects.toThrow('No se encuentra');
    await expect(readPlaylists(root, ['uno.mp3'])).rejects.toThrow('No se encuentra');
  });

  it('keeps Windows drive paths as they are', () => {
    expect(parseM3U('D:\\Musica\\a.mp3', '/x')).toHaveLength(1);
    expect(parseM3U('D:\\Musica\\a.mp3', '/x')[0]).toMatch(/^D:/);
  });

  it('marks the rest of the folder as stand-ins', async () => {
    const provider = new LocalLibraryProvider(root, {
      readMetadata: async (path) => ({
        genres: path.includes('dos') ? ['Deep House'] : [],
        durationSec: 300,
        bpm: 122,
      }),
    });
    const { tracks, notes } = await provider.fetchCandidates({
      styles: [],
      allowHalfDouble: true,
      playlists: ['Listas/Fiesta.m3u8'],
    });
    expect(tracks.filter((t) => t.fallback).map((t) => t.id)).toEqual(['local:fuera.mp3']);
    expect(notes.join(' ')).toContain('Playlists: 3 pistas');
    expect(notes.join(' ')).toContain('1 archivos no están');
    // The family of its genre is a style too; without any genre, that is said.
    const dos = tracks.find((t) => t.id.endsWith('dos.mp3'));
    expect(dos?.styles).toEqual(expect.arrayContaining(['deep house', 'house']));
    expect(dos?.genreUnknown).toBeUndefined();
    expect(tracks.find((t) => t.id === 'local:uno.mp3')?.genreUnknown).toBe(true);
  });
});
