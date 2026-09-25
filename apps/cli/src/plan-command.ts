import {
  formatSpecError,
  generateSyntheticCatalog,
  parseSessionInput,
  parseSpecDocument,
  planMix,
  validateSpec,
  type PlanWarning,
  type SessionInput,
  type SpecError,
} from '@batidj/core';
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
  seed?: string;
  catalog?: string;
  json?: boolean;
}

export const EXIT_OK = 0;
export const EXIT_BAD_INPUT = 1;
export const EXIT_UNAVAILABLE = 2;

/** Seed of the synthetic catalog; fixed so every run sees the same tracks. */
const SYNTHETIC_CATALOG_SEED = 1;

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

  const catalog = options.catalog ?? 'synthetic';
  if (catalog === 'spotify') {
    io.err(
      '--catalog: el catálogo de Spotify llega en la fase 2; de momento usa --catalog synthetic.\n',
    );
    return EXIT_UNAVAILABLE;
  }
  if (catalog !== 'synthetic') {
    io.err(`--catalog: origen desconocido «${catalog}»; usa synthetic o spotify.\n`);
    return EXIT_BAD_INPUT;
  }

  const plan = planMix(spec, generateSyntheticCatalog({ seed: SYNTHETIC_CATALOG_SEED }));
  if (input.shape !== undefined && spec.segments) {
    const ignored: PlanWarning = {
      code: 'ignored-option',
      message: '--shape se ignora cuando hay --plan.',
    };
    plan.warnings.unshift(ignored);
  }

  if (options.json) io.out(`${JSON.stringify({ spec, plan }, null, 2)}\n`);
  else io.out(formatPlanTable(plan, spec, { catalogLabel: 'sintético' }));
  return EXIT_OK;
}
