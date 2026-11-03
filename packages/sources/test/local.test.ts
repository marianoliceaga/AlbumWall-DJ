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

/** An ID3v2 tag with text frames; `TXXX:Name` keys become user-defined frames. */
function id3Tag(tags: Record<string, string>, version: 3 | 4 = 3): Buffer {
  const size4 = (n: number) => [(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f];
  const frames = Object.entries(tags).map(([key, text]) => {
    const [id, description] = key.split(':') as [string, string | undefined];
    const data = Buffer.concat([
      Buffer.from([version === 4 ? 3 : 0]),
      ...(description !== undefined ? [Buffer.from(description, 'latin1'), Buffer.from([0])] : []),
      Buffer.from(text, version === 4 ? 'utf8' : 'latin1'),
    ]);
    const header = Buffer.alloc(10);
    header.write(id, 0, 'latin1');
    if (version === 4) header.set(size4(data.length), 4);
    else header.writeUInt32BE(data.length, 4);
    return Buffer.concat([header, data]);
  });
  const body = Buffer.concat(frames);
  return Buffer.concat([
    Buffer.from('ID3'),
    Buffer.from([version, 0, 0, ...size4(body.length)]),
    body,
  ]);
}

/** A tiny but valid MP3: an ID3v2 tag followed by silent MPEG-1 Layer III frames. */
function mp3WithTags(tags: Record<string, string>, frames = 100, version: 3 | 4 = 3): Buffer {
  const frame = Buffer.alloc(417);
  frame.set([0xff, 0xfb, 0x90, 0x00]); // MPEG-1 Layer III, 128 kbit/s, 44.1 kHz
  return Buffer.concat([id3Tag(tags, version), ...Array.from({ length: frames }, () => frame)]);
}

/** A short silent WAV with an ID3 chunk, as DJ software writes tags into WAV files. */
function wavWithTags(tags: Record<string, string>, version: 3 | 4 = 3, chunkId = 'id3 '): Buffer {
  const chunk = (id: string, data: Buffer) => {
    const header = Buffer.alloc(8);
    header.write(id, 0, 'latin1');
    header.writeUInt32LE(data.length, 4);
    return Buffer.concat([header, data, Buffer.alloc(data.length % 2)]);
  };
  const rate = 22050;
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(1, 0); // PCM
  fmt.writeUInt16LE(1, 2); // mono
  fmt.writeUInt32LE(rate, 4);
  fmt.writeUInt32LE(rate * 2, 8);
  fmt.writeUInt16LE(2, 12);
  fmt.writeUInt16LE(16, 14);
  const body = Buffer.concat([
    Buffer.from('WAVE'),
    chunk('fmt ', fmt),
    chunk('data', Buffer.alloc(rate * 2 * 2)),
    chunk(chunkId, id3Tag(tags, version)),
  ]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 'latin1');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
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

describe('readTags: BPM and key in MP3 and WAV alike', () => {
  const cases: [string, Record<string, string>, 3 | 4, number, string][] = [
    ['ID3v2.3, Camelot', { TBPM: '124', TKEY: '8A' }, 3, 124, '8A'],
    ['ID3v2.4, decimal tempo', { TBPM: '123.97', TKEY: 'Am' }, 4, 123.97, 'Am'],
    ['decimal comma, Open Key', { TBPM: '127,5', TKEY: '1m' }, 4, 127.5, '1m'],
    ['custom fields only', { 'TXXX:BPM': '125', 'TXXX:INITIALKEY': '5A' }, 3, 125, '5A'],
    ['custom fields, other spelling', { 'TXXX:bpm': '126.5', 'TXXX:KEY': 'F#m' }, 4, 126.5, 'F#m'],
  ];

  it.each(cases)('%s', async (_name, tags, version, bpm, key) => {
    const root = await library({
      'a.mp3': mp3WithTags(tags, 20, version),
      'b.wav': wavWithTags(tags, version),
      'c.wav': wavWithTags(tags, version, 'ID3 '),
    });
    for (const file of ['a.mp3', 'b.wav', 'c.wav'])
      expect(await readTags(join(root, file))).toMatchObject({ bpm, key });
  });

  it('feeds tagged WAV files into the library like MP3s, with their tempo and Camelot key', async () => {
    const root = await library({
      'House/Kerri - Rain.wav': wavWithTags({ TBPM: '122.4', TKEY: 'Am', TCON: 'Deep House' }),
      'House/Kerri - Sun.mp3': mp3WithTags({ 'TXXX:BPM': '124', 'TXXX:INITIALKEY': '9A' }),
    });
    const provider = new LocalLibraryProvider(root);
    const result = await provider.fetchCandidates(request);
    const byTitle = Object.fromEntries(result.tracks.map((t) => [t.title, t.bpm]));
    expect(byTitle.Rain).toMatchObject({ bpm: 122.4, key: '8A', source: 'tags' });
    expect(byTitle.Sun).toMatchObject({ bpm: 124, key: '9A', source: 'tags' });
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
