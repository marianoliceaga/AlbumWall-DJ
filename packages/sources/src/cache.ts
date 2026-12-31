import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** Key/value store with optional expiry; values must be JSON-serializable. */
export interface Cache {
  get<T>(key: string): T | undefined;
  set(key: string, value: unknown, ttlSec?: number): void;
  delete(key: string): void;
  /** Persists pending changes (no-op for in-memory caches). */
  flush(): Promise<void>;
}

interface Entry {
  value: unknown;
  expiresAt?: number;
}

export class MemoryCache implements Cache {
  protected entries = new Map<string, Entry>();

  constructor(protected readonly now: () => number = Date.now) {}

  get<T>(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt !== undefined && entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value as T;
  }

  set(key: string, value: unknown, ttlSec?: number): void {
    this.entries.set(
      key,
      ttlSec === undefined ? { value } : { value, expiresAt: this.now() + ttlSec * 1000 },
    );
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  async flush(): Promise<void> {}
}

/** A MemoryCache loaded from and saved to one JSON file. Expired entries are dropped on save. */
export class JsonFileCache extends MemoryCache {
  private dirty = false;
  private saving: Promise<void> = Promise.resolve();

  private constructor(
    private readonly path: string,
    now: () => number,
  ) {
    super(now);
  }

  static async open(path: string, now: () => number = Date.now): Promise<JsonFileCache> {
    const cache = new JsonFileCache(path, now);
    try {
      const data = JSON.parse(await readFile(path, 'utf8')) as Record<string, Entry>;
      cache.entries = new Map(Object.entries(data));
    } catch {
      // Missing or corrupt cache: start empty.
    }
    return cache;
  }

  override set(key: string, value: unknown, ttlSec?: number): void {
    super.set(key, value, ttlSec);
    this.dirty = true;
  }

  override delete(key: string): void {
    super.delete(key);
    this.dirty = true;
  }

  /** Saves one at a time: two at once would fight over the temporary file. */
  override flush(): Promise<void> {
    const save = this.saving.then(() => this.save());
    this.saving = save.catch(() => {});
    return save;
  }

  private async save(): Promise<void> {
    if (!this.dirty) return;
    // Cleared first, so that what is set while writing is saved by the next flush.
    this.dirty = false;
    const now = this.now();
    const live = [...this.entries].filter(
      ([, e]) => e.expiresAt === undefined || e.expiresAt > now,
    );
    try {
      await mkdir(dirname(this.path), { recursive: true });
      const tmp = `${this.path}.tmp`;
      await writeFile(tmp, JSON.stringify(Object.fromEntries(live)));
      await rename(tmp, this.path);
    } catch (error) {
      this.dirty = true;
      throw error;
    }
  }
}

/** `$XDG_CACHE_HOME/batidj`, or `~/.cache/batidj`. */
export function defaultCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'batidj');
}
