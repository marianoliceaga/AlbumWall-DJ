import { readFile } from 'node:fs/promises';
import { createSources, OverrideStore, type SourceFactory } from '@batidj/sources';

export type { SourceFactory };

/** Side effects of the CLI, injectable for tests. */
export interface CliIo {
  out(text: string): void;
  err(text: string): void;
  readFile(path: string): Promise<string>;
  randomSeed(): number;
  setExitCode(code: number): void;
  env: Record<string, string | undefined>;
  sources: SourceFactory;
  /** Manual BPM corrections (shared with the web app). */
  openOverrides(): Promise<OverrideStore>;
}

export const processIo: CliIo = {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  readFile: (path) => readFile(path, 'utf8'),
  randomSeed: () => Math.floor(Math.random() * 0x100000000),
  setExitCode: (code) => {
    process.exitCode = code;
  },
  env: process.env,
  sources: createSources(),
  openOverrides: () => OverrideStore.open(),
};
