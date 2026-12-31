import {
  normalizeStyle,
  withAnalysis,
  type AudioAnalysisSummary,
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

const ARCHIVE_BASE = 'https://archive.org';
/** Search results and file lists are cached this long. */
const TTL_SEC = 24 * 3600;
/** Releases looked into per style, and tracks taken from them (each one has to be analyzed). */
export const ITEMS_PER_STYLE = 12;
export const TRACKS_PER_STYLE = 16;
const MAX_STYLES = 6;

/** Licences that allow commercial use and adaptation (never NC or ND). */
const LICENSE_FILTER =
  'licenseurl:(*creativecommons.org\\/licenses\\/by\\/* OR *creativecommons.org\\/licenses\\/by-sa\\/*' +
  ' OR *creativecommons.org\\/publicdomain\\/*)';

type Field = string | string[] | undefined;

interface SearchDoc {
  identifier?: string;
  title?: Field;
  creator?: Field;
  licenseurl?: Field;
}

interface ArchiveFile {
  name?: string;
  format?: string;
  source?: string;
  original?: string;
  title?: string;
  creator?: string;
  artist?: string;
  length?: string;
}

export interface ArchiveMetadata {
  is_dark?: boolean;
  metadata?: { licenseurl?: Field; creator?: Field };
  files?: ArchiveFile[];
}

const first = (value: Field): string => (Array.isArray(value) ? value[0] : value)?.trim() ?? '';

/** "CC BY 4.0", "CC0 1.0"… for an accepted licence; undefined for any other (NC, ND, unknown). */
export function licenseName(url: string): string | undefined {
  const m = /creativecommons\.org\/(licenses|publicdomain)\/([a-z-]+)\/(?:([\d.]+))?/i.exec(url);
  if (!m) return undefined;
  const version = m[3] ? ` ${m[3]}` : '';
  switch (`${m[1]}/${m[2]}`.toLowerCase()) {
    case 'licenses/by':
      return `CC BY${version}`;
    case 'licenses/by-sa':
      return `CC BY-SA${version}`;
    case 'publicdomain/zero':
      return `CC0${version}`;
    case 'publicdomain/mark':
      return 'Dominio público';
    default:
      return undefined;
  }
}

/** Seconds from "269.6", "4:29" or "1:02:33". */
export function parseLength(text: string | undefined): number {
  const seconds = (text ?? '').split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
  return Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
}

/** How good a file is for playing: MP3 at a decent rate first; 0 is not usable audio. */
function formatRank(format: string | undefined): number {
  const f = (format ?? '').toLowerCase();
  if (f.includes('mp3')) return f.includes('64kbps') ? 1 : f.includes('128kbps') ? 3 : 6;
  if (f.includes('flac')) return 5;
  return f === 'wave' ? 2 : 0;
}

/** Address of the audio of an "archive:item/file" id; undefined when the id is not one. */
export function archiveAudioUrl(id: string): string | undefined {
  const m = /^archive:([\w.-]+)\/(.+)$/.exec(id);
  if (!m) return undefined;
  const path = (m[2] as string).split('/');
  if ([m[1], ...path].some((s) => !s || s === '.' || s === '..')) return undefined;
  return `${ARCHIVE_BASE}/download/${m[1]}/${path.map(encodeURIComponent).join('/')}`;
}

/** Where the analysis of a track of the Archive is stored (its files do not change). */
export const archiveAnalysisKey = (id: string): string => `analysis:${id}`;

/** The playable tracks of a release, each in its best format. */
export function mapArchiveItem(
  doc: SearchDoc,
  item: ArchiveMetadata,
  style: string | undefined,
  limits: { minDurationSec: number; maxDurationSec: number },
): CandidateTrack[] {
  // The licence is checked again on the release itself.
  const license = licenseName(first(item.metadata?.licenseurl));
  if (!doc.identifier || !license || item.is_dark) return [];
  const files = item.files ?? [];
  const byName = new Map(files.map((f) => [f.name ?? '', f]));
  // By name without extension: a release may hold the same track in several formats.
  const best = new Map<string, { file: ArchiveFile; original: ArchiveFile }>();
  for (const file of files) {
    const rank = formatRank(file.format);
    if (!file.name || rank === 0) continue;
    const original =
      (file.source === 'derivative' && file.original && byName.get(file.original)) || file;
    const key = (original.name ?? file.name).replace(/\.[^./]+$/, '').toLowerCase();
    if (rank > formatRank(best.get(key)?.file.format)) best.set(key, { file, original });
  }
  const tracks: CandidateTrack[] = [];
  for (const { file, original } of best.values()) {
    const durationSec = parseLength(file.length) || parseLength(original.length);
    if (durationSec < limits.minDurationSec || durationSec > limits.maxDurationSec) continue;
    const id = `archive:${doc.identifier}/${file.name}`;
    if (!archiveAudioUrl(id)) continue;
    const fileTitle = (original.name?.split('/').pop() ?? '')
      .replace(/\.[^.]+$/, '')
      .replace(/_/g, ' ');
    const artist = original.creator || original.artist || first(doc.creator);
    tracks.push({
      id,
      provider: 'archive',
      uri: id,
      title: original.title?.trim() || fileTitle.trim(),
      artists: artist ? [artist.trim()] : [],
      durationSec: Math.round(durationSec * 10) / 10,
      externalUrl: `${ARCHIVE_BASE}/details/${doc.identifier}`,
      license,
      styles: style ? [normalizeStyle(style)] : [],
    });
  }
  return tracks;
}

export interface ArchiveProviderOptions {
  http: HttpClient;
  cache?: Cache;
  /** Stored audio analyses: the Archive has no BPM or key of its own. */
  analyses?: Cache;
  minDurationSec?: number;
  maxDurationSec?: number;
}

/**
 * Music of the Internet Archive under licences that allow commercial use and remixing, found by
 * style. Its tracks come without BPM until their audio is analyzed.
 */
export class ArchiveProvider implements CatalogProvider {
  readonly id = 'archive' as const;

  constructor(private readonly options: ArchiveProviderOptions) {}

  searchUrl(style: string | undefined): string {
    // Plain words only: the query language's operators are removed.
    const words = normalizeStyle(style ?? 'electronic')
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .split(/\s+/)
      .filter((w) => w && w !== 'and' && w !== 'or' && w !== 'not');
    const params = new URLSearchParams({
      q: `subject:(${words.join(' AND ')}) AND mediatype:audio AND (collection:netlabels OR collection:opensource_audio) AND ${LICENSE_FILTER}`,
      rows: String(ITEMS_PER_STYLE),
      page: '1',
      output: 'json',
    });
    params.append('sort[]', 'downloads desc');
    for (const field of ['identifier', 'title', 'creator', 'licenseurl'])
      params.append('fl[]', field);
    return `${ARCHIVE_BASE}/advancedsearch.php?${params}`;
  }

  private async get<T>(url: string): Promise<T> {
    const cached = this.options.cache?.get<T>(url);
    if (cached) return cached;
    const body = await this.options.http.getJson<T>(url);
    this.options.cache?.set(url, body, TTL_SEC);
    return body;
  }

  async fetchCandidates(
    request: CandidateRequest,
    onProgress?: ProgressListener,
  ): Promise<ProviderResult> {
    const { minDurationSec = 90, maxDurationSec = 720 } = this.options;
    const styles = request.styles.length > 0 ? request.styles.slice(0, MAX_STYLES) : [undefined];
    const byId = new Map<string, CandidateTrack>();
    for (const style of styles) {
      onProgress?.(`Internet Archive: ${style ?? 'cualquier estilo'}…`);
      const found = await this.get<{ response?: { docs?: SearchDoc[] } }>(this.searchUrl(style));
      const docs = (found.response?.docs ?? []).filter(
        (doc) => doc.identifier && licenseName(first(doc.licenseurl)),
      );
      const releases = await Promise.all(
        docs.map(async (doc) => {
          const url = `${ARCHIVE_BASE}/metadata/${encodeURIComponent(doc.identifier as string)}`;
          try {
            const item = await this.get<ArchiveMetadata>(url);
            return mapArchiveItem(doc, item, style, { minDurationSec, maxDurationSec });
          } catch {
            return []; // One release that cannot be read does not spoil the search.
          }
        }),
      );
      // One track of each release in turn, so that a long release does not take every place.
      let taken = 0;
      for (let i = 0; taken < TRACKS_PER_STYLE && releases.some((r) => r.length > i); i++) {
        for (const track of releases.map((r) => r[i])) {
          if (!track || taken >= TRACKS_PER_STYLE) continue;
          taken++;
          const existing = byId.get(track.id);
          if (existing) existing.styles = [...new Set([...existing.styles, ...track.styles])];
          else byId.set(track.id, track);
        }
      }
    }
    await this.options.cache?.flush();
    const tracks = [...byId.values()].map((track) => {
      const analysis = this.options.analyses?.get<AudioAnalysisSummary>(
        archiveAnalysisKey(track.id),
      );
      return analysis ? withAnalysis(track, analysis) : track;
    });
    const notes = [
      `Internet Archive: ${tracks.length} pistas con licencia Creative Commons o de dominio público.`,
    ];
    if (request.styles.length > MAX_STYLES)
      notes.push(`Internet Archive: solo se buscaron los primeros ${MAX_STYLES} estilos.`);
    return { tracks, notes };
  }
}
