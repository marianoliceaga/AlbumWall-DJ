import { describe, expect, it } from 'vitest';
import { CommanderError } from 'commander';
import { buildProgram } from '../src/program';

function run(args: string[]): { error?: CommanderError; stderr: string; stdout: string } {
  let stderr = '';
  let stdout = '';
  const program = buildProgram()
    .exitOverride()
    .configureOutput({
      writeErr: (s) => (stderr += s),
      writeOut: (s) => (stdout += s),
    });
  for (const sub of program.commands) {
    sub.exitOverride();
  }
  try {
    program.parse(args, { from: 'user' });
    return { stderr, stdout };
  } catch (error) {
    if (!(error instanceof CommanderError)) throw error;
    return { error, stderr, stdout };
  }
}

describe('batidj CLI skeleton', () => {
  it('lists the plan, play and login commands in help', () => {
    const { stdout } = run(['--help']);
    expect(stdout).toContain('plan');
    expect(stdout).toContain('play');
    expect(stdout).toContain('login');
  });

  it('reports plan as not implemented yet', () => {
    const { error, stderr } = run(['plan', '--styles', 'techno']);
    expect(error?.exitCode).toBe(2);
    expect(stderr).toContain('fase 1');
  });
});
