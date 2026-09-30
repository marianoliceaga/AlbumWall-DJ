import { parseOverride } from '@batidj/sources';
import type { CliIo } from './io';

export interface BpmOptions {
  key?: string;
  clear?: boolean;
  list?: boolean;
}

/** `batidj bpm`: list, set or clear manual BPM corrections. */
export async function runBpm(
  trackId: string | undefined,
  bpm: string | undefined,
  options: BpmOptions,
  io: CliIo,
): Promise<number> {
  const store = await io.openOverrides();
  if (options.list || (!trackId && !options.clear)) {
    const entries = Object.entries(store.all());
    if (entries.length === 0) io.out('No hay correcciones de BPM.\n');
    for (const [id, o] of entries) io.out(`${id}  ${o.bpm} BPM${o.key ? `  ${o.key}` : ''}\n`);
    return 0;
  }
  if (!trackId) {
    io.err('bpm: indica la pista (su id aparece en «batidj plan --json»).\n');
    return 1;
  }
  if (options.clear) {
    const removed = await store.delete(trackId);
    io.out(removed ? `Corrección borrada: ${trackId}\n` : `No había corrección para ${trackId}\n`);
    return 0;
  }
  const override = parseOverride(bpm, options.key);
  if (typeof override === 'string') {
    io.err(`bpm: ${bpm === undefined ? 'indica el BPM correcto.' : override}\n`);
    return 1;
  }
  await store.set(trackId, override);
  io.out(`Guardado: ${trackId} → ${override.bpm} BPM${override.key ? ` (${override.key})` : ''}\n`);
  return 0;
}
