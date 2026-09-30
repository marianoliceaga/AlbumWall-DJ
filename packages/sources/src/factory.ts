import { join } from 'node:path';
import { AudiusProvider } from './audius/provider';
import { defaultCacheDir, JsonFileCache } from './cache';
import { HttpClient } from './http';
import { LocalLibraryProvider } from './local/provider';
import type { CatalogProvider } from './provider';

/** Builds catalog providers; tests swap it for one that serves recorded data. */
export interface SourceFactory {
  audius(options: { useCache: boolean }): Promise<CatalogProvider>;
  local(root: string, options: { useCache: boolean }): Promise<CatalogProvider>;
}

/** Real providers with JSON caches in `cacheDir` (default `~/.cache/batidj`). */
export function createSources(cacheDir: string = defaultCacheDir()): SourceFactory {
  return {
    async audius({ useCache }) {
      const cache = useCache ? await JsonFileCache.open(join(cacheDir, 'audius.json')) : undefined;
      return new AudiusProvider({ http: new HttpClient(), ...(cache ? { cache } : {}) });
    },
    async local(root, { useCache }) {
      const cache = useCache
        ? await JsonFileCache.open(join(cacheDir, 'local-tags.json'))
        : undefined;
      return new LocalLibraryProvider(root, cache ? { cache } : {});
    },
  };
}
