import { existsSync, statSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export interface DesktopSettings {
  /** Folder used as the "local" catalog; none means only Audius. */
  musicDir?: string;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Saved settings, or none when the file is missing or unreadable. */
export async function loadSettings(path: string): Promise<DesktopSettings> {
  try {
    const data = JSON.parse(await readFile(path, 'utf8')) as unknown;
    if (!data || typeof data !== 'object') return {};
    const { musicDir } = data as Record<string, unknown>;
    return typeof musicDir === 'string' && musicDir ? { musicDir } : {};
  } catch {
    return {};
  }
}

export async function saveSettings(path: string, settings: DesktopSettings): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, `${JSON.stringify(settings, null, 2)}\n`);
  await rename(tmp, path);
}

/**
 * The music folder to use: the saved one if it still exists, otherwise the system's Music folder
 * (on a first run), otherwise none.
 */
export function resolveMusicDir(
  settings: DesktopSettings,
  systemMusicDir?: string,
): string | undefined {
  if (settings.musicDir) return isDirectory(settings.musicDir) ? settings.musicDir : undefined;
  return systemMusicDir && existsSync(systemMusicDir) && isDirectory(systemMusicDir)
    ? systemMusicDir
    : undefined;
}
