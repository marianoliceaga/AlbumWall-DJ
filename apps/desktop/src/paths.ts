import { join } from 'node:path';

/** Folder name created next to the portable .exe for everything AlbumWall-DJ stores. */
export const PORTABLE_DATA_FOLDER = 'AlbumWall-DJ-datos';

export interface DataLocation {
  /** Settings, BPM corrections and caches. */
  dir: string;
  /** True when running as the portable .exe: data travels with it. */
  portable: boolean;
}

/**
 * Where the app keeps its data. The portable build (electron-builder sets PORTABLE_EXECUTABLE_DIR)
 * keeps it in a folder next to the .exe, so the app can run from a USB stick and leave nothing
 * behind; otherwise it uses Electron's per-user folder.
 */
export function dataLocation(
  env: Record<string, string | undefined>,
  userDataDir: string,
): DataLocation {
  const exeDir = env.PORTABLE_EXECUTABLE_DIR;
  if (exeDir) return { dir: join(exeDir, PORTABLE_DATA_FOLDER), portable: true };
  return { dir: userDataDir, portable: false };
}

/** Paths inside the data folder. */
export function dataPaths(dataDir: string) {
  return {
    settings: join(dataDir, 'settings.json'),
    overrides: join(dataDir, 'overrides.json'),
    cache: join(dataDir, 'cache'),
    /** Chromium profile (localStorage, HTTP cache…), kept with the rest when portable. */
    browser: join(dataDir, 'navegador'),
  };
}
