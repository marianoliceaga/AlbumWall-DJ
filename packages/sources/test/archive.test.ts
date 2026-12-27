import { describe, expect, it } from 'vitest';
import {
  archiveAnalysisKey,
  archiveAudioUrl,
  ArchiveProvider,
  HttpClient,
  licenseName,
  mapArchiveItem,
  MemoryCache,
  parseLength,
  type ArchiveMetadata,
} from '../src/index';

const BY = 'http://creativecommons.org/licenses/by/3.0/';
const limits = { minDurationSec: 90, maxDurationSec: 720 };
const release = (names: string[], licenseurl = BY): ArchiveMetadata => ({
  metadata: { licenseurl },
  files: names.map((name) => ({ name, format: 'VBR MP3', length: '300' })),
});

describe('Internet Archive', () => {
  it('accepts only licences that allow commercial use and remixing', () => {
    expect(licenseName(BY)).toBe('CC BY 3.0');
    expect(licenseName('https://creativecommons.org/licenses/by-sa/4.0/')).toBe('CC BY-SA 4.0');
    expect(licenseName('http://creativecommons.org/publicdomain/zero/1.0/')).toBe('CC0 1.0');
    expect(licenseName('http://creativecommons.org/publicdomain/mark/1.0/')).toBe(
      'Dominio público',
    );
    for (const kind of ['by-nc', 'by-nd', 'by-nc-sa', 'by-nc-nd'])
      expect(licenseName(`http://creativecommons.org/licenses/${kind}/3.0/`)).toBeUndefined();
    expect(licenseName('')).toBeUndefined();
  });

  it('reads lengths in seconds or as a clock', () => {
    expect(parseLength('269.6')).toBe(269.6);
    expect(parseLength('4:29')).toBe(269);
    expect(parseLength('1:02:33')).toBe(3753);
    expect(parseLength(undefined)).toBe(0);
    expect(parseLength('n/a')).toBe(0);
  });

  it('takes each track once, in its best format', () => {
    const item: ArchiveMetadata = {
      metadata: { licenseurl: BY },
      files: [
        { name: '01 Uno.flac', format: 'Flac', source: 'original', title: 'Uno', length: '300' },
        { name: '01 Uno.mp3', format: 'VBR MP3', source: 'derivative', original: '01 Uno.flac' },
        { name: '01 Uno.ogg', format: 'Ogg Vorbis', source: 'derivative', original: '01 Uno.flac' },
        { name: '02_Dos.wav', format: 'WAVE', length: '4:00' },
        { name: '02_Dos.mp3', format: '128Kbps MP3', length: '4:00' },
        { name: 'jingle.mp3', format: 'VBR MP3', length: '20' },
        { name: 'cover.jpg', format: 'JPEG' },
      ],
    };
    const tracks = mapArchiveItem({ identifier: 'rel', creator: 'Net' }, item, 'Techno', limits);
    expect(tracks).toMatchObject([
      {
        id: 'archive:rel/01 Uno.mp3',
        title: 'Uno',
        artists: ['Net'],
        durationSec: 300,
        license: 'CC BY 3.0',
        styles: ['techno'],
        externalUrl: 'https://archive.org/details/rel',
      },
      { id: 'archive:rel/02_Dos.mp3', title: '02 Dos', durationSec: 240 },
    ]);
    const nc = release(['a.mp3'], 'http://creativecommons.org/licenses/by-nc/3.0/');
    expect(mapArchiveItem({ identifier: 'rel' }, nc, 'techno', limits)).toEqual([]);
  });

  it('only builds addresses of the Archive', () => {
    expect(archiveAudioUrl('archive:rel/dir/01 Uno #1.mp3')).toBe(
      'https://archive.org/download/rel/dir/01%20Uno%20%231.mp3',
    );
    for (const id of ['archive:../x/a.mp3', 'archive:rel/../a.mp3', 'archive:rel', 'local:a.mp3'])
      expect(archiveAudioUrl(id)).toBeUndefined();
  });

  it('mixes the releases of a style and fills in stored analyses', async () => {
    const urls: string[] = [];
    const many = Array.from({ length: 30 }, (_, i) => `${i}.mp3`);
    const http = new HttpClient({
      sleep: async () => {},
      maxRetries: 0,
      fetch: async (url) => {
        urls.push(url);
        const broken = url.endsWith('/metadata/broken');
        return {
          ok: !broken,
          status: broken ? 503 : 200,
          headers: { get: () => null },
          json: async () =>
            url.includes('advancedsearch')
              ? {
                  response: {
                    docs: ['long', 'broken', 'short'].map((identifier) => ({
                      identifier,
                      licenseurl: BY,
                    })),
                  },
                }
              : release(url.endsWith('/long') ? many : ['only.mp3']),
        };
      },
    });
    const analyses = new MemoryCache();
    analyses.set(archiveAnalysisKey('archive:short/only.mp3'), {
      bpm: 174,
      bpmConfidence: 0.9,
      keyConfidence: 0,
      analyzedAt: '2026-12-27T00:00:00.000Z',
    });
    const provider = new ArchiveProvider({ http, analyses });
    const { tracks } = await provider.fetchCandidates({
      styles: ['Drum & Bass'],
      allowHalfDouble: true,
    });
    expect(tracks).toHaveLength(16);
    expect(tracks[1]).toMatchObject({ id: 'archive:short/only.mp3', bpm: { bpm: 174 } });
    expect(tracks[0]?.bpm).toBeUndefined();
    expect(new URL(urls[0] as string).searchParams.get('q')).toContain('subject:(drum AND bass)');
  });
});
