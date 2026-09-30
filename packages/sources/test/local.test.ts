import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  LocalLibraryProvider,
  MemoryCache,
  readTags,
  titleFromFileName,
  type LocalTrackMetadata,
} from '../src/index';

const request = { styles: [], allowHalfDouble: true };

/** A tiny but valid MP3: an ID3v2.3 tag followed by silent MPEG-1 Layer III frames. */
function mp3WithTags(tags: Record<string, string>, frames = 100): Buffer {
  const textFrames = Object.entries(tags).map(([id, text]) => {
    const data = Buffer.concat([Buffer.from([0]), Buffer.from(text, 'latin1')]);
    const header = Buffer.alloc(10);
    header.write(id, 0, 'latin1');
    header.writeUInt32BE(data.length, 4);
    return Buffer.concat([header, data]);
  });
  const body = Buffer.concat(textFrames);
  const size = body.length;
  const syncsafe = [(size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f];
  const id3 = Buffer.concat([Buffer.from('ID3'), Buffer.from([3, 0, 0, ...syncsafe]), body]);
  const frame = Buffer.alloc(417);
  frame.set([0xff, 0xfb, 0x90, 0x00]); // MPEG-1 Layer III, 128 kbit/s, 44.1 kHz
  return Buffer.concat([id3, ...Array.from({ length: frames }, () => frame)]);
}

async function library(files: Record<string, Buffer | string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'batidj-music-'));
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(join(root, rel, '..'), { recursive: true });
    await writeFile(join(root, rel), content);
  }
  return root;
}

describe('titleFromFileName', () => {
  it('splits "Artist - Title" and drops track numbers', () => {
    expect(titleFromFileName('/m/01 - Kerri Chandler - Rain.mp3')).toEqual({
      artist: 'Kerri Chandler',
      title: 'Rain',
    });
    expect(titleFromFileName('/m/Rain.flac')).toEqual({ title: 'Rain' });
  });
});

describe('readTags', () => {
  it('reads BPM, key, genre and duration from a real MP3', async () => {
    const root = await library({
      'song.mp3': mp3WithTags({
        TIT2: 'Rain',
        TPE1: 'Kerri',
        TCON: 'Deep House',
        TBPM: '122',
        TKEY: 'Am',
      }),
    });
    const meta = await readTags(join(root, 'song.mp3'));
    expect(meta).toMatchObject({
      title: 'Rain',
      artist: 'Kerri',
      genres: ['Deep House'],
      bpm: 122,
      key: 'Am',
    });
    expect(meta.durationSec).toBeCloseTo(2.61, 1);
  });
});

describe('LocalLibraryProvider', () => {
  it('turns audio files into candidates, with folders as styles', async () => {
    const root = await library({
      'House/Deep/01 - Artist A - Night.mp3': 'x',
      'Techno/Artist B - Pulse.flac': 'x',
      'notes.txt': 'x',
      'broken.mp3': 'x',
      'nobpm.m4a': 'x',
    });
    const meta: Record<string, LocalTrackMetadata> = {
      'Night.mp3': { genres: ['Deep House; Soulful'], bpm: 61, key: '8A', durationSec: 300 },
      'Pulse.flac': {
        title: 'Pulse (Original Mix)',
        artist: 'B',
        genres: [],
        bpm: 130,
        key: 'F minor',
        durationSec: 400,
      },
      'nobpm.m4a': { genres: [], durationSec: 200 },
    };
    const provider = new LocalLibraryProvider(root, {
      readMetadata: async (path) => {
        const entry = Object.entries(meta).find(([suffix]) => path.endsWith(suffix));
        if (!entry) throw new Error('unreadable');
        return entry[1];
      },
      now: () => new Date('2026-09-27T00:00:00Z'),
    });
    const result = await provider.fetchCandidates(request);
    expect(result.tracks.map((t) => t.id)).toEqual([
      'local:House/Deep/01 - Artist A - Night.mp3',
      'local:Techno/Artist B - Pulse.flac',
      'local:nobpm.m4a',
    ]);
    const [night, pulse, nobpm] = result.tracks;
    expect(night).toMatchObject({
      provider: 'local',
      title: 'Night',
      artists: ['Artist A'],
      styles: ['deep house', 'soulful', 'house', 'deep'],
      bpm: { bpm: 122, key: '8A', source: 'tags', octaveAdjusted: true, confidence: 0.6 },
    });
    expect(pulse).toMatchObject({
      title: 'Pulse (Original Mix)',
      artists: ['B'],
      styles: ['techno'],
      bpm: { bpm: 130, key: '4A' },
    });
    expect(nobpm?.bpm).toBeUndefined();
    expect(result.notes).toEqual([
      `Archivos locales: 3 pistas en «${root}».`,
      'Archivos locales: 1 pistas sin BPM en las etiquetas (calcúlalo con «batidj analyze»).',
      'Archivos locales: 1 archivos no se han podido leer.',
    ]);
  });

  it('caches tags by file identity', async () => {
    const root = await library({ 'a.mp3': 'x' });
    let reads = 0;
    const provider = new LocalLibraryProvider(root, {
      cache: new MemoryCache(),
      readMetadata: async () => {
        reads++;
        return { genres: [], bpm: 120, durationSec: 200 };
      },
    });
    await provider.fetchCandidates(request);
    await provider.fetchCandidates(request);
    expect(reads).toBe(1);
  });

  it('explains a missing folder', async () => {
    await expect(new LocalLibraryProvider('/no/such/dir').fetchCandidates(request)).rejects.toThrow(
      'No se puede leer la carpeta de música «/no/such/dir».',
    );
  });
});
