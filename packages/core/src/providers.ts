import type { ProviderId } from './types';

export interface ProviderPolicy {
  /** User-facing name, in Spanish. */
  label: string;
  /**
   * Whether two tracks may sound at once (crossfades). Spotify forbids it; with Audius and local
   * files the audio goes through AlbumWall-DJ, so real crossfades are allowed.
   */
  allowsOverlap: boolean;
}

export const PROVIDER_POLICIES: Record<ProviderId, ProviderPolicy> = {
  synthetic: { label: 'sintético', allowsOverlap: true },
  audius: { label: 'Audius', allowsOverlap: true },
  archive: { label: 'Internet Archive', allowsOverlap: true },
  local: { label: 'archivos locales', allowsOverlap: true },
  spotify: { label: 'Spotify', allowsOverlap: false },
};
