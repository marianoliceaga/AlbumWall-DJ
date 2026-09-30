import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import { AUDIO_EXTENSIONS } from '@batidj/sources';

export const AUDIO_TYPES: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.aif': 'audio/aiff',
  '.aiff': 'audio/aiff',
};

/**
 * Path of a local track inside the music folder, or undefined when the id does not name an audio
 * file under it (so "../" tricks and other files are never served).
 */
export function resolveLocalTrack(musicDir: string, id: string): string | undefined {
  if (!id.startsWith('local:')) return undefined;
  const root = resolve(musicDir);
  const path = resolve(root, id.slice('local:'.length));
  const rel = relative(root, path);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return undefined;
  if (!AUDIO_EXTENSIONS.includes(extname(path).toLowerCase())) return undefined;
  return path;
}

export interface ByteRange {
  start: number;
  end: number;
}

/** Parses a single "bytes=a-b" range; undefined for none, 'invalid' when it cannot be served. */
export function parseRange(
  header: string | undefined,
  size: number,
): ByteRange | 'invalid' | undefined {
  if (!header) return undefined;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return 'invalid';
  let start: number;
  let end: number;
  if (m[1] === '') {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return 'invalid';
  return { start, end };
}

export async function openLocalStream(path: string, rangeHeader: string | undefined) {
  const { size } = await stat(path);
  const range = parseRange(rangeHeader, size);
  const type = AUDIO_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';
  if (range === 'invalid') return { status: 416 as const, size, type };
  if (!range)
    return { status: 200 as const, size, type, stream: createReadStream(path), length: size };
  return {
    status: 206 as const,
    size,
    type,
    range,
    length: range.end - range.start + 1,
    stream: createReadStream(path, { start: range.start, end: range.end }),
  };
}
