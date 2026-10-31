import { normalizeStyle } from '@batidj/core';

/** Genre values the Audius API accepts (from its OpenAPI description). */
export const AUDIUS_GENRES = [
  'Electronic',
  'Rock',
  'Metal',
  'Alternative',
  'Hip-Hop/Rap',
  'Experimental',
  'Punk',
  'Folk',
  'Pop',
  'Ambient',
  'Soundtrack',
  'World',
  'Jazz',
  'Acoustic',
  'Funk',
  'R&B/Soul',
  'Devotional',
  'Classical',
  'Reggae',
  'Country',
  'Blues',
  'Latin',
  'Lo-Fi',
  'Hyperpop',
  'Dancehall',
  'Techno',
  'Trap',
  'House',
  'Tech House',
  'Deep House',
  'Disco',
  'Electro',
  'Jungle',
  'Progressive House',
  'Hardstyle',
  'Glitch Hop',
  'Trance',
  'Future Bass',
  'Future House',
  'Tropical House',
  'Downtempo',
  'Drum & Bass',
  'Dubstep',
  'Jersey Club',
  'Vaporwave',
  'Moombahton',
] as const;

export interface AudiusQuery {
  genre?: string;
  /** Free-text query; empty when the genre filter is enough. */
  query: string;
}

/** Styles with no Audius genre of their own: search a parent genre plus the style name. */
const SUBSTYLES: Record<string, AudiusQuery> = {
  'hip hop': { genre: 'Hip-Hop/Rap', query: '' },
  rap: { genre: 'Hip-Hop/Rap', query: '' },
  'r and b': { genre: 'R&B/Soul', query: '' },
  rnb: { genre: 'R&B/Soul', query: '' },
  soul: { genre: 'R&B/Soul', query: '' },
  lofi: { genre: 'Lo-Fi', query: '' },
  'nu disco': { genre: 'Disco', query: 'nu disco' },
  minimal: { genre: 'Techno', query: 'minimal' },
  'minimal techno': { genre: 'Techno', query: 'minimal' },
  'melodic techno': { genre: 'Techno', query: 'melodic' },
  'hypnotic techno': { genre: 'Techno', query: 'hypnotic' },
  'acid techno': { genre: 'Techno', query: 'acid' },
  'afro house': { genre: 'House', query: 'afro' },
  'tribal house': { genre: 'House', query: 'tribal' },
  'acid house': { genre: 'House', query: 'acid' },
  reggaeton: { genre: 'Latin', query: 'reggaeton' },
  dembow: { genre: 'Latin', query: 'dembow' },
  cumbia: { genre: 'Latin', query: 'cumbia' },
  // Audius has only a handful of tracks tagged with these regional names: search all cumbia.
  'cumbia villera': { genre: 'Latin', query: 'cumbia' },
  'cumbia argentina': { genre: 'Latin', query: 'cumbia' },
  'cumbia colombiana': { genre: 'Latin', query: 'cumbia' },
  'trap latino': { query: 'trap latino' },
  salsa: { genre: 'Latin', query: 'salsa' },
  bachata: { genre: 'Latin', query: 'bachata' },
  vallenato: { genre: 'Latin', query: 'vallenato' },
  merengue: { genre: 'Latin', query: 'merengue' },
};

const BY_NORMALIZED = new Map(AUDIUS_GENRES.map((g) => [normalizeStyle(g), g] as const));

/** How to search Audius for a style: its own genre, a parent genre plus text, or text alone. */
export function audiusQueryFor(style: string): AudiusQuery {
  const n = normalizeStyle(style);
  const genre = BY_NORMALIZED.get(n);
  if (genre) return { genre, query: '' };
  return SUBSTYLES[n] ?? { query: n };
}
