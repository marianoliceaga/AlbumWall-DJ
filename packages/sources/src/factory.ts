import { join } from 'node:path';
import { ArchiveProvider } from './archive/provider';
import { AudiusProvider } from './audius/provider';
import { defaultCacheDir, JsonFileCache } from './cache';
import { HttpClient } from './http';
import type { Cache } from './cache';
import { analyzeFile, type AudioAnalyzer } from './local/analysis';
import { LocalLibraryProvider } from './local/provider';
import type { CatalogProvider } from './provider';

/** Builds catalog providers; tests swap it for one that serves recorded data. */
export interface SourceFactory {
  audius(options: { useCache: boolean }): Promise<CatalogProvider>;
  archive(options: { useCache: boolean }): Promise<CatalogProvider>;
  local(root: string, options: { useCache: boolean }): Promise<CatalogProvider>;
  /** Where audio analyses are kept (always on disk: they are slow to redo), and the analyzer. */
  analysis(): Promise<{ cache: Cache; analyze: AudioAnalyzer }>;
}

/** Real providers with JSON caches in `cacheDir` (default `~/.cache/batidj`). */
export function createSources(cacheDir: string = defaultCacheDir()): SourceFactory {
  let analyses: Promise<JsonFileCache> | undefined;
  const analysisCache = () => (analyses ??= JsonFileCache.open(join(cacheDir, 'analysis.json')));
  return {
    async audius({ useCache }) {
      const cache = useCache ? await JsonFileCache.open(join(cacheDir, 'audius.json')) : undefined;
      return new AudiusProvider({ http: new HttpClient(), ...(cache ? { cache } : {}) });
    },
    async archive({ useCache }) {
      const cache = useCache ? await JsonFileCache.open(join(cacheDir, 'archive.json')) : undefined;
      return new ArchiveProvider({
        http: new HttpClient(),
        ...(cache ? { cache } : {}),
        analyses: await analysisCache(),
      });
    },
    async local(root, { useCache }) {
      const cache = useCache
        ? await JsonFileCache.open(join(cacheDir, 'local-tags.json'))
        : undefined;
      return new LocalLibraryProvider(root, {
        ...(cache ? { cache } : {}),
        analyses: await analysisCache(),
      });
    },
    async analysis() {
      return { cache: await analysisCache(), analyze: (path) => analyzeFile(path) };
    },
  };
}
