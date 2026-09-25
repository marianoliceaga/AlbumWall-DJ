import { describe, expect, it } from 'vitest';
import { CommanderError } from 'commander';
import type { CliIo } from '../src/io';
import { buildProgram } from '../src/program';

interface Run {
  stdout: string;
  stderr: string;
  exitCode: number | undefined;
  error?: CommanderError;
}

async function run(args: string[], files: Record<string, string> = {}): Promise<Run> {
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

describe('batidj CLI', () => {
  it('lists the plan, play and login commands in help', async () => {
    const { stdout } = await run(['--help']);
    expect(stdout).toContain('plan');
    expect(stdout).toContain('play');
    expect(stdout).toContain('login');
  });

  it('prints a plan table with segments, warnings and the seed', async () => {
    const { stdout, exitCode } = await run([
      'plan',
      '--styles',
      'house, nu disco',
      '--plan',
      '10m@118, 20m@122, 15m@124>128, 5m@120',
      '--seed',
      '42',
    ]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain('BatiDJ · plan de 50:00 · semilla 42 · catálogo sintético');
    expect(stdout).toMatch(
      /#\s+Inicio\s+Pista\s+BPM \(fuente, confianza\)\s+Efectivo\s+Objetivo\s+Δ %\s+Tramo\s+Recorte/,
    );
    expect(stdout).toContain('15m@124>128');
    expect(stdout).toContain('Repite este plan con --seed 42.');
  });

  it('uses a random seed when none is given and shows it', async () => {
    const { stdout } = await run(['plan', '--styles', 'techno', '--duration', '20m']);
    expect(stdout).toContain('semilla 99');
  });

  it('marks double-time tracks', async () => {
    const { stdout } = await run([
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
    const { stdout } = await run([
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
    const { stdout } = await run([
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

  it('says the Spotify catalog is not available yet', async () => {
    const { stderr, exitCode } = await run(['plan', '--styles', 'techno', '--catalog', 'spotify']);
    expect(exitCode).toBe(2);
    expect(stderr).toContain('fase 2');
  });

  it('reports play as not implemented yet', async () => {
    const { error, stderr } = await run(['play']);
    expect(error?.exitCode).toBe(2);
    expect(stderr).toContain('fase 3');
  });
});
