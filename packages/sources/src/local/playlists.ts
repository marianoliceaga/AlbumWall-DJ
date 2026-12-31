import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PLAYLIST_EXTENSIONS = ['.m3u', '.m3u8'];

export interface PlaylistInfo {
  /** Path inside the music folder, with forward slashes. */
  id: string;
  name: string;
}

const toId = (path: string) => path.split(sep).join('/');
/** Windows paths ignore case, and file names may come composed or decomposed (macOS). */
const matchKey = (path: string) => path.normalize('NFC').toLowerCase();

/** The M3U playlists found in the music folder and its subfolders, by name. */
export async function listPlaylists(root: string): Promise<PlaylistInfo[]> {
  const entries = await readdir(root, { recursive: true });
  return entries
    .filter((e) => PLAYLIST_EXTENSIONS.includes(extname(e).toLowerCase()))
    .map((e) => ({ id: toId(e), name: basename(e, extname(e)) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'es') || a.id.localeCompare(b.id));
}

/** Playlist text: UTF-8, or the Windows code page that older programs write in .m3u files. */
function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** File paths of an M3U playlist, resolved from its folder; web addresses are left out. */
export function parseM3U(text: string, folder: string): string[] {
  const out: string[] = [];
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (/^file:/i.test(line)) {
      try {
        out.push(fileURLToPath(line));
      } catch {
        // Not a usable file address: skipped, like a file that is not there.
      }
      continue;
    }
    if (/^[a-z][a-z0-9+.-]+:\/\//i.test(line)) continue;
    const absolute = isAbsolute(line) || /^[a-z]:[\\/]/i.test(line);
    // Playlists written on Windows use backslashes, also when read on another system.
    const path = sep === '/' ? line.replace(/\\/g, '/') : line;
    out.push(absolute ? path : resolve(folder, path));
  }
  return out;
}

export interface PlaylistTracks {
  /** Matches the track ids of the local catalog that are in the playlists. */
  has(trackId: string): boolean;
  /** Different files named by the playlists. */
  size: number;
}

/**
 * The tracks of the chosen playlists. Only playlists that `listPlaylists` finds are read, so an id
 * can never point outside the music folder.
 */
export async function readPlaylists(root: string, ids: readonly string[]): Promise<PlaylistTracks> {
  const base = resolve(root);
  const known = new Set((await listPlaylists(base)).map((p) => p.id));
  const keys = new Set<string>();
  for (const id of ids) {
    if (!known.has(id)) throw new Error(`No se encuentra la playlist «${id}».`);
    const path = join(base, ...id.split('/'));
    for (const file of parseM3U(decodeText(await readFile(path)), dirname(path)))
      keys.add(matchKey(`local:${toId(relative(base, file))}`));
  }
  return { size: keys.size, has: (trackId) => keys.has(matchKey(trackId)) };
}
