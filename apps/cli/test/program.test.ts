import { readFileSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CommanderError } from 'commander';
import {
  AudiusProvider,
  HttpClient,
  LocalLibraryProvider,
  MemoryCache,
  OverrideStore,
  type AudiusTrack,
  type FetchLike,
  type LocalTrackMetadata,
} from '@batidj/sources';
import type { CliIo, SourceFactory } from '../src/io';
import { buildProgram } from '../src/program';

const TECHNO = (
  JSON.parse(
    readFileSync(
      new URL(
        '../../../packages/sources/test/fixtures/audius-techno-125-132.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ) as { data: AudiusTrack[] }
).data;

/** Audius answers with the recorded techno page (or fails with the given status). */
function recordedAudius(status = 200): FetchLike {
  return async (url) => {
    const params = new URL(url).searchParams;
    const techno =
      params.get('genre') === 'Techno' &&
      params.get('offset') === '0' &&
      Number(params.get('bpm_min')) > 100;
    return {
      ok: status === 200,
      status,
      headers: { get: () => null },
      json: async () => ({ data: techno ? TECHNO : [] }),
    };
  };
}

/** Local library whose files all read as techno at 125–131 BPM. */
const localTags = async (path: string): Promise<LocalTrackMetadata> => {
  const n = Number(/(\d+)\.mp3$/.exec(path)?.[1] ?? 0);
  return {
    title: `Local ${n}`,
    artist: `Artista ${n}`,
    genres: ['Techno'],
    bpm: 125 + (n % 7),
    durationSec: 360,
  };
};

/** Pretends to listen to a file: the tempo is written in its name ("…@124.mp3"). */
const fakeAnalyzer = async (path: string) => {
  if (path.includes('broken')) throw new Error('cannot decode');
  const bpm = Number(/@(\d+)/.exec(path)?.[1] ?? 0);
  return {
    ...(bpm ? { bpm } : {}),
    key: '8A' as const,
    bpmConfidence: 0.9,
    keyConfidence: 0.5,
    analyzedAt: '2026-09-30T12:00:00.000Z',
  };
};

function fakeSources(
  audiusStatus = 200,
  readMetadata: (path: string) => Promise<LocalTrackMetadata> = localTags,
): SourceFactory {
  const analyses = new MemoryCache();
  return {
    analysis: async () => ({ cache: analyses, analyze: fakeAnalyzer }),
    audius: async () =>
      new AudiusProvider({
        http: new HttpClient({
          fetch: recordedAudius(audiusStatus),
          sleep: async () => {},
          maxRetries: 0,
        }),
      }),
    archive: async () => ({
      id: 'archive',
      fetchCandidates: async () => ({ tracks: [], notes: [] }),
    }),
    local: async (root) => new LocalLibraryProvider(root, { readMetadata, analyses }),
  };
}

async function musicDir(count: number): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'batidj-cli-music-'));
  for (let i = 1; i <= count; i++) await writeFile(join(root, `track${i}.mp3`), 'x');
  return root;
}

interface Run {
  stdout: string;
  stderr: string;
  exitCode: number | undefined;
  error?: CommanderError;
}

async function run(
  args: string[],
  files: Record<string, string> = {},
  {
    sources = fakeSources(),
    env = {},
    overridesPath,
  }: { sources?: SourceFactory; env?: Record<string, string>; overridesPath?: string } = {},
): Promise<Run> {
  const store =
    overridesPath ?? join(await mkdtemp(join(tmpdir(), 'batidj-cli-ovr-')), 'overrides.json');
  const result: Run = { stdout: '', stderr: '', exitCode: undefined };
  const io: CliIo = {
    out: (s) => (result.stdout += s),
    err: (s) => (result.stderr += s),
    readFile: async (path) => {
      const content = files[path];
      if (content === undefined) throw new Error('ENOENT');
      return content;
    },
    randomSeed: () => 99,
    setExitCode: (code) => (result.exitCode = code),
    env,
    sources,
    openOverrides: () => OverrideStore.open(store),
  };
  const program = buildProgram(io).exitOverride();
  for (const sub of program.commands) sub.exitOverride();
  try {
    await program.parseAsync(args, { from: 'user' });
  } catch (error) {
    if (!(error instanceof CommanderError)) throw error;
    result.error = error;
  }
  return result;
}

/** The phase 1 behaviour, on the offline synthetic catalog. */
function runSynthetic(args: string[], files: Record<string, string> = {}) {
  return run([...args, '--catalog', 'synthetic'], files);
}

describe('batidj CLI', () => {
  it('lists the plan, analyze, play and login commands in help', async () => {
    const { stdout } = await run(['--help']);
    expect(stdout).toContain('plan');
    expect(stdout).toContain('analyze');
    expect(stdout).toContain('play');
    expect(stdout).toContain('login');
  });

  it('prints a plan table with segments, warnings and the seed', async () => {
    const { stdout, exitCode } = await runSynthetic([
      'plan',
      '--styles',
      'house, nu disco',
      '--plan',
      '10m@118, 20m@122, 15m@124>128, 5m@120',
      '--seed',
      '42',
    ]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain('AlbumWall-DJ · plan de 50:00 · semilla 42 · catálogo sintético');
    expect(stdout).toMatch(
      /#\s+Inicio\s+Pista\s+BPM \(fuente, confianza\)\s+Efectivo\s+Objetivo\s+Δ %\s+Tramo\s+Recorte/,
    );
    expect(stdout).toContain('15m@124>128');
    expect(stdout).toContain('Repite este plan con --seed 42.');
  });

  it('uses a random seed when none is given and shows it', async () => {
    const { stdout } = await runSynthetic(['plan', '--styles', 'techno', '--duration', '20m']);
    expect(stdout).toContain('semilla 99');
  });

  it('marks double-time tracks', async () => {
    const { stdout } = await runSynthetic([
      'plan',
      '--styles',
      'drum and bass',
      '--bpm',
      '170-176',
      '--seed',
      '42',
    ]);
    expect(stdout).toContain('×2');
  });

  it('prints JSON with the spec and the plan', async () => {
    const { stdout } = await runSynthetic([
      'plan',
      '--styles',
      'techno',
      '--bpm',
      '125-132',
      '--duration',
      '30m',
      '--json',
      '--seed',
      '5',
    ]);
    const data = JSON.parse(stdout) as { spec: { seed: number }; plan: { entries: unknown[] } };
    expect(data.spec.seed).toBe(5);
    expect(data.plan.entries.length).toBeGreaterThan(3);
  });

  it('shows parse errors with a caret and a suggestion', async () => {
    const { stderr, exitCode, stdout } = await run(['plan', '--plan', '10m@118, 15m@12O']);
    expect(exitCode).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toBe(
      [
        '--plan: 10m@118, 15m@12O',
        '                     ^^^',
        'Posición 14: se esperaba un número de BPM. ¿Quisiste decir «120»?',
        '',
      ].join('\n'),
    );
  });

  it('shows validation errors naming the segment', async () => {
    const { stderr, exitCode } = await run(['plan', '--bpm', '120-128', '--plan', '10m@140']);
    expect(exitCode).toBe(1);
    expect(stderr).toContain('tramo 1 (10m@140)');
  });

  it('reads a YAML spec and lets flags override it', async () => {
    const files = { 'sesion.yaml': 'styles: techno\nbpm: 125-132\nduration: 60m\nseed: 3\n' };
    const { stdout, exitCode } = await run(
      ['plan', '--spec', 'sesion.yaml', '--duration', '20m'],
      files,
    );
    expect(exitCode).toBe(0);
    expect(stdout).toContain('plan de 20:00 · semilla 3');
  });

  it('reports unreadable and invalid spec files', async () => {
    expect((await run(['plan', '--spec', 'nope.yaml'])).stderr).toContain('no se puede leer');
    const bad = await run(['plan', '--spec', 'bad.yaml'], { 'bad.yaml': 'tempo: 128' });
    expect(bad.exitCode).toBe(1);
    expect(bad.stderr).toContain('campo desconocido «tempo»');
  });

  it('warns that --shape is ignored with --plan', async () => {
    const { stdout } = await runSynthetic([
      'plan',
      '--plan',
      '10m@120[house]',
      '--shape',
      'wave',
      '--seed',
      '1',
    ]);
    expect(stdout).toContain('--shape se ignora cuando hay --plan.');
  });

  it('explains that Spotify needs Premium', async () => {
    const { stderr, exitCode } = await run(['plan', '--styles', 'techno', '--catalog', 'spotify']);
    expect(exitCode).toBe(2);
    expect(stderr).toContain('Premium');
  });

  it('plans from Audius by default, with progress, sources and attribution', async () => {
    const { stdout, stderr, exitCode } = await run([
      'plan',
      '--styles',
      'techno',
      '--bpm',
      '125-132',
      '--duration',
      '30m',
    ]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain('catálogo Audius');
    expect(stdout).toMatch(/\(audius, \d+ %\)/);
    expect(stdout).toContain('Fuentes:');
    expect(stdout).toContain('Música de artistas de Audius');
    expect(stderr).toContain('… Audius: techno 125–132 BPM, página 1…');
  });

  it('includes links and source notes in JSON', async () => {
    const { stdout } = await run([
      'plan',
      '--styles',
      'techno',
      '--bpm',
      '125-132',
      '--duration',
      '20m',
      '--json',
    ]);
    const data = JSON.parse(stdout) as {
      sources: string[];
      plan: { entries: { track: { externalUrl: string } }[] };
    };
    expect(data.sources[0]).toMatch(/^Audius: \d+ pistas candidatas\.$/);
    expect(data.plan.entries[0]?.track.externalUrl).toMatch(/^https:\/\/audius\.co\//);
  });

  it('plans from a local folder and combines catalogs', async () => {
    const dir = await musicDir(12);
    const local = await run([
      'plan',
      '--styles',
      'techno',
      '--duration',
      '30m',
      '--catalog',
      'local',
      '--music-dir',
      dir,
    ]);
    expect(local.exitCode).toBe(0);
    expect(local.stdout).toContain('catálogo archivos locales');
    expect(local.stdout).toContain('(etiquetas, 85 %)');

    const both = await run(
      [
        'plan',
        '--styles',
        'techno',
        '--bpm',
        '125-132',
        '--duration',
        '30m',
        '--catalog',
        'audius,local',
      ],
      {},
      { env: { BATIDJ_MUSIC_DIR: dir } },
    );
    expect(both.exitCode).toBe(0);
    expect(both.stdout).toContain('catálogo Audius + archivos locales');
  });

  it('asks for the music folder and reports unreadable ones', async () => {
    const missing = await run(['plan', '--styles', 'techno', '--catalog', 'local']);
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr).toContain('--music-dir');
    const bad = await run([
      'plan',
      '--styles',
      'techno',
      '--catalog',
      'local',
      '--music-dir',
      '/no/such/dir',
    ]);
    expect(bad.exitCode).toBe(1);
    expect(bad.stderr).toContain('No se puede leer la carpeta de música');
  });

  it('reports Audius being down', async () => {
    const { stderr, exitCode } = await run(
      ['plan', '--styles', 'techno', '--bpm', '125-132'],
      {},
      { sources: fakeSources(503) },
    );
    expect(exitCode).toBe(2);
    expect(stderr).toContain('No se pudo consultar Audius (HTTP 503)');
  });

  it('rejects unknown catalogs', async () => {
    const { stderr, exitCode } = await run(['plan', '--styles', 'techno', '--catalog', 'napster']);
    expect(exitCode).toBe(1);
    expect(stderr).toContain('origen desconocido «napster»');
  });

  it('reports play as not implemented yet', async () => {
    const { error, stderr } = await run(['play']);
    expect(error?.exitCode).toBe(2);
    expect(stderr).toContain('fase 3');
  });

  it('sets, lists, applies and clears BPM corrections', async () => {
    const overridesPath = join(await mkdtemp(join(tmpdir(), 'batidj-cli-bpm-')), 'overrides.json');
    const opts = { overridesPath };
    expect((await run(['bpm', '--list'], {}, opts)).stdout).toBe('No hay correcciones de BPM.\n');
    const bad = await run(['bpm', 'syn:techno:1', '400'], {}, opts);
    expect(bad.exitCode).toBe(1);
    expect(bad.stderr).toContain('entre 40 y 250');
    const set = await run(['bpm', 'syn:techno:1', '205', '--key', 'A minor'], {}, opts);
    expect(set.stdout).toBe('Guardado: syn:techno:1 → 205 BPM (8A)\n');
    expect((await run(['bpm'], {}, opts)).stdout).toBe('syn:techno:1  205 BPM  8A\n');

    // Only the corrected track can fit 200–210 BPM.
    const plan = await run(
      [
        'plan',
        '--styles',
        'techno',
        '--bpm',
        '200-210',
        '--duration',
        '8m',
        '--catalog',
        'synthetic',
        '--json',
        '--seed',
        '1',
      ],
      {},
      opts,
    );
    const data = JSON.parse(plan.stdout) as {
      plan: { entries: { track: { id: string; bpm: { source: string } } }[] };
    };
    const corrected = data.plan.entries.find((e) => e.track.id === 'syn:techno:1');
    expect(corrected?.track.bpm.source).toBe('manual');

    expect((await run(['bpm', 'syn:techno:1', '--clear'], {}, opts)).stdout).toBe(
      'Corrección borrada: syn:techno:1\n',
    );
    expect((await run(['bpm', '--list'], {}, opts)).stdout).toBe('No hay correcciones de BPM.\n');
  });
});

describe('batidj analyze', () => {
  /** Techno files; those named "tagged…" carry 126 BPM in their tags. */
  const mixedTags = async (path: string): Promise<LocalTrackMetadata> => ({
    genres: ['Techno'],
    durationSec: 360,
    ...(path.includes('tagged') ? { bpm: 126, key: '5A' } : {}),
  });

  async function folder(names: string[]): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), 'batidj-cli-analyze-'));
    for (const name of names) await writeFile(join(root, name), 'x');
    return root;
  }

  it('analyzes the tracks without BPM and the catalog uses the result', async () => {
    const dir = await folder(['a@128.mp3', 'b@64.mp3', 'tagged@126.mp3']);
    const sources = fakeSources(200, mixedTags);
    const first = await run(['analyze', '--music-dir', dir], {}, { sources });
    expect(first.exitCode).toBe(0);
    expect(first.stderr).toContain('Analizando 1/2: a@128.mp3…');
    expect(first.stdout).toContain('a@128.mp3');
    expect(first.stdout).not.toContain('tagged');
    expect(first.stdout).toMatch(/b@64\.mp3 +— +128 +90 % +8A/);
    expect(first.stdout).toContain('2 de 2 pistas analizadas.');

    const again = await run(['analyze', '--music-dir', dir], {}, { sources });
    expect(again.stdout).toContain('ya analizada');

    const plan = await run(
      [
        'plan',
        '--styles',
        'techno',
        '--catalog',
        'local',
        '--music-dir',
        dir,
        '--duration',
        '20m',
        '--json',
      ],
      {},
      { sources },
    );
    const { entries } = (
      JSON.parse(plan.stdout) as {
        plan: { entries: { track: { id: string; bpm: { source: string } } }[] };
      }
    ).plan;
    const analyzed = entries.find((e) => e.track.id === 'local:b@64.mp3');
    expect(analyzed?.track.bpm.source).toBe('analysis');
  });

  it('with --all also checks tagged tracks and flags disagreements', async () => {
    const dir = await folder(['tagged@63.mp3', 'tagged@120.mp3']);
    const { stdout, exitCode } = await run(
      ['analyze', '--all', '--music-dir', dir],
      {},
      { sources: fakeSources(200, mixedTags) },
    );
    expect(exitCode).toBe(0);
    expect(stdout).toMatch(/tagged@120\.mp3 +126 +120 .*¿etiqueta errónea\?/);
    expect(stdout).toMatch(/tagged@63\.mp3 +126 +126 /);
  });

  it('analyzes the files it is given, as JSON', async () => {
    const dir = await folder(['x@140.mp3']);
    const { stdout, exitCode } = await run(['analyze', join(dir, 'x@140.mp3'), '--json']);
    expect(exitCode).toBe(0);
    const rows = JSON.parse(stdout) as {
      analysis: { bpm: number };
      bpm: number;
      cached: boolean;
    }[];
    expect(rows).toEqual([expect.objectContaining({ bpm: 140, cached: false })]);
  });

  it('reports files it cannot read', async () => {
    const dir = await folder(['broken.mp3']);
    const { stdout, exitCode } = await run(['analyze', join(dir, 'broken.mp3')]);
    expect(exitCode).toBe(1);
    expect(stdout).toContain('no se pudo leer el audio');
    expect(stdout).toContain('0 de 1 pistas analizadas.');
  });

  it('needs files or a music folder', async () => {
    const { stderr, exitCode } = await run(['analyze']);
    expect(exitCode).toBe(1);
    expect(stderr).toContain('--music-dir');
  });

  it('says when every track already has tempo and key', async () => {
    const dir = await folder(['tagged.mp3']);
    const { stdout } = await run(
      ['analyze', '--music-dir', dir],
      {},
      { sources: fakeSources(200, mixedTags) },
    );
    expect(stdout).toContain('usa --all');
  });
});
