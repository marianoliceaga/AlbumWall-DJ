import { resolve } from 'node:path';
import {
  correctOctave,
  type AudioAnalysisSummary,
  type CamelotKey,
  type CandidateTrack,
} from '@batidj/core';
import { analyzeLocalFile } from '@batidj/sources';
import type { CliIo } from './io';
import { EXIT_BAD_INPUT, EXIT_OK } from './plan-command';
import { renderTable } from './table';

export interface AnalyzeOptions {
  musicDir?: string;
  all?: boolean;
  force?: boolean;
  json?: boolean;
}

interface Target {
  /** Track id when it comes from the music folder; the path otherwise. */
  name: string;
  path: string;
  track?: CandidateTrack;
}

interface Row {
  name: string;
  path: string;
  tagBpm?: number;
  tagKey?: CamelotKey;
  analysis?: AudioAnalysisSummary;
  /** Tempo the planner will use from the analysis (moved an octave to fit the styles if needed). */
  bpm?: number;
  cached?: boolean;
  error?: string;
}

/** Saves progress every so often, so an interrupted run keeps most of its work. */
const FLUSH_EVERY = 10;

function fmt(n: number | undefined, decimals = 1): string {
  return n === undefined ? '—' : String(Number(n.toFixed(decimals)));
}

/** Differences between tags and analysis worth a look: another octave or a different tempo. */
function remark(row: Row): string {
  if (row.error) return row.error;
  if (!row.analysis?.bpm) return 'sin pulso claro';
  const notes: string[] = [];
  if (row.tagBpm && row.bpm) {
    const ratio = row.bpm / row.tagBpm;
    const near = (r: number) => Math.abs(ratio / r - 1) <= 0.02;
    if (!near(1)) notes.push(near(2) || near(0.5) ? 'otra octava' : '¿etiqueta errónea?');
  }
  if (row.analysis.bpmConfidence < 0.3) notes.push('poco fiable');
  if (row.cached) notes.push('ya analizada');
  return notes.join(', ');
}

async function targetsFor(
  files: string[],
  options: AnalyzeOptions,
  io: CliIo,
): Promise<Target[] | number> {
  if (files.length > 0) return files.map((f) => ({ name: f, path: resolve(f) }));
  const dir = options.musicDir ?? io.env.BATIDJ_MUSIC_DIR;
  if (!dir) {
    io.err('analyze: indica archivos o la carpeta de música (--music-dir o BATIDJ_MUSIC_DIR).\n');
    return EXIT_BAD_INPUT;
  }
  try {
    const provider = await io.sources.local(dir, { useCache: true });
    const { tracks } = await provider.fetchCandidates({ styles: [], allowHalfDouble: true });
    return tracks
      .filter((t) => options.all || t.bpm?.source !== 'tags' || !t.bpm.key)
      .map((t) => ({
        name: t.id.replace(/^local:/, ''),
        path: t.uri.replace(/^file:\/\//, ''),
        track: t,
      }));
  } catch (error) {
    io.err(`--music-dir: ${error instanceof Error ? error.message : String(error)}\n`);
    return EXIT_BAD_INPUT;
  }
}

/**
 * `batidj analyze`: tempo and key from the audio itself, for files whose tags lack them (or all
 * with --all). Results are stored per file version, and the local catalog uses them from then on.
 */
export async function runAnalyze(
  files: string[],
  options: AnalyzeOptions,
  io: CliIo,
): Promise<number> {
  const targets = await targetsFor(files, options, io);
  if (typeof targets === 'number') return targets;
  if (targets.length === 0) {
    io.out(
      'Todas las pistas tienen BPM y tonalidad en las etiquetas (usa --all para analizarlas igualmente).\n',
    );
    return EXIT_OK;
  }
  const { cache, analyze } = await io.sources.analysis();
  const rows: Row[] = [];
  for (const [i, target] of targets.entries()) {
    io.err(`Analizando ${i + 1}/${targets.length}: ${target.name}…\n`);
    const tags = target.track?.bpm?.source === 'tags' ? target.track.bpm : undefined;
    const row: Row = {
      name: target.name,
      path: target.path,
      ...(tags ? { tagBpm: tags.bpm } : {}),
      ...(tags?.key ? { tagKey: tags.key } : {}),
    };
    try {
      const result = await analyzeLocalFile(target.path, cache, analyze, {
        force: options.force === true,
      });
      row.analysis = result.analysis;
      row.cached = result.cached;
      if (result.analysis.bpm !== undefined) {
        const planned = correctOctave(result.analysis.bpm, target.track?.styles ?? []).bpm;
        row.bpm = Math.round(planned * 100) / 100;
      }
    } catch {
      row.error = 'no se pudo leer el audio';
    }
    rows.push(row);
    if ((i + 1) % FLUSH_EVERY === 0) await cache.flush();
  }
  await cache.flush();

  const failed = rows.filter((r) => r.error).length;
  if (options.json) {
    io.out(`${JSON.stringify(rows, null, 2)}\n`);
  } else {
    io.out(
      `${renderTable(
        ['Pista', 'BPM etiquetas', 'BPM audio', 'Fiabilidad', 'Tono', 'Nota'],
        rows.map((r) => [
          r.name,
          fmt(r.tagBpm, 2),
          fmt(r.bpm, 2),
          r.analysis ? `${Math.round(r.analysis.bpmConfidence * 100)} %` : '—',
          r.analysis?.key ?? r.tagKey ?? '—',
          remark(r),
        ]),
        ['left', 'right', 'right', 'right', 'left', 'left'],
      )}\n`,
    );
    const done = rows.length - failed;
    const summary = `${done} de ${rows.length} pistas analizadas.`;
    const usage = 'El catálogo local usará estos valores donde falten en las etiquetas.';
    io.out(`\n${files.length > 0 ? summary : `${summary} ${usage}`}\n`);
  }
  return failed > 0 ? EXIT_BAD_INPUT : EXIT_OK;
}
