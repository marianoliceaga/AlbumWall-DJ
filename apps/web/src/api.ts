import type { BpmWindow, CandidateTrack } from '@batidj/core';

export type Catalog = 'audius' | 'local' | 'synthetic';

export interface ServerConfig {
  catalogs: Catalog[];
  musicDir: string | null;
}

export interface CandidateRequest {
  styles: string[];
  bpmWindows?: BpmWindow[];
  allowHalfDouble: boolean;
}

async function json<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `Error del servidor (HTTP ${res.status}).`);
  return body;
}

export async function getConfig(): Promise<ServerConfig> {
  return json<ServerConfig>(await fetch('/api/config'));
}

export async function fetchCandidates(
  catalogs: Catalog[],
  request: CandidateRequest,
): Promise<{ tracks: CandidateTrack[]; notes: string[] }> {
  return json(
    await fetch('/api/candidates', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ catalogs, request }),
    }),
  );
}
