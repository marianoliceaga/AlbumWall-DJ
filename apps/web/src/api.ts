import type {
  AudioAnalysisSummary,
  BpmOverride,
  BpmOverrides,
  BpmWindow,
  CandidateTrack,
} from '@batidj/core';

export type Catalog = 'audius' | 'archive' | 'local' | 'synthetic';

export interface ServerConfig {
  catalogs: Catalog[];
  musicDir: string | null;
  /** M3U playlists found in the music folder. */
  playlists?: { id: string; name: string }[];
}

export interface CandidateRequest {
  styles: string[];
  bpmWindows?: BpmWindow[];
  allowHalfDouble: boolean;
  playlists?: string[];
}

async function json<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `Error del servidor (HTTP ${res.status}).`);
  return body;
}

export async function getConfig(): Promise<ServerConfig> {
  return json<ServerConfig>(await fetch('/api/config'));
}

/** Candidates with the sources' own BPM; the app applies the user's corrections itself. */
export async function fetchCandidates(
  catalogs: Catalog[],
  request: CandidateRequest,
): Promise<{ tracks: CandidateTrack[]; notes: string[] }> {
  return json(
    await fetch('/api/candidates', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ catalogs, request, applyOverrides: false }),
    }),
  );
}

export async function getOverrides(): Promise<BpmOverrides> {
  return json<BpmOverrides>(await fetch('/api/overrides'));
}

export async function saveOverride(
  trackId: string,
  bpm: string,
  key: string,
): Promise<BpmOverride> {
  const res = await fetch(`/api/overrides/${encodeURIComponent(trackId)}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ bpm, ...(key.trim() ? { key } : {}) }),
  });
  return (await json<{ override: BpmOverride }>(res)).override;
}

/** Has the server listen to a local or Internet Archive track (a few seconds): tempo and key, stored for next time. */
export async function analyzeTrack(trackId: string): Promise<AudioAnalysisSummary> {
  const res = await fetch(`/api/analyze/${encodeURIComponent(trackId)}`, { method: 'POST' });
  return (await json<{ analysis: AudioAnalysisSummary }>(res)).analysis;
}

export async function deleteOverride(trackId: string): Promise<void> {
  const res = await fetch(`/api/overrides/${encodeURIComponent(trackId)}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) throw new Error(`Error del servidor (HTTP ${res.status}).`);
}
