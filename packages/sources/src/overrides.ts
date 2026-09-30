import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseAnyKey, type BpmOverride, type BpmOverrides } from '@batidj/core';

export const MIN_OVERRIDE_BPM = 40;
export const MAX_OVERRIDE_BPM = 250;

/** `$XDG_CONFIG_HOME/batidj/overrides.json`, or `~/.config/batidj/overrides.json`. */
export function defaultOverridesPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'batidj', 'overrides.json');
}

/** Turns user input into an override, or explains (in Spanish) what is wrong with it. */
export function parseOverride(bpm: unknown, key?: unknown): BpmOverride | string {
  const value = typeof bpm === 'string' ? Number(bpm.replace(',', '.')) : bpm;
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < MIN_OVERRIDE_BPM ||
    value > MAX_OVERRIDE_BPM
  ) {
    return `el BPM debe ser un número entre ${MIN_OVERRIDE_BPM} y ${MAX_OVERRIDE_BPM}.`;
  }
  const override: BpmOverride = { bpm: Math.round(value * 100) / 100 };
  if (key !== undefined && key !== null && key !== '') {
    const camelot = typeof key === 'string' ? parseAnyKey(key) : undefined;
    if (!camelot)
      return 'tonalidad no reconocida (usa Camelot como 8A, Open Key como 1m o un nombre como «A minor»).';
    override.key = camelot;
  }
  return override;
}

/** The user's manual BPM corrections, kept in one JSON file shared by the CLI and the web app. */
export class OverrideStore {
  private constructor(
    private readonly path: string,
    private data: BpmOverrides,
  ) {}

  static async open(path: string = defaultOverridesPath()): Promise<OverrideStore> {
    try {
      return new OverrideStore(path, JSON.parse(await readFile(path, 'utf8')) as BpmOverrides);
    } catch {
      return new OverrideStore(path, {});
    }
  }

  all(): BpmOverrides {
    return { ...this.data };
  }

  async set(trackId: string, override: BpmOverride): Promise<void> {
    this.data = { ...this.data, [trackId]: override };
    await this.save();
  }

  async delete(trackId: string): Promise<boolean> {
    if (!(trackId in this.data)) return false;
    const { [trackId]: _removed, ...rest } = this.data;
    void _removed;
    this.data = rest;
    await this.save();
    return true;
  }

  private async save(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    await writeFile(tmp, `${JSON.stringify(this.data, null, 2)}\n`);
    await rename(tmp, this.path);
  }
}
