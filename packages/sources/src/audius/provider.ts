import {
  correctOctave,
  normalizeStyle,
  parseAnyKey,
  type BpmWindow,
  type CandidateTrack,
} from '@batidj/core';
import type { Cache } from '../cache';
import type { HttpClient } from '../http';
import type {
  CandidateRequest,
  CatalogProvider,
  ProgressListener,
  ProviderResult,
} from '../provider';
import { audiusQueryFor, type AudiusQuery } from './genres';

export const AUDIUS_API_BASE = 'https://api.audius.co/v1';
export const AUDIUS_APP_NAME = 'batidj';

/** The fields of an Audius track object that AlbumWall-DJ reads. */
export interface AudiusTrack {
  id: string;
  title: string;
  genre?: string | null;
  mood?: string | null;
  bpm?: number | null;
  musical_key?: string | null;
  is_custom_bpm?: boolean | null;
  duration: number;
  is_streamable?: boolean | null;
  is_delete?: boolean | null;
  is_stream_gated?: boolean | null;
  is_unlisted?: boolean | null;
  stream_conditions?: unknown;
  permalink?: string | null;
  artwork?: Record<string, string | null | undefined> | null;
  user: { id: string; name: string; handle?: string | null };
}

export interface AudiusProviderOptions {
  http: HttpClient;
  cache?: Cache;
  baseUrl?: string;
  appName?: string;
  pageSize?: number;
  /** Pages fetched per style and BPM window. */
  maxPages?: number;
  /** Tracks outside this length are skipped (Audius has many hour-long DJ mixes). */
  minDurationSec?: number;
  maxDurationSec?: number;
  now?: () => Date;
}

/** Search results are cached this long. */
export const SEARCH_TTL_SEC = 6 * 3600;

type SkipReason = 'unplayable' | 'duration';

/** Maps an Audius track to a candidate, or says why it was skipped. */
export function mapAudiusTrack(
  raw: AudiusTrack,
  style: string | undefined,
  options: {
    minDurationSec: number;
    maxDurationSec: number;
    resolvedAt: string;
    baseUrl?: string;
    appName?: string;
  },
): CandidateTrack | SkipReason {
  if (
    raw.is_streamable === false ||
    raw.is_delete ||
    raw.is_stream_gated ||
    raw.is_unlisted ||
    raw.stream_conditions
  ) {
    return 'unplayable';
  }
  if (!(raw.duration >= options.minDurationSec && raw.duration <= options.maxDurationSec))
    return 'duration';

  const styles: string[] = [];
  for (const s of [style, raw.genre]) {
    const n = s ? normalizeStyle(s) : '';
    if (n && !styles.includes(n)) styles.push(n);
  }
  const track: CandidateTrack = {
    id: `audius:${raw.id}`,
    provider: 'audius',
    uri: `audius:track:${raw.id}`,
    title: raw.title,
    artists: [raw.user.name],
    durationSec: raw.duration,
    styles,
  };
  const image = raw.artwork?.['480x480'];
  if (image) track.imageUrl = image;
  if (raw.permalink) track.externalUrl = `https://audius.co${raw.permalink}`;
  track.streamUrl = `${options.baseUrl ?? AUDIUS_API_BASE}/tracks/${encodeURIComponent(raw.id)}/stream?app_name=${options.appName ?? AUDIUS_APP_NAME}`;
  if (raw.bpm && raw.bpm > 0) {
    const corrected = correctOctave(raw.bpm, styles);
    const key = raw.musical_key ? parseAnyKey(raw.musical_key) : undefined;
    track.bpm = {
      bpm: Math.round(corrected.bpm * 10) / 10,
      ...(key ? { key } : {}),
      source: 'audius',
      confidence: corrected.adjusted ? 0.6 : raw.is_custom_bpm ? 0.9 : 0.75,
      ...(corrected.adjusted ? { octaveAdjusted: true } : {}),
      resolvedAt: options.resolvedAt,
    };
  }
  return track;
}

function windowsToQuery(request: CandidateRequest): (BpmWindow | undefined)[] {
  if (!request.bpmWindows) return [undefined];
  const windows: BpmWindow[] = [...request.bpmWindows];
  // Audius's analysis sometimes reports half tempo (e.g. 87 for drum and bass); fetch those too.
  if (request.allowHalfDouble) {
    for (const w of request.bpmWindows)
      windows.push({ min: Math.floor(w.min / 2), max: Math.ceil(w.max / 2) });
  }
  return windows;
}

/** Free Audius catalog: full MP3 streams, BPM and key from Audius's own audio analysis. */
export class AudiusProvider implements CatalogProvider {
  readonly id = 'audius' as const;
  private readonly baseUrl: string;
  private readonly appName: string;
  private readonly pageSize: number;
  private readonly maxPages: number;
  private readonly minDurationSec: number;
  private readonly maxDurationSec: number;
  private readonly now: () => Date;

  constructor(private readonly options: AudiusProviderOptions) {
    this.baseUrl = options.baseUrl ?? AUDIUS_API_BASE;
    this.appName = options.appName ?? AUDIUS_APP_NAME;
    this.pageSize = options.pageSize ?? 100;
    this.maxPages = options.maxPages ?? 2;
    this.minDurationSec = options.minDurationSec ?? 90;
    this.maxDurationSec = options.maxDurationSec ?? 720;
    this.now = options.now ?? (() => new Date());
  }

  searchUrl(q: AudiusQuery, window: BpmWindow | undefined, offset: number): string {
    const params = new URLSearchParams({ query: q.query, sort_method: 'popular' });
    if (q.genre) params.append('genre', q.genre);
    if (window) {
      params.set('bpm_min', String(window.min));
      params.set('bpm_max', String(window.max));
    }
    params.set('limit', String(this.pageSize));
    params.set('offset', String(offset));
    params.set('app_name', this.appName);
    return `${this.baseUrl}/tracks/search?${params}`;
  }

  /** URL that redirects to the full MP3 of a track (used by the player in phase 3). */
  streamUrl(trackId: string): string {
    const id = trackId.replace(/^audius:/, '');
    return `${this.baseUrl}/tracks/${encodeURIComponent(id)}/stream?app_name=${this.appName}`;
  }

  private async page(url: string): Promise<AudiusTrack[]> {
    const cached = this.options.cache?.get<AudiusTrack[]>(url);
    if (cached) return cached;
    const body = await this.options.http.getJson<{ data?: AudiusTrack[] }>(url);
    const data = body.data ?? [];
    this.options.cache?.set(url, data, SEARCH_TTL_SEC);
    return data;
  }

  async fetchCandidates(
    request: CandidateRequest,
    onProgress?: ProgressListener,
  ): Promise<ProviderResult> {
    const byId = new Map<string, CandidateTrack>();
    const skipped: Record<SkipReason, number> = { unplayable: 0, duration: 0 };
    const resolvedAt = this.now().toISOString();
    const styles: (string | undefined)[] = request.styles.length > 0 ? request.styles : [undefined];

    for (const style of styles) {
      const q = style ? audiusQueryFor(style) : { query: '' };
      const before = byId.size;
      for (const window of windowsToQuery(request)) {
        for (let page = 0; page < this.maxPages; page++) {
          const range = window ? ` ${window.min}–${window.max} BPM` : '';
          onProgress?.(`Audius: ${style ?? 'cualquier estilo'}${range}, página ${page + 1}…`);
          const tracks = await this.page(this.searchUrl(q, window, page * this.pageSize));
          for (const raw of tracks) {
            const mapped = mapAudiusTrack(raw, style, {
              minDurationSec: this.minDurationSec,
              maxDurationSec: this.maxDurationSec,
              resolvedAt,
              baseUrl: this.baseUrl,
              appName: this.appName,
            });
            if (typeof mapped === 'string') skipped[mapped]++;
            else if (!byId.has(mapped.id)) byId.set(mapped.id, mapped);
            else if (style) {
              const existing = byId.get(mapped.id) as CandidateTrack;
              if (!existing.styles.includes(style)) existing.styles.push(normalizeStyle(style));
            }
          }
          if (tracks.length < this.pageSize) break;
        }
      }
      onProgress?.(`Audius: ${byId.size - before} pistas nuevas para ${style ?? 'la sesión'}.`);
    }
    await this.options.cache?.flush();

    const notes = [`Audius: ${byId.size} pistas candidatas.`];
    if (skipped.duration > 0)
      notes.push(
        `Audius: ${skipped.duration} resultados descartados por duración (sesiones largas o fragmentos).`,
      );
    if (skipped.unplayable > 0)
      notes.push(`Audius: ${skipped.unplayable} resultados no reproducibles por la API.`);
    return { tracks: [...byId.values()], notes };
  }
}
