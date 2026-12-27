import {
  applyOverrides,
  formatSpecError,
  generateSyntheticCatalog,
  parseSessionInput,
  parseSpecDocument,
  planMix,
  PROVIDER_POLICIES,
  validateSpec,
  type CandidateTrack,
  type PlanWarning,
  type ProviderId,
  type SessionInput,
  type SessionSpec,
  type SpecError,
} from '@batidj/core';
import { HttpError, loadCandidates, type CatalogProvider } from '@batidj/sources';
import type { CliIo } from './io';
import { formatPlanTable } from './table';

/** Options as commander hands them over for `batidj plan`. */
export interface PlanOptions {
  styles?: string;
  bpm?: string;
  duration?: string;
  plan?: string;
  spec?: string;
  shape?: string;
  bpmTol?: string;
  halftime?: boolean;
  trim?: string;
  crossfade?: string;
  seed?: string;
  catalog?: string;
  musicDir?: string;
  /** False with --no-cache. */
  cache?: boolean;
  json?: boolean;
}

export const EXIT_OK = 0;
export const EXIT_BAD_INPUT = 1;
export const EXIT_UNAVAILABLE = 2;

/** Seed of the synthetic catalog; fixed so every run sees the same tracks. */
const SYNTHETIC_CATALOG_SEED = 1;

export const DEFAULT_CATALOG = 'audius';
const CATALOGS = ['audius', 'archive', 'local', 'synthetic', 'spotify'] as const;
type Catalog = (typeof CATALOGS)[number];

function sourceText(input: SessionInput, error: SpecError): string | undefined {
  const value =
    error.field === 'bpmTolerance' ? input.bpmTolerance : input[error.field as keyof SessionInput];
  return typeof value === 'string' ? value : undefined;
}

function printErrors(io: CliIo, errors: SpecError[], input?: SessionInput) {
  for (const error of errors) {
    io.err(`${formatSpecError(error, input ? sourceText(input, error) : undefined)}\n`);
  }
}

/** Flags typed on the command line win over the spec file. */
function mergeInput(fromFile: SessionInput, options: PlanOptions): SessionInput {
  const input: SessionInput = { ...fromFile };
  if (options.styles !== undefined) input.styles = options.styles;
  if (options.bpm !== undefined) input.bpm = options.bpm;
  if (options.duration !== undefined) input.duration = options.duration;
  if (options.plan !== undefined) input.plan = options.plan;
  if (options.shape !== undefined) input.shape = options.shape;
  if (options.bpmTol !== undefined) input.bpmTolerance = options.bpmTol;
  if (options.halftime === false) input.halftime = false;
  if (options.trim !== undefined) input.trim = options.trim;
  if (options.crossfade !== undefined) input.crossfade = options.crossfade;
  if (options.seed !== undefined) input.seed = options.seed;
  return input;
}

export async function runPlan(options: PlanOptions, io: CliIo): Promise<number> {
  let fromFile: SessionInput = {};
  if (options.spec !== undefined) {
    let text: string;
    try {
      text = await io.readFile(options.spec);
    } catch {
      io.err(`--spec: no se puede leer el fichero «${options.spec}».\n`);
      return EXIT_BAD_INPUT;
    }
    const doc = parseSpecDocument(text);
    if (!doc.ok) {
      printErrors(io, doc.errors);
      return EXIT_BAD_INPUT;
    }
    fromFile = doc.value;
  }

  const input = mergeInput(fromFile, options);
  const parsed = parseSessionInput(input, { seed: io.randomSeed() });
  if (!parsed.ok) {
    printErrors(io, parsed.errors, input);
    return EXIT_BAD_INPUT;
  }
  const spec = parsed.value;
  const validation = validateSpec(spec);
  if (validation.errors.length > 0) {
    printErrors(io, validation.errors, input);
    return EXIT_BAD_INPUT;
  }

  const catalogs = parseCatalogs(options.catalog ?? DEFAULT_CATALOG, io);
  if (typeof catalogs === 'number') return catalogs;

  const loaded = await loadPool(spec, catalogs, options, io);
  if (typeof loaded === 'number') return loaded;

  const overrides = (await io.openOverrides()).all();
  const plan = planMix(spec, applyOverrides(loaded.tracks, overrides));
  if (input.shape !== undefined && spec.segments) {
    const ignored: PlanWarning = {
      code: 'ignored-option',
      message: '--shape se ignora cuando hay --plan.',
    };
    plan.warnings.unshift(ignored);
  }

  if (options.json) io.out(`${JSON.stringify({ spec, sources: loaded.notes, plan }, null, 2)}\n`);
  else {
    const catalogLabel = catalogs.map((c) => PROVIDER_POLICIES[c as ProviderId].label).join(' + ');
    io.out(formatPlanTable(plan, spec, { catalogLabel, sourceNotes: loaded.notes }));
  }
  return EXIT_OK;
}

function parseCatalogs(text: string, io: CliIo): Catalog[] | number {
  const names = [
    ...new Set(
      text
        .split(',')
        .map((c) => c.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  const unknown = names.filter((n) => !(CATALOGS as readonly string[]).includes(n));
  if (names.length === 0 || unknown.length > 0) {
    io.err(
      `--catalog: origen desconocido «${unknown.join(', ') || text}»; usa audius, archive, local o synthetic (se pueden combinar: audius,local).\n`,
    );
    return EXIT_BAD_INPUT;
  }
  if (names.includes('spotify')) {
    io.err(
      '--catalog: Spotify exige una cuenta Premium para desarrollar y reproducir; usa audius o local.\n',
    );
    return EXIT_UNAVAILABLE;
  }
  return names as Catalog[];
}

async function loadPool(
  spec: SessionSpec,
  catalogs: Catalog[],
  options: PlanOptions,
  io: CliIo,
): Promise<{ tracks: CandidateTrack[]; notes: string[] } | number> {
  const useCache = options.cache !== false;
  const providers: CatalogProvider[] = [];
  const tracks: CandidateTrack[] = [];
  const notes: string[] = [];
  for (const catalog of catalogs) {
    if (catalog === 'synthetic') {
      tracks.push(...generateSyntheticCatalog({ seed: SYNTHETIC_CATALOG_SEED }));
    } else if (catalog === 'audius') {
      providers.push(await io.sources.audius({ useCache }));
    } else if (catalog === 'archive') {
      providers.push(await io.sources.archive({ useCache }));
    } else if (catalog === 'local') {
      const dir = options.musicDir ?? io.env.BATIDJ_MUSIC_DIR;
      if (!dir) {
        io.err(
          '--catalog local: indica la carpeta de música con --music-dir o la variable BATIDJ_MUSIC_DIR.\n',
        );
        return EXIT_BAD_INPUT;
      }
      providers.push(await io.sources.local(dir, { useCache }));
    }
  }
  try {
    const loaded = await loadCandidates(spec, providers, (message) => io.err(`… ${message}\n`));
    tracks.push(...loaded.tracks);
    notes.push(...loaded.notes);
  } catch (error) {
    if (error instanceof HttpError) {
      const detail = error.status === 0 ? 'sin conexión' : `HTTP ${error.status}`;
      io.err(
        `No se pudo consultar ${error.url.includes('archive.org') ? 'Internet Archive' : 'Audius'} (${detail}). Prueba más tarde o usa --catalog local.\n`,
      );
      return EXIT_UNAVAILABLE;
    }
    if (error instanceof Error && error.message.startsWith('No se puede leer la carpeta')) {
      io.err(`--music-dir: ${error.message}\n`);
      return EXIT_BAD_INPUT;
    }
    throw error;
  }
  return { tracks, notes };
}
