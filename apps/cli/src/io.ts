import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AudiusProvider,
  defaultCacheDir,
  HttpClient,
  JsonFileCache,
  LocalLibraryProvider,
  type CatalogProvider,
} from '@batidj/sources';

/** Builds catalog providers; tests swap it for one that serves recorded data. */
export interface SourceFactory {
  audius(options: { useCache: boolean }): Promise<CatalogProvider>;
  local(root: string, options: { useCache: boolean }): Promise<CatalogProvider>;
}

/** Side effects of the CLI, injectable for tests. */
export interface CliIo {
  out(text: string): void;
  err(text: string): void;
  readFile(path: string): Promise<string>;
  randomSeed(): number;
  setExitCode(code: number): void;
  env: Record<string, string | undefined>;
  sources: SourceFactory;
}

export const realSources: SourceFactory = {
  async audius({ useCache }) {
    const cache = useCache
      ? await JsonFileCache.open(join(defaultCacheDir(), 'audius.json'))
      : undefined;
    return new AudiusProvider({ http: new HttpClient(), ...(cache ? { cache } : {}) });
  },
  async local(root, { useCache }) {
    const cache = useCache
      ? await JsonFileCache.open(join(defaultCacheDir(), 'local-tags.json'))
      : undefined;
    return new LocalLibraryProvider(root, cache ? { cache } : {});
  },
};

export const processIo: CliIo = {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  readFile: (path) => readFile(path, 'utf8'),
  randomSeed: () => Math.floor(Math.random() * 0x100000000),
  setExitCode: (code) => {
    process.exitCode = code;
  },
  env: process.env,
  sources: realSources,
};
