import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseSessionInput, planMix } from '@batidj/core';
import {
  AudiusProvider,
  audiusQueryFor,
  HttpClient,
  loadCandidates,
  mapAudiusTrack,
  MemoryCache,
  type AudiusTrack,
  type FetchLike,
} from '../src/index';

function fixture(name: string): AudiusTrack[] {
  return (
    JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')) as {
      data: AudiusTrack[];
    }
  ).data;
}

const TECHNO = fixture('audius-techno-125-132.json');
const HALF = fixture('audius-techno-half.json');
const LATIN = fixture('audius-latin-reggaeton.json');

/** Serves the recorded pages by genre and BPM window; everything else is empty. */
function recordedAudius() {
  const urls: string[] = [];
  const fetch: FetchLike = async (url) => {
    urls.push(url);
    const params = new URL(url).searchParams;
    const offset = Number(params.get('offset'));
    let data: AudiusTrack[] = [];
    if (offset === 0 && params.get('genre') === 'Techno') {
      data = Number(params.get('bpm_min')) >= 100 ? TECHNO : HALF;
    } else if (
      offset === 0 &&
      params.get('genre') === 'Latin' &&
      params.get('query') === 'reggaeton'
    ) {
      data = LATIN;
    }
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ data }) };
  };
  const http = new HttpClient({ fetch, sleep: async () => {}, minIntervalMs: 0 });
  return { http, urls };
}

const options = { minDurationSec: 90, maxDurationSec: 720, resolvedAt: '2026-09-27T00:00:00.000Z' };

describe('audiusQueryFor', () => {
  it('uses Audius genres, parent genres plus text, or text alone', () => {
    expect(audiusQueryFor('techno')).toEqual({ genre: 'Techno', query: '' });
    expect(audiusQueryFor('Drum & Bass')).toEqual({ genre: 'Drum & Bass', query: '' });
    expect(audiusQueryFor('tech-house')).toEqual({ genre: 'Tech House', query: '' });
    expect(audiusQueryFor('hip hop')).toEqual({ genre: 'Hip-Hop/Rap', query: '' });
    expect(audiusQueryFor('Reggaetón')).toEqual({ genre: 'Latin', query: 'reggaeton' });
    expect(audiusQueryFor('nu disco')).toEqual({ genre: 'Disco', query: 'nu disco' });
    expect(audiusQueryFor('synthwave')).toEqual({ query: 'synthwave' });
    expect(audiusQueryFor('Cumbia Villera')).toEqual({ genre: 'Latin', query: 'cumbia' });
    expect(audiusQueryFor('trap')).toEqual({ genre: 'Trap', query: '' });
    expect(audiusQueryFor('trap latino')).toEqual({ query: 'trap latino' });
    expect(audiusQueryFor('Hipnotic Techno')).toEqual({ genre: 'Techno', query: 'hypnotic' });
    expect(audiusQueryFor('tribal house')).toEqual({ genre: 'House', query: 'tribal' });
    expect(audiusQueryFor('Rock')).toEqual({ genre: 'Rock', query: '' });
  });
});

describe('mapAudiusTrack', () => {
  it('maps metadata, key and attribution link', () => {
    const raw = TECHNO.find((t) => t.duration < 600 && t.musical_key === 'E minor') as AudiusTrack;
    const track = mapAudiusTrack(raw, 'techno', options);
    expect(track).toMatchObject({
      id: `audius:${raw.id}`,
      provider: 'audius',
      artists: [raw.user.name],
      durationSec: raw.duration,
      styles: ['techno'],
      externalUrl: `https://audius.co${raw.permalink}`,
      bpm: { bpm: raw.bpm, key: '9A', source: 'audius', confidence: 0.75 },
    });
  });

  it('doubles half-tempo analyses for the style and lowers confidence', () => {
    const raw = HALF.find((t) => t.duration >= 90 && t.duration <= 720) as AudiusTrack;
    const track = mapAudiusTrack(raw, 'techno', options);
    expect(typeof track).toBe('object');
    if (typeof track === 'string') return;
    expect(track.bpm?.bpm).toBeCloseTo((raw.bpm as number) * 2, 1);
    expect(track.bpm).toMatchObject({ octaveAdjusted: true, confidence: 0.6 });
  });

  it('skips DJ mixes, fragments and gated tracks', () => {
    const mix = TECHNO.find((t) => t.duration > 3000) as AudiusTrack;
    expect(mapAudiusTrack(mix, 'techno', options)).toBe('duration');
    expect(
      mapAudiusTrack({ ...mix, duration: 300, is_stream_gated: true }, 'techno', options),
    ).toBe('unplayable');
    expect(mapAudiusTrack({ ...mix, duration: 300, is_streamable: false }, 'techno', options)).toBe(
      'unplayable',
    );
  });
});

describe('AudiusProvider', () => {
  it('builds search URLs with genre, BPM window and app name', () => {
    const provider = new AudiusProvider({ http: recordedAudius().http });
    const url = new URL(
      provider.searchUrl({ genre: 'Techno', query: '' }, { min: 125, max: 132 }, 100),
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      query: '',
      sort_method: 'popular',
      genre: 'Techno',
      bpm_min: '125',
      bpm_max: '132',
      limit: '100',
      offset: '100',
      app_name: 'batidj',
    });
    expect(provider.streamUrl('audius:abc')).toBe(
      'https://api.audius.co/v1/tracks/abc/stream?app_name=batidj',
    );
  });

  it('fetches every window, including half tempo, and caches pages', async () => {
    const { http, urls } = recordedAudius();
    const cache = new MemoryCache();
    const provider = new AudiusProvider({ http, cache });
    const request = {
      styles: ['techno'],
      bpmWindows: [{ min: 125, max: 132 }],
      allowHalfDouble: true,
    };
    const first = await provider.fetchCandidates(request);
    const windows = urls.map((u) => new URL(u).searchParams.get('bpm_min'));
    expect(windows).toEqual(['125', '62']);
    const songs = [...TECHNO, ...HALF].filter(
      (t) => t.duration >= 90 && t.duration <= 720 && t.is_streamable !== false,
    ).length;
    expect(first.tracks).toHaveLength(songs);
    expect(first.notes[0]).toBe(`Audius: ${songs} pistas candidatas.`);
    expect(first.notes).toContain('Audius: 1 resultados no reproducibles por la API.');

    await provider.fetchCandidates(request);
    expect(urls).toHaveLength(2);
  });

  it('feeds the planner end to end', async () => {
    const parsed = parseSessionInput(
      { styles: 'techno', bpm: '125-132', duration: '30m' },
      { seed: 4 },
    );
    if (!parsed.ok) throw new Error('bad spec');
    const { tracks, notes } = await loadCandidates(parsed.value, [
      new AudiusProvider({ http: recordedAudius().http }),
    ]);
    expect(notes.length).toBeGreaterThan(0);
    const plan = planMix(parsed.value, tracks);
    expect(plan.entries.length).toBeGreaterThan(3);
    for (const e of plan.entries) {
      expect(e.track.provider).toBe('audius');
      expect(e.effectiveBpm).toBeGreaterThanOrEqual(125);
      expect(e.effectiveBpm).toBeLessThanOrEqual(132);
    }
  });

  it('searches substyles through their parent genre', async () => {
    const { http, urls } = recordedAudius();
    const result = await new AudiusProvider({ http }).fetchCandidates({
      styles: ['reggaeton'],
      allowHalfDouble: false,
    });
    expect(new URL(urls[0] as string).searchParams.get('genre')).toBe('Latin');
    expect(result.tracks.length).toBeGreaterThan(0);
    expect(result.tracks.every((t) => t.styles[0] === 'reggaeton')).toBe(true);
  });
});
