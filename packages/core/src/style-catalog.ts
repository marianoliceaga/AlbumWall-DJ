/**
 * The styles AlbumWall-DJ suggests, by family, with their typical tempo. Each row is one line of the
 * reference table: a style written with several names ("Afro House / Afro Tech") is split into
 * separate styles that share the row's data and count as neighbours of each other. `links` are the
 * styles its note says it mixes into ("Puente a…", "Engancha con…", "Combina con…").
 */
export interface StyleRow {
  family: string;
  names: readonly string[];
  /** Tempo range (BPM_min–BPM_max), when the table gives one. */
  bpm?: readonly [number, number];
  /** Tempo it is felt at, for half- or double-time styles (BPM_percibido). */
  perceivedBpm?: readonly [number, number];
  /** Tempo hub it is usually mixed around. */
  hub?: string;
  note?: string;
  links?: readonly string[];
}

/** Family for styles outside the table (the extra list and earlier suggestions). */
export const OTHER_FAMILY = 'Otros';

type Extra = Omit<StyleRow, 'family' | 'names' | 'bpm' | 'hub'>;

function rows(
  family: string,
  list: readonly [string, number | null, number | null, string, Extra?][],
): StyleRow[] {
  return list.map(([names, min, max, hub, extra]) => ({
    family,
    names: names.split('|'),
    ...(min !== null && max !== null ? { bpm: [min, max] as const } : {}),
    hub,
    ...extra,
  }));
}

export const STYLE_ROWS: readonly StyleRow[] = [
  ...rows('House', [
    [
      'Organic House|Downtempo House',
      110,
      120,
      '124-128',
      { note: 'Warm-up; engancha con Afro House', links: ['Afro House'] },
    ],
    ['Deep House', 118, 124, '124-128', { note: 'Base universal del house' }],
    [
      'Afro House|Afro Tech',
      118,
      124,
      '124-128',
      { note: 'Pasa a Melodic Techno o Tech House', links: ['Melodic Techno', 'Tech House'] },
    ],
    ['Soulful House|Gospel House', 120, 124, '124-128', { note: 'Ideal para acapellas' }],
    ['Chicago House|Classic House', 120, 126, '124-128', { note: 'Clásico' }],
    ['Acid House', 120, 128, '124-128', { note: 'Puente a Acid Techno', links: ['Acid Techno'] }],
    [
      'Disco House|French House|Filter House',
      118,
      126,
      '124-128',
      { note: 'Puente desde Nu-Disco', links: ['Nu-Disco'] },
    ],
    ["Funky House|Jackin' House", 122, 128, '124-128', { note: 'Groove alto' }],
    ['Lo-fi House|Outsider House', 115, 125, '124-128', { note: 'Alternativo' }],
    ['Tech House', 124, 128, '124-128', { note: 'El estilo más usado en pista' }],
    ['G-House', 122, 126, '124-128', { note: 'Influencia hip-hop' }],
    [
      'Bass House',
      124,
      128,
      '124-128',
      { note: 'Puente a UKG y Bassline', links: ['UK Garage', 'Bassline'] },
    ],
    ['Future House', 124, 128, '124-128', { note: 'Comercial' }],
    ['Progressive House', 122, 128, '124-128', { note: 'Sets largos y de construcción' }],
    [
      'Melodic House & Techno',
      120,
      126,
      '124-128',
      { note: 'Engancha con Progressive y Afro', links: ['Progressive House', 'Afro House'] },
    ],
    ['Electro House', 126, 130, '124-128', { note: 'Festival' }],
    ['Big Room', 126, 130, '124-128', { note: 'Festival / EDM' }],
    ['Dutch House', 126, 130, '124-128', { note: 'Festival / EDM' }],
    ['Melbourne Bounce', 126, 128, '124-128', { note: 'Festival / EDM' }],
    ['Slap House|Brazilian Bass', 120, 126, '124-128', { note: 'Comercial y radial' }],
    [
      'Latin House|Tribal House',
      122,
      128,
      '124-128',
      { note: 'Puente a Guaracha', links: ['Guaracha'] },
    ],
    ['Piano House|Italo House', 120, 126, '124-128', { note: 'Revival noventoso' }],
    ['Ballroom|Vogue Beats', 120, 130, '124-128', { note: 'Escena ballroom' }],
    ['Electro Swing', 120, 130, '124-128', { note: 'Nicho temático' }],
    ['Gqom', 120, 126, '124-128', { note: 'Sudáfrica; oscuro y percusivo' }],
    [
      'Amapiano',
      110,
      115,
      '~100-115',
      { note: 'Mezcla con Afrobeats y Afro House', links: ['Afrobeats', 'Afro House'] },
    ],
    ['House', 118, 130, '124-128', { note: 'El género a secas' }],
  ]),
  ...rows('Minimal', [
    ['Minimal', 120, 130, '124-128', { note: 'Seco y repetitivo' }],
    [
      'Minimal House|Deep Tech',
      122,
      126,
      '124-128',
      { note: 'Puente a Tech House', links: ['Tech House'] },
    ],
    ['Minimal Techno|Microhouse', 124, 130, '124-128'],
  ]),
  ...rows('Disco y afines', [
    ['Disco|Boogie', 110, 125, '124-128'],
    ['Nu-Disco', 115, 125, '124-128'],
    ['Italo Disco', 110, 125, '124-128'],
    ['Cosmic Disco|Space Disco', 110, 122, '124-128'],
    ['Dark Disco|Dark Italo', 118, 126, '124-128'],
    ['Hi-NRG', 120, 140, '124-128'],
    ['Indie Dance', 115, 125, '124-128'],
    ['Dance-Punk', 115, 130, '124-128'],
    ['Balearic', 100, 118, '~100-115'],
    ['Synthpop|Electropop', 110, 128, '124-128', { note: 'Bailable' }],
  ]),
  ...rows('Techno', [
    ['Dub Techno', 118, 128, '124-128', { note: 'Warm-up o after' }],
    [
      'Melodic Techno',
      120,
      126,
      '124-128',
      {
        note: 'Combina con Progressive y Melodic House',
        links: ['Progressive House', 'Melodic House & Techno'],
      },
    ],
    ['Detroit Techno', 125, 135, '124-128'],
    ['Hypnotic Techno|Raw Techno|Deep Techno', 125, 135, '124-128', { note: 'Sets largos' }],
    ['Peak Time Techno|Driving Techno', 128, 135, '124-128'],
    ['Hardgroove', 135, 145, '~140', { note: 'Revival fuerte 2024-2026' }],
    ['Acid Techno', 130, 145, '~140'],
    [
      'Rave Techno|Bouncy Techno',
      140,
      150,
      '~140',
      { note: 'Puente a Hard Techno y Trance', links: ['Hard Techno', 'Trance'] },
    ],
    ['Hard Techno', 145, 160, '~150-160'],
    ['Schranz', 150, 165, '~150-160'],
    ['Ghettotech|Detroit Electro', 140, 160, '~140'],
    ['Techno', 125, 150, '124-128', { note: 'El género a secas' }],
  ]),
  ...rows('Dark Techno', [
    ['Dark Techno', 128, 140, '~140', { note: 'Oscuro y pesado', links: ['Industrial Techno'] }],
    ['Industrial Techno', 130, 145, '~140'],
    [
      'EBM|Neo-EBM|Darkwave',
      120,
      135,
      '124-128',
      { note: 'Cruza con Industrial', links: ['Industrial Techno'] },
    ],
  ]),
  ...rows('Trance', [
    ['Progressive Trance', 128, 134, '124-128'],
    ['Vocal Trance|Uplifting Trance', 136, 140, '~140'],
    ['Tech Trance', 135, 145, '~140'],
    ['Hard Trance', 140, 150, '~140'],
    ['Trance Revival|Hypertrance', 140, 155, '~140'],
    ['Goa', 140, 148, '~140'],
    ['Progressive Psy', 136, 140, '~140'],
    ['Full-On Psytrance', 143, 148, '~140'],
    ['Dark Psy|Forest Psy', 148, 165, '~150-160'],
    ['Hi-Tech Psy', 170, 200, '~174'],
  ]),
  ...rows('Breakbeats', [
    ['Breakbeat|Breakbeats|Breaks', 125, 140, '124-128'],
    ['Nu Skool Breaks', 130, 140, '~140'],
    ['Florida Breaks', 125, 135, '124-128'],
    ['Big Beat', 120, 140, '124-128'],
    ['Breakbeat Hardcore|Old-School Rave', 145, 165, '~150-160'],
    ['Glitch Hop', 105, 115, '~100-115'],
    ['Midtempo Bass', 100, 110, '~100-115'],
  ]),
  ...rows('Electro', [
    ['Electro|Miami Bass', 125, 135, '124-128'],
    ['Electroclash', 120, 130, '124-128'],
    ['Nu Rave', 120, 135, '124-128'],
    ['Electro Funk', 110, 125, '~100-115'],
  ]),
  ...rows('UK Bass y Club', [
    ['UK Funky', 128, 132, '124-128', { note: 'Puente desde el house', links: ['House'] }],
    ['UK Garage|2-Step|Speed Garage', 130, 138, '~140'],
    ['Future Garage', 130, 140, '~140'],
    ['Bassline', 135, 142, '~140', { note: 'Combina con Bass House', links: ['Bass House'] }],
    ['Grime', 140, 140, '~140'],
    ['UK Drill|Brooklyn Drill', 140, 140, '~140', { perceivedBpm: [70, 70] }],
    ['Dubstep|Deep Dubstep', 140, 140, '~140', { perceivedBpm: [70, 70] }],
    ['Brostep|Riddim|Tearout', 140, 150, '~140', { perceivedBpm: [70, 75] }],
    ['Melodic Dubstep', 140, 150, '~140', { perceivedBpm: [70, 75] }],
    [
      'Jersey Club|Baltimore Club|Philly Club',
      130,
      145,
      '~140',
      { note: 'Sirve como edit de cualquier tema' },
    ],
    ['Wave', 120, 150, '~140'],
    ['Footwork|Juke', 160, 160, '~150-160', { perceivedBpm: [80, 80] }],
  ]),
  ...rows('Drum & Bass', [
    ['Jungle', 160, 175, '~174'],
    ['Liquid', 172, 176, '~174'],
    ['Rollers', 172, 176, '~174'],
    ['Dancefloor DnB|Jump-Up', 172, 176, '~174'],
    ['Neurofunk', 172, 176, '~174'],
    ['Darkstep|Techstep', 172, 178, '~174'],
    ['Minimal DnB', 172, 174, '~174'],
    ['Drumstep|Halftime', 172, 176, '~174', { perceivedBpm: [86, 86] }],
    ['Breakcore', 160, 200, '~174', { note: 'Experimental' }],
  ]),
  ...rows('Hard Dance', [
    ['Hard House', 140, 150, '~140'],
    ['Jumpstyle', 140, 150, '~140'],
    ['Euphoric Hardstyle|Rawstyle', 150, 160, '~150-160'],
    ['Makina', 160, 180, '~150-160', { note: 'Española' }],
    ['UK Hardcore|Happy Hardcore', 165, 180, '~174'],
    ['Hardcore|Gabber', 160, 200, '~174'],
    ['Frenchcore', 190, 210, '200+'],
    ['Uptempo', 200, 220, '200+'],
    ['Speedcore', 250, 300, '200+', { note: 'Poco bailable' }],
  ]),
  ...rows('EDM y Crossover', [
    ['Future Bass', 130, 160, '~140', { perceivedBpm: [65, 80], note: 'Suele ir en half-time' }],
    ['Tropical House', 100, 115, '~100-115'],
    ['EDM Trap|Hybrid Trap', 140, 150, '~140', { perceivedBpm: [70, 75] }],
    ['Moombahton', 108, 112, '~100-115'],
    ['Moombahcore', 110, 115, '~100-115'],
    ['Phonk|Drift Phonk|Brazilian Phonk', 120, 160, '~140'],
    ['Hyperpop', 140, 180, '~150-160'],
    ['Eurodance', 125, 145, '124-128', { note: 'Revival' }],
    ['Eurobeat', 150, 160, '~150-160'],
    ['Dance-Pop', 115, 128, '124-128'],
  ]),
  ...rows('Latino y urbano', [
    [
      'Reggaetón|Perreo',
      88,
      100,
      '~100-115',
      { note: 'Se dobla contra DnB o Footwork', links: ['Drum and Bass', 'Footwork'] },
    ],
    ['Latin Trap', 130, 150, '~140', { perceivedBpm: [65, 75] }],
    ['RKT|Turreo|Cumbia villera', 95, 100, '~100-115', { note: 'Argentino' }],
    ['Cumbia digital|Cumbia electrónica|Cumbia argentina', 90, 110, '~100-115'],
    [
      'Dembow dominicano',
      115,
      130,
      '124-128',
      { note: 'Puente a Moombahton y House', links: ['Moombahton', 'House'] },
    ],
    [
      'Guaracha|Aleteo',
      128,
      135,
      '124-128',
      { note: 'Engancha directo con Tech House', links: ['Tech House'] },
    ],
    ['Tribal Guarachero', 125, 135, '124-128', { note: 'Mexicano' }],
    ['Funk Carioca|Baile Funk', 125, 135, '124-128'],
    [
      'Funk Mandelão|Funk Automotivo',
      130,
      150,
      '~140',
      { note: 'Mezcla con Phonk', links: ['Phonk'] },
    ],
    ['Brega Funk', 85, 100, '~100-115'],
    ['Latin Pop urbano', 90, 110, '~100-115'],
    ['Cachengue', null, null, 'Varios', { note: 'Formato de set fiestero; no es un género' }],
  ]),
  ...rows('Afro y global', [
    ['Afrobeats|Afropop', 95, 115, '~100-115'],
    ['Afroswing', 100, 110, '~100-115'],
    ['Kuduro', 130, 140, '~140'],
    ['Ghetto Zouk|Kizomba', 80, 100, '~100-115', { note: 'Remix' }],
    ['Dancehall', 90, 110, '~100-115'],
    ['Soca', 150, 160, '~150-160'],
    ['Shatta', 100, 110, '~100-115'],
    ['Singeli', 200, 220, '200+'],
    ['Balkan Beats', 110, 130, '124-128'],
    ['Bhangra', 90, 110, '~100-115', { note: 'Remix' }],
  ]),
  ...rows('Hip-hop y R&B', [
    ['Hip-hop|Club Rap', 85, 100, '~100-115'],
    ['Trap', 130, 150, '~140', { perceivedBpm: [65, 75] }],
    ['Drill', 140, 140, '~140', { perceivedBpm: [70, 70] }],
    ['Jersey Drill', 140, 150, '~140'],
    ['Crunk', 75, 80, '~150-160', { perceivedBpm: [150, 160] }],
    ['New Orleans Bounce', 95, 105, '~100-115'],
    ['Hyphy', 95, 105, '~100-115'],
    ['Memphis Rap', 60, 75, '~140', { perceivedBpm: [120, 150] }],
    ['R&B|Afro R&B', 90, 110, '~100-115'],
    ['Miami Bass', 125, 135, '124-128'],
  ]),
  ...rows('Tango Electrónico', [
    [
      'Tango Electrónico|Electrotango|Electronic Tango|Neotango',
      100,
      125,
      '~100-115',
      { note: 'Tango con bases electrónicas' },
    ],
  ]),
];

/**
 * Styles outside the table, in "Otros": the extra list, then earlier suggestions. Names that are
 * already in the table (after normalizing) are skipped where they are listed.
 */
export const OTHER_STYLES: readonly string[] = [
  'Bachata',
  'Merengue',
  'Cumbia',
  'Samba',
  'Mambo',
  'Bolero',
  'Son Cubano',
  'Rumba',
  'Reggaetón',
  'Tango',
  'Hip Hop',
  'Rock and Roll',
  'Pop',
  'Funk',
  'Synth Pop',
  'Drum and Bass',
  'Dubstep',
  'House',
  'Techno',
  'Trance',
  'Minimal',
  'Cumbia colombiana',
  'Vallenato',
  'Salsa',
  'Rap',
  'Rock',
  'Latin',
  'Downtempo',
  'Lo-fi',
];
