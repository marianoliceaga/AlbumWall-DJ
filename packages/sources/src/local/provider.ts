import { readdir, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import {
  correctOctave,
  genreFamily,
  normalizeStyle,
  parseAnyKey,
  withAnalysis,
  type AudioAnalysisSummary,
  type CandidateTrack,
} from '@batidj/core';
import type { Cache } from '../cache';
import { analysisKey } from './analysis';
import { readPlaylists } from './playlists';
import type {
  CandidateRequest,
  CatalogProvider,
  ProgressListener,
  ProviderResult,
} from '../provider';

export const AUDIO_EXTENSIONS = [
  '.mp3',
  '.flac',
  '.m4a',
  '.aac',
  '.ogg',
  '.opus',
  '.wav',
  '.aif',
  '.aiff',
];

/** Tags AlbumWall-DJ reads from an audio file. */
export interface LocalTrackMetadata {
  title?: string;
  artist?: string;
  genres: string[];
  bpm?: number;
  key?: string;
  durationSec?: number;
}

export type MetadataReader = (path: string) => Promise<LocalTrackMetadata>;

type NativeTags = Record<string, readonly { id: string; value: unknown }[]>;

/** Field names (lowercase, without "TXXX:" or iTunes "----:" prefixes) that hold the tempo or key. */
const BPM_FIELDS = ['tbpm', 'bpm', 'tmpo', 'tempo'];
const KEY_FIELDS = ['tkey', 'initialkey', 'initial key', 'key'];

/** First value of any of `fields` in any tag format (ID3 in MP3 or WAV, Vorbis, MP4, APE…). */
function nativeValue(native: NativeTags, fields: readonly string[]): string | undefined {
  for (const field of fields) {
    for (const tags of Object.values(native)) {
      for (const tag of tags) {
        const id = tag.id
          .toLowerCase()
          .replace(/^txxx:/, '')
          .replace(/^----:com\.apple\.itunes:/, '');
        if (id !== field) continue;
        const value = typeof tag.value === 'number' ? String(tag.value) : tag.value;
        if (typeof value === 'string' && value.trim()) return value.trim();
      }
    }
  }
  return undefined;
}

/** A tempo as written by DJ software: "124", "123.97" or "123,97". */
function parseBpm(text: string | undefined): number | undefined {
  if (!text) return undefined;
  const bpm = Number.parseFloat(text.replace(',', '.'));
  return Number.isFinite(bpm) && bpm >= 40 && bpm <= 300 ? Math.round(bpm * 100) / 100 : undefined;
}

/**
 * Reads tags with music-metadata. BPM and key come from the raw fields of any tag format, so
 * that MP3 and WAV (ID3 chunk) behave alike: TBPM keeps its decimals, and BPM or key written only
 * as custom fields (TXXX:BPM, TXXX:INITIALKEY, TXXX:KEY, Vorbis or iTunes ones) are found too.
 */
export async function readTags(path: string): Promise<LocalTrackMetadata> {
  const { parseFile } = await import('music-metadata');
  const meta = await parseFile(path, { duration: true, skipCovers: true });
  const native = meta.native as NativeTags;
  const out: LocalTrackMetadata = { genres: meta.common.genre ?? [] };
  if (meta.common.title) out.title = meta.common.title;
  if (meta.common.artist) out.artist = meta.common.artist;
  const bpm = parseBpm(nativeValue(native, BPM_FIELDS)) ?? parseBpm(String(meta.common.bpm ?? ''));
  if (bpm) out.bpm = bpm;
  const key = nativeValue(native, KEY_FIELDS) ?? meta.common.key;
  if (key) out.key = key;
  if (meta.format.duration) out.durationSec = meta.format.duration;
  return out;
}

export interface LocalLibraryOptions {
  readMetadata?: MetadataReader;
  cache?: Cache;
  /** Stored audio analyses (see `batidj analyze`): they fill in BPM and key missing from the tags. */
  analyses?: Cache;
  now?: () => Date;
}

/** "Artist - Title" from a file name, when the tags say nothing. */
export function titleFromFileName(path: string): { artist?: string; title: string } {
  const name = basename(path, extname(path)).replace(/^\d{1,3}[\s._-]+/, '');
  const parts = name.split(' - ');
  if (parts.length >= 2)
    return { artist: parts[0]?.trim(), title: parts.slice(1).join(' - ').trim() };
  return { title: name.trim() };
}

function splitGenres(genres: readonly string[]): string[] {
  return genres
    .flatMap((g) => g.split(/[;,/]/))
    .map(normalizeStyle)
    .filter(Boolean);
}

/**
 * Maps a file and its tags to a candidate. Folder names count as styles (DJs sort by genre), and
 * so does the family of each genre: "house" also finds the Deep House of a library.
 */
export function mapLocalTrack(
  root: string,
  path: string,
  meta: LocalTrackMetadata,
  resolvedAt: string,
): CandidateTrack | undefined {
  if (!meta.durationSec || meta.durationSec <= 0) return undefined;
  const rel = relative(root, path);
  const folders = dirname(rel)
    .split(sep)
    .filter((f) => f && f !== '.')
    .map(normalizeStyle);
  const genres = splitGenres(meta.genres);
  const styles = [...new Set([...genres, ...folders])];
  const families = [...meta.genres, ...folders].map(genreFamily).filter((f) => f !== undefined);
  const fallback = titleFromFileName(path);
  const artist = meta.artist ?? fallback.artist;
  const track: CandidateTrack = {
    id: `local:${rel.split(sep).join('/')}`,
    provider: 'local',
    uri: `file://${path}`,
    title: meta.title ?? fallback.title,
    artists: artist ? [artist] : [],
    durationSec: Math.round(meta.durationSec * 10) / 10,
    styles: [...new Set([...styles, ...families.map(normalizeStyle)])],
    // Neither its tags nor its folders name a genre.
    ...(genres.length === 0 && families.length === 0 ? { genreUnknown: true } : {}),
  };
  if (meta.bpm && meta.bpm > 0) {
    const corrected = correctOctave(meta.bpm, styles);
    const key = meta.key ? parseAnyKey(meta.key) : undefined;
    track.bpm = {
      bpm: Math.round(corrected.bpm * 100) / 100,
      ...(key ? { key } : {}),
      source: 'tags',
      confidence: corrected.adjusted ? 0.6 : 0.85,
      ...(corrected.adjusted ? { octaveAdjusted: true } : {}),
      resolvedAt,
    };
  }
  return track;
}

/**
 * The user's own music folder. Every playable file becomes a candidate (the planner filters by
 * style and tempo); tags are cached by path, size and modification time.
 */
export class LocalLibraryProvider implements CatalogProvider {
  readonly id = 'local' as const;
  private readonly readMetadata: MetadataReader;

  constructor(
    private readonly root: string,
    private readonly options: LocalLibraryOptions = {},
  ) {
    this.readMetadata = options.readMetadata ?? readTags;
  }

  async fetchCandidates(
    request: CandidateRequest,
    onProgress?: ProgressListener,
  ): Promise<ProviderResult> {
    let entries: string[];
    try {
      entries = await readdir(this.root, { recursive: true });
    } catch {
      throw new Error(`No se puede leer la carpeta de música «${this.root}».`);
    }
    const files = entries
      .filter((e) => AUDIO_EXTENSIONS.includes(extname(e).toLowerCase()))
      .map((e) => join(this.root, e))
      .sort();
    onProgress?.(`Archivos locales: leyendo etiquetas de ${files.length} archivos…`);

    const resolvedAt = (this.options.now ?? (() => new Date()))().toISOString();
    const tracks: CandidateTrack[] = [];
    let unreadable = 0;
    for (const path of files) {
      try {
        const info = await stat(path);
        // v2: decimal BPM and custom BPM/key fields (TXXX…) are read now; re-read older entries.
        const key = `tags2:${path}:${info.size}:${info.mtimeMs}`;
        let meta = this.options.cache?.get<LocalTrackMetadata>(key);
        if (!meta) {
          meta = await this.readMetadata(path);
          this.options.cache?.set(key, meta);
        }
        let track = mapLocalTrack(this.root, path, meta, resolvedAt);
        const analysis = this.options.analyses?.get<AudioAnalysisSummary>(analysisKey(path, info));
        if (track && analysis) track = withAnalysis(track, analysis);
        if (track) tracks.push(track);
        else unreadable++;
      } catch {
        unreadable++;
      }
    }
    await this.options.cache?.flush();

    const withoutBpm = tracks.filter((t) => !t.bpm).length;
    const analyzed = tracks.filter((t) => t.bpm?.source === 'analysis').length;
    const notes = [`Archivos locales: ${tracks.length} pistas en «${this.root}».`];
    if (request.playlists?.length) {
      const chosen = await readPlaylists(this.root, request.playlists);
      let found = 0;
      for (const track of tracks) {
        if (chosen.has(track.id)) found++;
        else track.fallback = true;
      }
      notes.push(
        `Playlists: ${found} pistas. Las demás de la carpeta solo suenan si no encaja ninguna o se acaban.`,
      );
      if (chosen.size > found)
        notes.push(
          `Playlists: ${chosen.size - found} archivos no están en la carpeta de música o no se pudieron leer.`,
        );
    }
    if (analyzed > 0)
      notes.push(`Archivos locales: ${analyzed} pistas con el BPM calculado del audio.`);
    if (withoutBpm > 0)
      notes.push(
        `Archivos locales: ${withoutBpm} pistas sin BPM en las etiquetas (calcúlalo con «batidj analyze»).`,
      );
    if (unreadable > 0)
      notes.push(`Archivos locales: ${unreadable} archivos no se han podido leer.`);
    return { tracks, notes };
  }
}
