import { bpmWindowsFor, stylesOf, type CandidateTrack, type SessionSpec } from '@batidj/core';
import type { CandidateRequest, CatalogProvider, ProgressListener } from './provider';

export function candidateRequestFor(spec: SessionSpec): CandidateRequest {
  const bpmWindows = bpmWindowsFor(spec);
  return {
    styles: stylesOf(spec),
    ...(bpmWindows ? { bpmWindows } : {}),
    allowHalfDouble: spec.allowHalfDouble,
  };
}

/** Candidates for a session from every provider, deduplicated by id. */
export async function loadCandidates(
  spec: SessionSpec,
  providers: readonly CatalogProvider[],
  onProgress?: ProgressListener,
): Promise<{ tracks: CandidateTrack[]; notes: string[] }> {
  const request = candidateRequestFor(spec);
  const byId = new Map<string, CandidateTrack>();
  const notes: string[] = [];
  for (const provider of providers) {
    const result = await provider.fetchCandidates(request, onProgress);
    for (const track of result.tracks) if (!byId.has(track.id)) byId.set(track.id, track);
    notes.push(...result.notes);
  }
  return { tracks: [...byId.values()], notes };
}
