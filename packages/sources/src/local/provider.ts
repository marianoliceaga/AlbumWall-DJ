import { readdir, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import {
  correctOctave,
  normalizeStyle,
  parseAnyKey,
  withAnalysis,
  type AudioAnalysisSummary,
  type CandidateTrack,
} from '@batidj/core';
import type { Cache } from '../cache';
import { analysisKey } from './analysis';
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

/** Reads tags with music-metadata (ID3, Vorbis comments, MP4 atoms…). */
export async function readTags(path: string): Promise<LocalTrackMetadata> {
  const { parseFile } = await import('music-metadata');
  const meta = await parseFile(path, { duration: true, skipCovers: true });
  const out: LocalTrackMetadata = { genres: meta.common.genre ?? [] };
  if (meta.common.title) out.title = meta.common.title;
  if (meta.common.artist) out.artist = meta.common.artist;
  if (meta.common.bpm) out.bpm = meta.common.bpm;
  if (meta.common.key) out.key = meta.common.key;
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

/** Maps a file and its tags to a candidate. Folder names count as styles (DJs sort by genre). */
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
  const styles = [...new Set([...splitGenres(meta.genres), ...folders])];
  const fallback = titleFromFileName(path);
  const artist = meta.artist ?? fallback.artist;
  const track: CandidateTrack = {
    id: `local:${rel.split(sep).join('/')}`,
    provider: 'local',
    uri: `file://${path}`,
    title: meta.title ?? fallback.title,
    artists: artist ? [artist] : [],
    durationSec: Math.round(meta.durationSec * 10) / 10,
    styles,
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
    _request: CandidateRequest,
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
        const key = `tags:${path}:${info.size}:${info.mtimeMs}`;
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
