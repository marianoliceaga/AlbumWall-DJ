import type { BpmWindow, CandidateTrack, ProviderId } from '@batidj/core';

/** What a session needs from a catalog: styles and tempo ranges worth fetching. */
export interface CandidateRequest {
  styles: string[];
  /** Undefined means any tempo (styles-only sessions). */
  bpmWindows?: BpmWindow[];
  allowHalfDouble: boolean;
  /** Playlists of the music folder (see listPlaylists): its other tracks become stand-ins. */
  playlists?: string[];
}

export interface ProviderResult {
  tracks: CandidateTrack[];
  /** Short user-facing notes, in Spanish (counts, skipped tracks…). */
  notes: string[];
}

export type ProgressListener = (message: string) => void;

export interface CatalogProvider {
  readonly id: ProviderId;
  fetchCandidates(
    request: CandidateRequest,
    onProgress?: ProgressListener,
  ): Promise<ProviderResult>;
}
