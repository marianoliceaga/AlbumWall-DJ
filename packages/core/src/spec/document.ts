import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import type { Result, SpecError } from './errors';
import type { SessionInput } from './input';

const stringList = z.union([z.string(), z.array(z.string())]);

const segmentSchema = z
  .object({
    duration: z.string(),
    bpm: z.union([
      z.number(),
      z.string(),
      z.object({ min: z.number(), max: z.number() }).strict(),
      z.object({ from: z.number(), to: z.number() }).strict(),
    ]),
    styles: stringList.optional(),
  })
  .strict();

/** Spec file schema. Durations are strings ("60m", "7:30") so units are never ambiguous. */
export const sessionDocumentSchema = z
  .object({
    styles: stringList.optional(),
    bpm: z.union([z.string(), z.object({ min: z.number(), max: z.number() }).strict()]).optional(),
    duration: z.string().optional(),
    plan: z.union([z.string(), z.array(segmentSchema)]).optional(),
    shape: z.string().optional(),
    bpmTolerance: z.union([z.string(), z.number()]).optional(),
    halftime: z.boolean().optional(),
    trim: z.string().optional(),
    crossfade: z.string().optional(),
    seed: z.union([z.number().int(), z.string()]).optional(),
  })
  .strict();

function issueMessage(issue: z.core.$ZodIssue): string {
  const path = issue.path.length > 0 ? `«${issue.path.join('.')}»` : 'el documento';
  switch (issue.code) {
    case 'unrecognized_keys':
      return `${path}: campo desconocido ${issue.keys.map((k) => `«${k}»`).join(', ')}.`;
    case 'invalid_type':
      return `${path}: tipo no válido (se esperaba ${issue.expected}).`;
    case 'invalid_union':
      return `${path}: valor no válido.`;
    default:
      return `${path}: ${issue.message}`;
  }
}

/** Parses a JSON or YAML spec file into raw session options. */
export function parseSpecDocument(text: string): Result<SessionInput> {
  let data: unknown;
  try {
    data = text.trimStart().startsWith('{') ? JSON.parse(text) : parseYaml(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message.split('\n')[0] : String(error);
    return {
      ok: false,
      errors: [{ field: 'spec', message: `el fichero no es JSON ni YAML válido: ${detail}` }],
    };
  }
  if (data === null || data === undefined) {
    return { ok: false, errors: [{ field: 'spec', message: 'el fichero está vacío.' }] };
  }
  const parsed = sessionDocumentSchema.safeParse(data);
  if (!parsed.success) {
    const errors: SpecError[] = parsed.error.issues.map((issue) => ({
      field: 'spec',
      message: issueMessage(issue),
    }));
    return { ok: false, errors };
  }
  return { ok: true, value: parsed.data as SessionInput };
}
