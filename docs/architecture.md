# Arquitectura de AlbumWall-DJ

Documento de diseño de la fase 0. Complementa a `PROMPT.md` (qué se construye) y a `docs/api-notes.md` (qué
permiten hoy las APIs). Las decisiones numeradas (D1, D2…) están al final.

## Visión general

AlbumWall-DJ convierte una especificación de sesión (estilos, rango de BPM y/o segmentos) en un **plan** (lista ordenada
de pistas con horas de inicio y recortes) y lo reproduce en Spotify **sin solapar nunca dos pistas**.

```mermaid
flowchart LR
  subgraph Entrada
    T["Texto: --styles, --bpm, --plan…"] --> P[parseSpec]
    J["JSON/YAML (--spec)"] --> V
    P --> V[validateSpec]
  end
  V --> S[SessionSpec]
  S --> C[buildTargetCurve]
  S --> Q[Obtención de candidatos]
  Q --> B[Resolución de BPM]
  B --> Pool[(Pool de candidatos con BPM)]
  C --> PL[planMix]
  Pool --> PL
  PL --> M[MixPlan]
  M --> O[PlaybackOrchestrator]
  O -->|Modo Control AlbumWall-DJ| SDK[Web Playback SDK]
  O -->|Modo Cola Spotify| CON[Dispositivo Spotify Connect]
  M --> X[Exportar playlist / JSON]
  U[Acciones del usuario: fijar, vetar, saltar, editar tramo] --> R[replan]
  R --> PL
```

## Módulos

Monorepo pnpm. Los paquetes internos exportan código TypeScript fuente (sin paso de build, D2).

| Paquete             | Responsabilidad                                                                                                                                                                                                               | E/S                                                                | Fase               |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------ |
| `packages/core`     | Tipos de dominio, parser y validación de la especificación, curva objetivo, BPM efectivo (mitad/doble), Camelot, planificador, relajaciones, replanificación, catálogo sintético, lógica pura del orquestador de reproducción | **Ninguna** (puro, determinista)                                   | 0–1, 3–4           |
| `packages/analysis` | Análisis del audio (fase 5): FFT, envolvente de ataques por bandas, tempo, rejilla de golpes, patrón rítmico y tonalidad                                                                                                      | **Ninguna** (puro; corre en Node, en un Web Worker y en los tests) | 5                  |
| `packages/sources`  | Audius, archivos locales (etiquetas y análisis del audio decodificado con `audio-decode`), caché JSON, correcciones de BPM                                                                                                    | Red y disco                                                        | 2, 4–5             |
| `apps/server`       | Fastify: OAuth PKCE (el refresh token nunca sale del servidor), entrega de access tokens al SDK, API de candidatos y BPM, overrides manuales, borrado de caché; en producción sirve la web compilada                          | HTTP                                                               | 0 (esqueleto), 2–4 |
| `apps/web`          | Vite + React: formulario y editor de segmentos, gráfica, lista del plan, reproductor (SDK), avisos. Ejecuta el planificador en el navegador para replanificar en < 1 s                                                        | Navegador                                                          | 0 (esqueleto), 3–4 |
| `apps/cli`          | `batidj plan` (tabla o `--json`), `batidj play` (dispositivo Connect), `batidj login`                                                                                                                                         | Terminal                                                           | 0 (esqueleto), 1–3 |
| `apps/desktop`      | Electron: arranca el servidor dentro de la aplicación y abre la web en una ventana; `.exe` portátil e instalador para Windows x64                                                                                             | Ventana, disco                                                     | Escritorio         |

Regla de dependencias: `core` no depende de nada del repo; `analysis` depende de `core`; `sources` depende de
`core` y `analysis`; las apps dependen de `core`, `sources` (Node) o `analysis` (web). Ninguna app importa de otra, salvo `apps/desktop`,
que envuelve el servidor (`@batidj/server/app`, D25).

## Modelo de dominio (`packages/core`)

Unidades: **segundos** (número decimal) en todo el núcleo; los milisegundos solo existen en la frontera con
Spotify. BPM como número decimal.

```ts
type BpmSpec =
  | { kind: 'fixed'; bpm: number } // 124
  | { kind: 'ramp'; from: number; to: number } // 124>128
  | { kind: 'range'; min: number; max: number }; // 120-124

interface SegmentSpec {
  durationSec: number;
  bpm: BpmSpec;
  styles?: string[];
}

interface SessionSpec {
  styles: string[]; // normalizados; vacío = biblioteca del usuario
  bpmRange?: { min: number; max: number };
  durationSec?: number | 'infinite'; // modos sin segmentos
  segments?: SegmentSpec[];
  shape: 'asc' | 'flat' | 'desc' | 'wave';
  bpmTolerancePct: number; // 3 por defecto
  allowHalfDouble: boolean; // true por defecto
  maxTrimSec: number; // 0 = sin recortes
  seed: number;
}

// Banda aceptable en t
interface TargetPoint {
  ideal: number;
  min: number;
  max: number;
}

interface TargetCurve {
  durationSec: number | 'infinite';
  boundariesSec: number[];
  at(t: number): TargetPoint;
  segmentAt(t: number): number;
}

interface BpmInfo {
  bpm: number;
  key?: CamelotKey; // '8A', '9B'…
  source: 'manual' | 'getsongbpm' | 'deezer' | 'analysis' | 'synthetic';
  confidence: number; // 0..1
  octaveAdjusted?: boolean; // corregido ×2 o ×½ por el rango típico del estilo
  resolvedAt: string; // ISO 8601
}

interface CandidateTrack {
  id: string;
  uri: string;
  title: string;
  artists: string[];
  durationSec: number;
  imageUrl?: string;
  spotifyUrl?: string;
  styles: string[]; // estilos de las búsquedas que la encontraron (D5)
  bpm?: BpmInfo;
}

interface PlanEntry {
  track: CandidateTrack;
  startSec: number; // inicio en la sesión
  cueInSec: number;
  cueOutSec: number; // recortes dentro de la pista (0 y durationSec si no hay)
  effectiveBpm: number;
  tempoFactor: 0.5 | 1 | 2; // mitad/doble tempo
  targetBpm: number;
  deviationPct: number;
  segmentIndex: number;
  pinned: boolean;
}

interface PlanWarning {
  code: string;
  message: string; // en español
  segmentIndex?: number;
}

interface MixPlan {
  entries: PlanEntry[];
  segments: { requestedEndSec: number; actualEndSec: number; meanBpm: number }[];
  warnings: PlanWarning[];
  relaxations: string[]; // escalones aplicados, en orden
  seed: number;
}
```

Los tipos definitivos están en `packages/core/src/types.ts`. En la fase 1 se añadieron `infinite` y
`durationSec` (el horizonte en sesiones continuas) a `TargetCurve` y `MixPlan`, y los códigos de aviso
(`PlanWarningCode`: `relaxed`, `incomplete`, `boundary-off`, `missing-bpm`, `horizon`, `short-segment`,
`ignored-option`).

## Especificación de entrada

- `parsePlan(text)` implementa la gramática de `--plan`; `parseSessionInput(input)` convierte las opciones en bruto
  (CLI o fichero) en `SessionSpec`. Los errores son `SpecError { field, message, position?, suggestion? }` en
  español y se recogen todos, no solo el primero (p. ej. `"15m@12O"` → «Posición 5: se esperaba un número de BPM.
  ¿Quisiste decir «120»?»). `formatSpecError` los pinta con un `^` bajo el fallo.
- `validateSpec(spec)` aplica las reglas semánticas de `PROMPT.md`: al menos una de las tres entradas; un
  segmento fuera del `bpmRange` es un error que nombra el tramo; en rampas se comprueban ambos extremos; en rangos,
  que estén contenidos en `bpmRange`.
- `parseSpecDocument(text)` lee JSON o YAML y lo valida con **zod**; produce las mismas opciones en bruto, así
  que texto, fichero y editor visual acaban en el mismo `SessionSpec`. En el fichero las duraciones son siempre
  texto (`"60m"`) para que la unidad no sea ambigua. `formatPlan(segments)` hace el camino inverso (ida y vuelta
  sin pérdidas, cubierto por un test con 200 planes aleatorios).

## Curva objetivo

- **Segmentos:** fronteras en tiempo absoluto acumulado. `fixed` → banda de un punto; `ramp` → interpolación
  lineal; `range` → banda `[min, max]` con `ideal` en el centro.
- **Solo rango:** `asc` sube de `min` a `max` durante el 70 % del tiempo y se mantiene; `desc` al revés; `flat` en
  el centro con banda completa; `wave` es una sinusoide suave de periodo aproximado de 20 min dentro del rango.
- **Solo estilos:** curva plana en la mediana del BPM del pool, con banda entre los percentiles 25 y 75.
- **Sesión infinita:** se planifica un horizonte (60 min por defecto, `horizonSec`) y el resto se planificará sobre
  la marcha con `replanMix` (fase 4).

## Planificador

Implementado en `packages/core/src/planner/` (fase 1).

1. **BPM efectivo:** cada candidato entra en el índice como `bpm`, y además como `2·bpm` y `bpm/2` si se permite
   mitad/doble tempo. El `bpmRange` global es un **filtro duro** sobre el BPM efectivo.
2. **Índice:** opciones ordenadas por BPM efectivo; en cada paso se consulta por búsqueda binaria la ventana de BPM
   que la curva admite entre `t + duración mínima/2` y `t + duración máxima/2`.
3. **Restricciones duras** (definen qué candidatos son elegibles): BPM efectivo a no más de la tolerancia de la
   banda objetivo en el punto medio de la pista; estilo del tramo (o vecino, si esa relajación está activa); pista
   no usada; artista ausente de las últimas 4 pistas; salto respecto a la pista anterior ≤ tolerancia dentro de un
   tramo (en un cambio de tramo puede seguir el escalón que pide el plan); punto medio antes del final.
4. **Coste de una pista** (pesos en `DEFAULT_WEIGHTS`): `(desviación de la banda / tolerancia)²`, atracción hacia
   `ideal`, diferencia entre el salto real y el que pide la curva, choque Camelot, estilo vecino, confianza baja
   del BPM, error de frontera y un ruido pequeño con semilla (para que semillas distintas den sesiones distintas).
5. **Fronteras:** una pista pertenece al tramo donde cae su punto medio. Si cruza una frontera `b`, el error es
   `fin − b` cuando pertenece al tramo anterior y `b − inicio` cuando pertenece al siguiente. El coste es
   `(error / escala)²`, con escala de 90 s sin recorte y 10 s con recorte (así, con `--trim`, la exactitud manda).
6. **Recortes** (`maxTrimSec` > 0): si una pista del tramo anterior cruza la frontera, se adelanta su `cueOutSec`
   hasta `maxTrimSec` para terminar en ella. En la fase 1 solo se recorta el final (fade-out); retrasar
   `cueInSec` queda como mejora.
7. **Búsqueda:** beam search sincronizada por número de pistas (ancho 8, 12 hijos por estado). Para no llegar a
   una frontera en una posición imposible de cuadrar, el ranking suma una **heurística**: un programa dinámico por
   tramo (rejilla de 5 s) que estima el menor error alcanzable con las duraciones disponibles. Cada estado ofrece
   también «terminar aquí» como final alternativo. Todo es determinista con la semilla (mulberry32).
8. **Relajaciones:** si el mejor plan termina antes de lo pedido por más de la tolerancia de frontera (90 s, o 10 s
   con recorte), se repite la búsqueda con el
   siguiente escalón acumulado: tolerancia 5 % → 8 %, mitad/doble tempo, estilos vecinos, hueco de artista 2. Cada
   escalón genera un aviso `relaxed`. Si aun así no alcanza, se devuelve el plan parcial con un aviso `incomplete`;
   nunca una excepción. Las relajaciones son globales, no por tramo.
9. **Replanificación:** `replanAfter` / `replanMix` conservan las entradas que ya han empezado, respetan las fijadas
   como anclas y planifican el resto; admiten `excludeIds` (vetos). Unos 10–20 ms con 400 candidatos (objetivo:
   < 1 s). Ver «Cambios en directo».
10. **Pistas sin BPM:** se dejan fuera con un aviso `missing-bpm`, también en el modo «solo estilos». Admitirlas con
    penalización (como sugiere `PROMPT.md`) se decidirá en la fase 2, cuando existan en datos reales.

## Fuentes de música (`packages/sources`, fase 2)

Cada fuente implementa `CatalogProvider.fetchCandidates(request)`. `loadCandidates(spec, providers)` construye la
petición a partir de la sesión (`stylesOf(spec)` y `bpmWindowsFor(spec)`: una ventana de BPM por tramo, ampliada a
la tolerancia máxima de las relajaciones, 8 %) y junta los resultados sin duplicados.

- **Audius** (`AudiusProvider`): por cada estilo y ventana, `GET /tracks/search` con `genre`, `bpm_min`/`bpm_max`,
  orden por popularidad y hasta 2 páginas de 100. Si se admite mitad/doble tempo, también la ventana a la mitad. El
  estilo pedido y el género de Audius pasan a `styles`; el BPM se corrige de octava con `STYLE_TEMPO_RANGES` y la
  confianza es 0,9 (fijado por el artista), 0,75 (análisis) o 0,6 (corregido). Se descartan pistas no
  reproducibles y las que duran menos de 90 s o más de 12 min.
- **Internet Archive** (`ArchiveProvider`): por cada estilo (6 como máximo), una búsqueda por tema en `netlabels` y
  `opensource_audio` y la ficha de 12 publicaciones; 16 pistas por estilo, una de cada publicación por turno, en su mejor
  formato (MP3 antes que FLAC). Solo licencias que permiten uso comercial y adaptación (BY, BY-SA, CC0, dominio público),
  comprobadas en la búsqueda y en la ficha. No da BPM: la web pide su análisis en segundo plano (`needsAnalysis`), de a
  dos, y `withAnalyses` las suma al plan. El servidor descarga cada pista a un archivo temporal para analizarla y pasa el
  audio al navegador (`/api/archive/stream`), que así puede mezclarlo sin depender de CORS.
- **Playlists** (`local/playlists.ts`): los M3U y M3U8 de la carpeta de música. Las pistas que no están en las elegidas
  llevan `fallback`, que en el planificador cuesta 10 puntos: solo entran si no encaja ninguna propia. Las propias no se
  limitan al rango de BPM (la curva sí cuenta), pueden ser de estilos vecinos y pueden repetir artista (3 puntos).
- **Archivos locales** (`LocalLibraryProvider`): recorre la carpeta, lee etiquetas y usa las carpetas como estilos;
  confianza 0,85 (etiquetas), 0,6 si se corrigió la octava. Devuelve toda la biblioteca: el planificador filtra.
  La familia de cada género (`genreFamily`) también cuenta como estilo; sin género en las etiquetas ni en las carpetas,
  `genreUnknown` evita que un filtro de estilos deje la pista fuera.
- **Sintético**: el catálogo de la fase 1, para pruebas sin red.
- **Spotify** (futuro, opcional): exige Premium; se mantiene el diseño de la fase 0 para cuando haga falta.
- **Red:** `HttpClient` secuencial con separación mínima entre peticiones (150 ms), reintentos en 429 y 5xx
  (respetando `Retry-After`) y en errores de red, con backoff exponencial.

### Política por fuente (`PROVIDER_POLICIES` en `core`)

| Fuente           | ¿Puede solapar (fundidos)? | Motivo                                               |
| ---------------- | -------------------------- | ---------------------------------------------------- |
| Audius           | Sí                         | El MP3 pasa por AlbumWall-DJ; la licencia lo permite |
| Internet Archive | Sí                         | Solo licencias que permiten adaptar                  |
| Archivos locales | Sí                         | Audio del propio usuario                             |
| Sintético        | Sí                         | Pruebas                                              |
| Spotify          | **No**                     | La Developer Policy prohíbe solapar y mezclar        |

El reproductor de la fase 3 hará **fundidos reales** entre pistas de Audius o locales (Web Audio) y transiciones
secuenciales solo con Spotify.

### Caché

Fichero JSON por fuente en `$XDG_CACHE_HOME/batidj` (o `~/.cache/batidj`), detrás de la interfaz `Cache`:
`audius.json` (páginas de búsqueda, 6 h), `archive.json` (búsquedas y fichas, 24 h), `local-tags.json` (etiquetas por ruta + tamaño + fecha de
modificación) y `analysis.json` (BPM y tonalidad calculados del audio, con la misma clave). `--no-cache` desactiva
las dos primeras; los análisis se usan siempre, porque rehacerlos cuesta segundos por pista. Se sustituirá por
SQLite si crece (D9).

## Servidor (`apps/server`, fase 3)

Fastify en `127.0.0.1:8787`. En desarrollo, Vite (`127.0.0.1:5173`) le reenvía `/api`; con `pnpm start` sirve
también la web compilada (`apps/web/dist`).

| Ruta                                  | Qué hace                                                                                                            |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `GET /health`                         | Comprobación de vida                                                                                                |
| `GET /api/config`                     | Catálogos disponibles (`local` solo si hay `BATIDJ_MUSIC_DIR`)                                                      |
| `POST /api/candidates`                | `{ catalogs, request }` → `{ tracks, notes }`; cuerpo validado con zod; 502 si Audius no responde                   |
| `GET /api/local/stream?id=…`          | Audio de un archivo local con soporte de rangos (`206`, `416`)                                                      |
| `GET/PUT/DELETE /api/overrides[/:id]` | Correcciones manuales de BPM (fase 4)                                                                               |
| `POST /api/analyze/:id`               | Calcula el BPM y la tonalidad de una pista local escuchando su audio y los guarda (fase 5); 422 si no se puede leer |

- **Seguridad:** solo responde a peticiones cuyo `Host` es `127.0.0.1`, `localhost` o `[::1]` (defensa contra DNS
  rebinding). El streaming local solo sirve archivos de audio **dentro** de la carpeta de música: se resuelve la
  ruta, se rechaza todo lo que salga de ella (`../`, rutas absolutas) y cualquier extensión que no sea de audio.
- El planificador no corre en el servidor (D3): la web pide candidatas y planifica en el navegador.

## Reproducción (fase 3)

### Línea de tiempo (`playbackTimeline` en `core`)

Calcula cuándo suena cada entrada y cómo entra y sale. Dos pistas consecutivas se solapan `crossfadeSec` solo si
las dos fuentes lo permiten (`PROVIDER_POLICIES`); si no, la siguiente empieza cuando termina la anterior, sin
ningún solape (criterio 9, con test de simulación). El planificador ya cuenta cada pista como su duración menos
el fundido, así que las fronteras de tramo se mantienen con fundidos.

### Motor (`apps/web/src/player/engine.ts`)

`MixPlayer` reproduce el plan con **dos platos alternos**. No depende del DOM: los platos (`Deck`) y el reloj
(`Ticker`) se inyectan, y los tests los simulan.

- Cada 100 ms mira la posición del plato activo y planifica la transición hacia la siguiente pista (una de las cuatro
  de [Transiciones](#transiciones)). Cuando llega su primer paso, la congela y la ejecuta.
- Sin solape permitido (fuente que no lo admite o sesión con fundido 0): para la pista y solo después arranca la
  siguiente.
- Todo se guía por posiciones de plato, así que saltar, pausar o un arranque lento no descuadran las transiciones
  siguientes. Saltar hace un fundido corto (2 s) de igual potencia (`crossfadeGains`); si la siguiente pista ya
  estaba preparándose en silencio, la hace entrar en vez de saltarla.
- Pistas sin audio (catálogo sintético) se saltan.
- **Pistas que no se pueden reproducir:** el motor pide un reemplazo (`Replacer`) para ese hueco. La sesión
  (`replaceUnplayable`) usa `swapEntry`, como el botón «Otra», con solo las candidatas que tienen audio, de
  cualquiera de las fuentes elegidas (Audius o archivos locales): misma posición, tempo y estilos, y la pista que
  falló queda vetada. Hay dos momentos:
  - **Antes de su turno:** si al descargar la siguiente pista para analizarla la descarga falla (error de red o
    HTTP), se reemplaza enseguida y la transición hacia la nueva es un fundido normal.
  - **Al reproducirla:** si el `<audio>` falla, la nueva entra en el mismo hueco. Si había un fundido en marcha,
    entra con fundido durante lo que le queda a la saliente.
    Si no hay ninguna que encaje (el planificador adelantaría la siguiente pista, lo que equivale a saltar) o fallan
    tres seguidas en el mismo hueco, se salta como antes.
- Un fallo de carga llega dos veces (evento `error` y rechazo de `play()`). Solo cuenta si el plato sigue con esa
  pista, para no tomarlo por un fallo del reemplazo (antes hacía saltar dos pistas en vez de una).

### Plato real (`webaudio.ts`)

Un `<audio crossOrigin="anonymous">` conectado a un filtro `lowshelf` (el ecualizador de graves: −30 dB por debajo
de 200 Hz para quitar el bajo) y a un `GainNode` de Web Audio. Los fundidos y los cambios de volumen son curvas
programadas con `setValueCurveAtTime` en el reloj de audio, y el motor las programa con 0,3 s de antelación para que
caigan en el golpe exacto aunque el reloj del motor vaya a 10 Hz; así que suenan suaves aunque el navegador ralentice los
temporizadores. El `AudioContext` se crea en el primer «Reproducir» (gesto del usuario, como exigen los
navegadores). Audius sirve los MP3 con `Access-Control-Allow-Origin: *` (comprobado), requisito para pasarlos por
Web Audio; los archivos locales llegan del mismo origen.

### Interfaz (`apps/web`)

Formulario (estilos, rango de BPM, duración o tramos, fuentes, ajustes avanzados), editor de tramos sincronizado
en los dos sentidos con el texto de `--plan` (con botón para aplicar la sugerencia de un error), gráfica SVG de BPM
objetivo frente a BPM de las pistas (con cruceta, tooltip, teclado y clic para reproducir desde una pista), tabla
del plan, barra de reproducción fija, avisos y fuentes. Colores de la paleta de referencia de visualización,
validados en claro y en oscuro; sin desbordamiento horizontal a 390 px.

**Estilos.** El catálogo de estilos (`packages/core/src/style-catalog.ts`) viene de la tabla de referencia: familia,
estilo, BPM mínimo y máximo, BPM percibido (estilos a medio tiempo), tempo central y nota. Un estilo con varios nombres
(«Afro House / Afro Tech») se separa en estilos distintos que comparten los datos de su fila; donde una parte quedaba
incompleta se rehízo el nombre («Organic / Downtempo House» → «Organic House» y «Downtempo House»; «Dark Psy /
Forest» → «Forest Psy»). De ahí `styles.ts` saca:

- `STYLE_SUGGESTIONS`: las sugerencias por familia, cada estilo una vez (se compara normalizado, así «Hip Hop» y
  «Hip-hop» son el mismo). La lista adicional y las sugerencias anteriores que no están en la tabla van a «Otros».
- `STYLE_TEMPO_RANGES`: los rangos de la tabla, por encima de los anteriores, para `correctOctave`. Una lectura al
  tempo percibido de un estilo a medio tiempo (70 en dubstep) se dobla a su rango (140).
- Vecinos: los nombres de una misma fila entre sí, y los estilos que nombra su nota («Puente a…», «Engancha con…»,
  «Combina con…», «Mezcla con…»), además de los pares anteriores.
- Transiciones: las familias House, Minimal, Disco y afines, Techno, Trance y Hard Dance cuentan como
  bombo a negras (cambio de
  bajos); Latino y urbano, Afro y global, y Hip-hop y R&B, como canciones (corte).

El campo (`components/StyleInput.tsx`, con la lógica pura en `styleSuggest.ts`) es un combobox accesible: sugiere
para el término tras la última coma (primero los nombres que empiezan por él, luego los que tienen una palabra que
empieza por él, luego los que lo contienen; sin acentos ni mayúsculas), deja fuera los estilos ya escritos, y al
elegir uno lo completa y añade «, » para el siguiente. Empieza vacío.

### Cambios en directo (fase 4)

Todo se replanifica en el navegador con el núcleo, conservando las entradas que ya han empezado (`keep` = la que
suena; −1 si no suena nada):

| Acción          | Función de `core` | Qué cambia                                                                            |
| --------------- | ----------------- | ------------------------------------------------------------------------------------- |
| Fijar / soltar  | —                 | Marca `pinned`; las fijadas se conservan como **anclas** en cualquier replanificación |
| Quitar          | `replanAfter`     | Veta la pista y replanifica lo que viene (menos lo fijado)                            |
| Otra parecida   | `swapEntry`       | Veta la pista y ancla **todas** las demás: el planificador solo rellena ese hueco     |
| Aplicar cambios | `replanAfter`     | Nueva especificación (y nuevas candidatas, que se suman al pool) para lo que viene    |
| Corregir BPM    | `applyOverrides`  | Guarda la corrección y replanifica con ella                                           |
| Sesión continua | `extendPlan`      | A 15 min del final del horizonte, planifica otra hora más                             |

**Anclas:** `planMix` recibe `anchors` (entradas futuras que deben quedarse). Planifica el hueco hasta cada ancla
con `stopAtSec` (la búsqueda termina en ese instante, tratado como frontera), coloca el ancla recalculando su tramo
y su BPM objetivo, y sigue. Solo el último tramo decide si hay que relajar.

**Reproductor:** `MixPlayer.update(plan)` cambia el plan sin cortar la pista que suena (si su posición no cambió);
las transiciones siguientes ya usan el plan nuevo.

**Correcciones de BPM:** se guardan en `$XDG_CONFIG_HOME/batidj/overrides.json` (o `~/.config/…`), compartido por
la web (`GET/PUT/DELETE /api/overrides`) y la CLI (`batidj bpm`). La web pide las candidatas con sus BPM originales
(`applyOverrides: false`) y aplica las correcciones ella misma, para poder deshacerlas sin volver a buscar. Las
pistas sin BPM aparecen en un panel donde se les puede poner uno.

### Puntos de mezcla

Muchas pistas terminan con un fundido largo o segundos de silencio, y algunas empiezan con silencio. Si el fundido
entre pistas ocupa justo los últimos segundos del archivo, se mezcla el silencio de una con el arranque de la otra y
no se oye ninguna transición (medido con pistas reales de Audius: la saliente estaba a −13, −26, −43 o −52 dB
respecto a su cuerpo durante el fundido). Por eso el reproductor no usa el final del archivo, sino dónde deja de
oírse:

- `mixPoints` (`packages/analysis`) mide el nivel cada medio segundo. La referencia es el percentil 70 de esos
  niveles, así que las intros, los cortes y los finales suaves no la mueven. **Entrada:** primer momento a −30 dB o
  más (salta el silencio inicial). **Salida:** último momento en que el nivel, suavizado en 2 s, sigue a −12 dB o
  más (antes del fundido de salida y del silencio final).
- `AnalyzingBeatSource` los calcula al decodificar cada pista (la que suena y la siguiente), con o sin «Cuadrar
  golpes», y mide las rejillas en esos puntos.
- `MixPlayer` termina cada pista en `min(cueOut, duración real, salida)` y empieza la siguiente en
  `max(cueIn, entrada)`. Sin análisis (pista aún no decodificada o fallo), sigue el plan como antes.
- Así cada pista dura unos segundos menos que en el plan y la sesión acaba un poco antes que su hora prevista; la
  sesión continua no se ve afectada.
- En la aplicación de escritorio, `backgroundThrottling: false` mantiene el reloj del reproductor a 10 Hz aunque la
  ventana esté minimizada.
- `mixPoints` también da dónde la pista ya suena a nivel pleno (`loudSec`: arranca «con fuerza» si llega en 8 s o
  menos) y dónde se apaga del todo (`endSec`; las transiciones ya no lo usan desde que se quitó «final a final»).

### Transiciones

`player/transitions.ts` elige y describe cada transición; el motor solo ejecuta el guion. Son cuatro técnicas
básicas de un DJ:

| Transición             | Qué hace                                                                                                                                                                                                                                       |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Fundido             | La saliente baja 6 dB de golpe y luego se apaga despacio durante el fundido de la sesión; a los tres cuartos entra la siguiente a volumen pleno, en un golpe de la saliente y en su primer golpe. Vale entre tempos y géneros distintos        |
| 2. Corte               | En el último golpe antes de que la saliente empiece a apagarse, cambio instantáneo a la siguiente, también desde donde suena fuerte                                                                                                            |
| 3. Mezcla de una frase | Con los tempos cuadrados: la siguiente arranca en silencio 4 compases para engancharse, suenan juntas 8 compases (cada una a −3 dB, como el crossfader en el centro) y la saliente se va en 1 compás                                           |
| 4. Cambio de bajos     | Con los tempos cuadrados: 4 compases en silencio, 8 compases con la entrante sin graves, cambio de bajos en el golpe (graves a la entrante, fuera de la saliente) y 8 compases más en los que la saliente, sin bajo, se apaga en los 4 últimos |

**Cuál usar** (`preferredTransitions`), de mejor a peor; si una no cabe en lo que queda de la saliente se pasa a la
siguiente, y el fundido siempre cabe (se acorta si hace falta):

1. Tempos que se pueden cuadrar (rejillas de las dos, «Cuadrar golpes» activado, ±8 %) entre géneros de bombo a
   negras (house y sus variantes, techno y sus variantes, trance, disco, electro): **cambio de bajos**, y si no cabe,
   **mezcla de una frase**.
2. Otros tempos que se pueden cuadrar: **mezcla de una frase**.
3. Canciones (urbano, latino, pop, rock, funk…) con rejillas conocidas cuya entrante arranca con fuerza, aunque los
   tempos no cuadren: **corte**.
4. Todo lo demás, y siempre que falte análisis o haya dudas: **fundido**.

Detalles:

- Todos los puntos del guion son posiciones de la saliente, contados en golpes hacia atrás desde su último golpe
  audible; así un arranque lento o una pausa no los descolocan.
- Con las frases de las pistas (`analyzeStructure`), `beatmix` prueba los pares de lugares posibles y se queda con el más
  barato: el cambio en el comienzo de una frase de cada pista, o a 8, 16… compases de él, con poca música perdida y sin
  acortar la mezcla. Cede como mucho 45 s del final. Los cortes y fundidos cambian en la última frase si está a menos
  de 20 s del final. Sin frases, o hasta conocerlas, todo es como se describe arriba.
- La entrante arranca siempre un poco antes y en silencio (1,5 s, o lo que permita el principio del archivo; 4
  compases en las mezclas cuadradas) y se corrige saltando mientras no suena, para estar en su sitio exacto cuando se
  oye. Medido en tests con platos que tardan 0,2 s en arrancar.
- El fundido de la sesión («Ajustes avanzados») es la duración del fundido (#1). Las demás duran lo que piden sus
  compases: un cambio de bajos a 125 BPM son 38 s y un corte, ninguno. Como el planificador cuenta el fundido de
  la sesión en cada transición, la duración real de la sesión se separa algo de la prevista (más corta con mezclas
  largas, más larga con cortes).
- La barra muestra la transición en curso y la próxima prevista (puede cambiar mientras se analiza el audio).

### Drop

Dos botones de la barra lanzan un drop a mano (`MixPlayer.drop`). La parte pura está en `transitions.ts`:

- **Tiempo** (`dropTiming`): empieza en el siguiente golpe de la rejilla de la pista que suena (sin rejilla, a su
  BPM desde la pulsación) y dura `DROP_BARS` = 8 compases, o los compases enteros que quepan antes del límite;
  con menos de uno no hay drop. Límite: el final audible de la pista para **Drop ▸ siguiente**; para **Drop aquí**,
  además, el comienzo de la transición planificada (`plannedAt`), para no pisarla.
- **Tensión**: durante los primeros 31 golpes de 32 (en 8 compases), un filtro paso alto con algo de resonancia
  (Q 1,4) sube de 10 Hz a 1,2 kHz en curva exponencial (`Deck.sweepHighPass`, primer nodo de cada plato), y un
  ruido blanco filtrado en banda que sube de 300 Hz a 7 kHz crece hasta −9 dB (`Effects.riser`, sintetizado en
  `webaudio.ts` y mezclado en el bus maestro, así que pasa por el limitador). El último golpe es silencio.
- **Drop ▸ siguiente**: es una transición más (`dropScript`, tipo `drop`): la entrante arranca antes en silencio y
  se corrige hasta caer exactamente en el golpe del drop, a su propio tempo (el silencio tapa el cambio), en su
  primer drop (`firstDrop`) si después queda al menos un minuto, o en su primer golpe a nivel pleno (`loudSec`, salta una
  intro de hasta 8 s).
- **Drop aquí**: los mismos pasos sobre la pista que suena (`inTrackDropSteps`); en el drop el filtro se abre de
  golpe y el volumen vuelve. Mientras dura no se planifica la transición siguiente.
- Solo se ofrece reproduciendo, sin transición ni otro drop en marcha (`canDrop` en el estado). Saltar, pausar,
  parar o un fallo de la pista lo cancelan: se corta el ruido, se abre el filtro y vuelve el volumen.

Medido en Chromium con bucles de 125 BPM: barrido y ruido de 14,88 s (31 golpes), silencio total de un golpe
(0,48 s) y la pista entra en el golpe a −3 dBFS. Tests del motor: tensión de 8 compases desde el siguiente golpe,
entrante en su golpe fuerte y a su tempo, drop en la misma pista, acortado, límites y cancelación.

### Normalizar (−3 dB)

Con «Normalizar (−3 dB)» activado (por defecto; se recuerda en el navegador), toda la sesión suena a un volumen
parejo y ningún pico supera −3 dBFS. Tres etapas:

1. **Nivel de cada pista.** `integratedLoudness` (`packages/analysis/src/loudness.ts`) mide la sonoridad integrada
   según ITU-R BS.1770-4 (LUFS): ponderación K (diseñada para cualquier frecuencia de muestreo; se analiza a
   22 050 Hz), bloques de 400 ms con 75 % de solape, puertas absoluta (−70 LUFS) y relativa (−10 LU). Un archivo
   mono cuenta como si sonara por los dos altavoces. `AnalyzingBeatSource` la mide sobre la parte que suena (entre
   `cueInSec` y `cueOutSec`) al decodificar cada pista. El motor pone en el plato una ganancia de nivelado (`trim`,
   aparte de los fundidos) que lleva la pista a **−14 LUFS**, subiendo las flojas **6 dB como mucho**. Sin análisis,
   0 dB; si llega con la pista ya sonando, la ganancia cambia en 2 s.
2. **Compresor de pegamento** (`player/dynamics.ts`): detector RMS de 50 ms con los dos canales enlazados, rodilla
   suave de 6 dB, umbral −18 dBFS, relación 2:1, ataque 20 ms y relajación 250 ms. Con pistas a −14 LUFS quita
   1–3 dB a los pasajes fuertes; sin ganancia de compensación.
3. **Limitador** con anticipación de 5 ms: la ganancia que necesita cada muestra, el mínimo de esa necesidad en la
   ventana y la media de esos mínimos en la ventana otra vez; cuando una muestra sale de la línea de retardo, todos
   los mínimos de la media ya incluyen su necesidad, así que **ninguna muestra supera −3 dBFS** (techo de muestra,
   no de pico verdadero entre muestras). Relajación de 80 ms.

Compresor y limitador corren en un `AudioWorklet` (`master.worklet.ts`) por el que pasan los dos platos. Mientras
carga, o si no puede cargar, el audio sale sin procesar. Desactivado, el audio pasa intacto con el mismo retardo de
5 ms, para que el cambio no salte. Medido en Chromium con bucles de batería subidos 3,2 dB: pico máximo −3,00 dBFS
durante 130 s, transición incluida. Tests: sonoridad de referencia (seno de 997 Hz a −20 dBFS = −20 LUFS a 48, 44,1
y 22,05 kHz), puertas, techo nunca superado con ruido hasta 8× fondo de escala, compresión 2:1 y nivelado en el motor.

### Guardar y abrir sesiones

`sessionFile.ts` define el archivo de sesión: JSON con `format: "albumwall-dj-session"`, `version: 1`, `savedAt`, y lo
necesario para recuperar la misma sesión sin buscar de nuevo: el formulario, la especificación, las fuentes, las
candidatas con su BPM de origen (`rawPool`), el plan, las notas y las pistas quitadas. `parseSessionFile` comprueba el
formato y la versión y explica en castellano por qué no se puede abrir un archivo. `useSession().restore` lo convierte
en una sesión nueva (otro `id`, así el reproductor se detiene) aplicando las correcciones de BPM actuales y
recalculando la curva. Las URL de audio locales son relativas (`/api/local/stream?id=…`), así que una sesión guardada
sigue sonando aunque la aplicación arranque en otro puerto; las pistas que ya no existen las reemplaza el reproductor
cuando les toca, como cualquier pista que no se puede reproducir.

En la web son botones («Guardar sesión», «Abrir sesión…», también en la pantalla vacía). En la aplicación de
escritorio, **Archivo → Abrir sesión…** (Ctrl+O) y **Guardar sesión…** (Ctrl+S) envían a la página un evento
`albumwall:menu` con `executeJavaScript(…, true)` (como gesto del usuario, para que pueda abrir el selector de
archivos); «Elegir carpeta de música…» pasa a Ctrl+Mayús+O. Guardar abre «Guardar sesión» en la carpeta Música.
Los nombres de archivo van sin acentos: Chromium descarta un nombre con acentos y deja «download».

### Grabar el master

El botón «Grabar» graba lo que sale por los altavoces: un segundo procesador del mismo AudioWorklet
(`batidj-recorder`, en `master.worklet.ts`) se conecta a la salida del compresor y limitador solo mientras se graba.
Convierte cada bloque a 16 bits estéreo intercalado en el hilo de audio y manda bloques de medio segundo a la página
(`startRecording` en `webaudio.ts`), que los guarda tal cual; al parar, `wavBlob` (`player/recording.ts`) les pone la
cabecera WAV sin copiarlos. `useRecorder` lo ata al reproductor: no toma muestras en pausa, guarda al terminar o
detener la sesión, y para al llegar al límite de 4 GiB de un WAV. El archivo se entrega como descarga
(«AlbumWall-DJ <fecha> <hora> <estilos>.wav»); en la aplicación de escritorio, `will-download` abre «Guardar
grabación» en la carpeta Música. Medido en Chromium: 8 s grabados con 2 s de pausa en medio dieron un WAV de 8,07 s,
pico −3,00 dBFS y sin huecos.

### Cuadrar golpes (fase 5)

Con «Cuadrar golpes» activado (por defecto; se recuerda en el navegador), las mezclas de una frase y los cambios
de bajos van con los golpes cuadrados (las demás transiciones usan las rejillas solo para entrar en un golpe):

1. **Rejillas.** `AnalyzingBeatSource` (`player/analyzer.ts`) prepara la pista que suena y la siguiente: descarga el
   audio, lo decodifica con `decodeAudioData` a 22 050 Hz y analiza en un Web Worker los 40 s del principio
   (`cueInSec`) y los del final (antes de `cueOutSec`), donde ocurren las transiciones. `gridFrom` descarta
   resultados poco claros (fiabilidad < 0,2) o que contradicen el BPM del catálogo en más de un 4 % (tras
   mitad/doble). Si algo falla, esa transición es un fundido normal.
2. **Tempo.** `matchBeats` calcula la velocidad de la entrante para igualar el tempo de la saliente (con su
   velocidad actual), admitiendo mitad y doble tempo, hasta ±8 %. El plato usa `playbackRate` con
   `preservesPitch`, así que la tonalidad no cambia.
3. **Fase.** Arranca la entrante en el primer golpe tras su `cueInSec` que coincide con la fase de la saliente. Si
   las dos rejillas tienen patrón rítmico, `alignPatterns` decide si la entrante estaba medio golpe desplazada
   (bombo con bombo, charles con charles).
4. **Enganche.** Cada 100 ms se mide el desfase con las posiciones de los dos platos. Mientras la entrante aún
   está en silencio (sus 4 primeros compases) se corrige saltando, apuntando por delante lo que tardó el salto anterior
   en sonar; después, solo con pequeños empujones de velocidad (±1 %, con una banda muerta de 4 ms para no
   perseguir el temblor del reloj).
5. **Vuelta.** Al terminar la mezcla, la pista nueva vuelve poco a poco (0,25 % por segundo) a su tempo propio, que
   es el que ha planificado el planificador.

La barra muestra «golpes cuadrados» y el ajuste de tempo en curso. Medido en Chromium con bucles de batería de
tempo conocido (125 → 127 BPM): tras el primer segundo y medio, los golpes coinciden con un error máximo de 8 ms
(media 3 ms). Tests del motor con platos simulados que tardan en arrancar (0,23 s y 0,45 s), mitad/doble tempo, y
casos sin cuadrar (diferencia excesiva, sin rejilla o desactivado).

### Exportación

JSON (especificación + plan) y M3U extendido con la URL de audio de cada pista (Audius o el servidor local).

### Spotify (opcional, no implementado)

Si algún día se añade, su política impide solapar: `playbackTimeline` ya lo respeta. El diseño de los modos «Cola
Spotify» y Web Playback SDK de la fase 0 sigue en el historial de git.

## CLI (`apps/cli`)

- `batidj plan <opciones>`: `--catalog audius` (por defecto), `local` (con `--music-dir` o `BATIDJ_MUSIC_DIR`),
  `synthetic` o una combinación (`audius,local`). Muestra el progreso por stderr y una tabla con #, inicio, título –
  artista, BPM (fuente, confianza), BPM objetivo, Δ %, tramo, un resumen de fuentes y la atribución a Audius;
  `--json` incluye el enlace de cada pista.
- `batidj login`: PKCE con redirect loopback propia (`http://127.0.0.1:8888/callback`, se registra como segunda
  redirect URI en el dashboard); tokens en `~/.config/batidj/tokens.json` con permisos 0600.
- `batidj play`: envía el plan a un dispositivo Connect (modo «Cola Spotify»).
- `batidj bpm`: correcciones manuales (fase 4).
- `batidj analyze [archivos…]` (fase 5): calcula BPM y tonalidad del audio. Sin archivos, analiza las pistas de la
  carpeta de música que no tienen BPM o tonalidad en las etiquetas (`--all`: todas; `--force`: repite). Los
  resultados se guardan en `analysis.json` y el catálogo local los usa donde falten; la tabla señala las pistas cuya
  etiqueta no coincide («¿etiqueta errónea?», «otra octava»).
- La CLI usa `core` y `sources` en el mismo proceso; no necesita el servidor arrancado.

## Aplicación de escritorio (`apps/desktop`)

Una envoltura de Electron alrededor de lo que ya existe: no hay código de interfaz ni de servidor propio.

- **Proceso principal** (`src/main.ts`): arranca `buildServer` en `127.0.0.1` y abre una ventana que carga la web
  desde él. Usa el puerto 47821 si está libre (así el origen, y con él lo que la página guarda en el navegador, no
  cambia entre arranques) y, si no, cualquiera libre. El servidor conserva su defensa por `Host` de loopback.
- **Datos portátiles** (`src/paths.ts`): el `.exe` portátil de electron-builder define `PORTABLE_EXECUTABLE_DIR`.
  Con él, todo va a `AlbumWall-DJ-datos` junto al `.exe`: `settings.json` (carpeta de música), `overrides.json`, `cache/`
  (Audius, etiquetas, análisis) y `navegador/` (perfil de Chromium, vía `app.setPath('userData')`). Sin él, la
  carpeta de usuario de Electron.
- **Carpeta de música** (`src/settings.ts`): la guardada si sigue existiendo; en el primer arranque, la carpeta
  Música del sistema. «Archivo → Elegir carpeta de música…» la guarda, reinicia el servidor en el mismo puerto y
  recarga la ventana.
- **Ventana:** `contextIsolation`, `sandbox`, sin Node en la página; los enlaces externos (Audius) se abren en el
  navegador del sistema y no se puede navegar fuera de la aplicación. Una sola instancia a la vez.
- **Empaquetado:** esbuild junta el proceso principal y todas sus dependencias (Fastify, music-metadata,
  audio-decode y los paquetes del monorepo) en un único `dist/main.mjs` (ESM, unos 9 MB); los decodificadores de
  formatos que no están instalados se dejan fuera. electron-builder empaqueta ese archivo en `app.asar`, copia
  `apps/web/dist` a `resources/web` y genera para x64 el `.exe` portátil (NSIS, unos 100 MB) y un instalador NSIS
  de un clic por usuario (sin administrador; `%LOCALAPPDATA%\Programs\batidj`, accesos directos, desinstalador que
  conserva los datos de `%APPDATA%\AlbumWall-DJ`). El instalador solo se genera en Windows o con Wine, porque NSIS
  necesita ejecutar el instalador para crear el desinstalador.
- **Comprobado** en Linux con Electron real bajo Xvfb, tanto sin empaquetar como empaquetado (misma configuración,
  destino Linux): generar sesión, calcular BPM, reproducir con golpes cuadrados, cambiar de carpeta desde el menú,
  datos dentro de `AlbumWall-DJ-datos`. El `.exe` de Windows se compiló e inspeccionó (contenido de `app.asar` y
  `resources/`), pero no se pudo ejecutar en este entorno (no hay Windows ni Wine). El workflow `desktop.yml` lo
  comprueba en Windows real: arranca el portátil, instala en silencio el instalador, arranca la aplicación instalada
  y la desinstala.

## Calidad

- Vitest en la raíz con proyectos por paquete; `pnpm check` = ESLint + Prettier + `tsc --noEmit` + tests.
- `core`: tests unitarios exhaustivos + catálogo sintético con semilla (~500 pistas) para el planificador.
- `sources`: tests con respuestas reales de Audius grabadas en `packages/sources/test/fixtures` y un MP3 con
  etiquetas ID3 generado en el propio test (nunca red real en tests).
- Reproductor: tests del motor con platos y reloj simulados (fundidos, no solape con Spotify, saltos, pausa,
  errores, MP3 más cortos de lo anunciado, recortes).
- Servidor: tests con `inject` (rangos, rutas maliciosas, Host ajeno, web estática, análisis).
- `analysis`: tests con señales sintéticas (bombos a 95, 124, 128 y 140 BPM con primer golpe conocido, drum and
  bass, charles a contratiempo, acordes de La menor y Do mayor, silencio); `sources` decodifica un WAV generado en
  el test. Validación aparte con tres pistas reales de Audius (ver «Análisis del audio»).
- Comprobación manual con Chromium headless (Playwright): interfaz, errores, modo oscuro, móvil y reproducción real
  de archivos locales con fundidos. En el entorno cloud, Chromium no confía en la interceptación TLS del proxy, así
  que la reproducción de Audius en el navegador se verificó solo a nivel de cabeceras (CORS) con curl.

## Análisis del audio (fase 5)

`packages/analysis` es TypeScript puro, sin dependencias nativas ni AGPL (D20): el mismo código corre en la CLI, en
el servidor, en un Web Worker del navegador y en los tests.

1. **Señal.** Mezcla a mono y remuestreo a 22 050 Hz (ritmo) y 11 025 Hz (tonalidad). Por defecto se analizan los
   90 s centrales (intros y finales suelen ser pobres); el reproductor analiza ventanas concretas.
2. **Ataques.** STFT (ventana de Hann de 1024, salto de 256): flujo espectral de la magnitud logarítmica, total y en
   tres bandas (graves < 180 Hz, medios hasta 2 kHz, agudos), menos su media móvil de 1 s.
3. **Tempo.** Periodicidad del flujo en cada tempo de 70 a 180 BPM y en sus tres primeros múltiplos (Goertzel), con una
   preferencia logarítmica alrededor de 120 BPM (o del BPM del catálogo) para elegir la zona; dentro de ella, solo la
   periodicidad, con interpolación parabólica y ajuste al entero si está a menos de 0,03 BPM.
4. **Rejilla.** La fase del peine da un golpe (`beatSec`) cerca del centro de la ventana: la rejilla es exacta
   cerca de ahí y se degrada lejos, por eso el reproductor analiza cada extremo.
5. **Patrón rítmico.** Fuerza media de ataques por banda en cada semicorchea del golpe (3 × 16 valores). Con él,
   `alignPatterns` decide si una rejilla está medio golpe desplazada respecto a otra.
6. **Tonalidad.** Croma de 65 Hz a 2,1 kHz (ventana de 8192) correlado con los perfiles de Temperley para elegir la
   escala y con los de Krumhansl–Kessler para decidir entre la mayor y su relativa menor → Camelot, con una fiabilidad =
   margen sobre la segunda escala. Por debajo de 0,15 no se usa.
7. **Estructura** (`analyzeStructure`, solo en el reproductor y sobre la pista entera, 4–7 s en el Web Worker). La fase
   del golpe sale del bombo; el tiempo 1 del compás, de dónde cambia la armonía, dónde salta la energía y dónde no está el
   contratiempo. Sobre esos compases, `findPhrases` corta donde cambia el nivel de doce bandas y nombra cada frase, y
   `firstDrop` busca el primer bombo entero tras una subida o un break. Los compases corrigen las rejillas de los extremos
   que cayeron en el contratiempo (`alignToBars`).

**Con temas sintéticos** (7 estilos): en 35 temas, BPM a ±0,05 en 31 (antes 24) y el resto al doble, que corrige el
estilo; en 280, número Camelot correcto en todos (antes 266) y tonalidad exacta en 209 (antes 199). **Transiciones entre
6 temas reales** de Internet Archive (26 pares, todos con cambio de bajos): el cambio cae en el comienzo de una frase de la
entrante en 17 (antes ninguno) y de la saliente en 12 (antes ninguno), cediendo 6,5 s del final en promedio. Las frases
son las del propio análisis: mide dónde cae el cambio, no si están bien puestas.

**Validación con tres pistas reales de Audius:** tempo 130,01 / 130 / 128 (Audius dice 129,9 / 130 / 128,4);
tonalidad 2B y 7A correctas, la tercera falló (7B frente a 3A) con fiabilidad 0,06, es decir, marcada como dudosa.
Entre 1 y 3 s por pista en Node, decodificación incluida. **Medio golpe:** con ventanas de 30 s en seis puntos de cada
pista, el golpe detectado caía a veces en el contratiempo (bajos y charles también atacan cada medio golpe); tras
alinear patrones, las 18 ventanas coincidieron con la de referencia con un error máximo de 11 ms.

**Uso:** `withAnalysis` (en `core`) rellena solo lo que falta en las etiquetas: BPM (con corrección de octava por
estilo; confianza 0,5–0,8 según la fiabilidad, fuente `analysis`) y tonalidad. Las etiquetas y las correcciones
manuales mandan siempre.

## Decisiones

| #   | Decisión                                                                                                                 | Motivo                                                                                                            |
| --- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| D1  | TypeScript **6.0**, no 7                                                                                                 | `typescript-eslint` 8.70 exige TypeScript < 6.1                                                                   |
| D2  | Paquetes internos exportan `.ts` fuente; las apps se ejecutan con `tsx` (Node) y Vite (web); `moduleResolution: Bundler` | Sin pasos de build intermedios ni extensiones `.js` en imports                                                    |
| D3  | El planificador corre en el navegador y en la CLI, no en el servidor                                                     | Replanificación en < 1 s sin red; el servidor solo aporta datos                                                   |
| D4  | Los comandos del reproductor los lanza el navegador directamente contra `api.spotify.com`                                | Menos latencia; el access token ya está en el navegador por el SDK                                                |
| D5  | Estilo de una pista = estilos de las búsquedas que la encontraron + géneros de artista de GetSongBPM                     | `genres` de artista está obsoleto en Spotify                                                                      |
| D6  | ISRC opcional                                                                                                            | El OpenAPI no lo marca obsoleto, pero hay informes de que desaparece en modo desarrollo                           |
| D7  | Premium se detecta por `account_error` del SDK o por 403 del reproductor                                                 | `product` de `/me` está obsoleto                                                                                  |
| D8  | Metadatos de Spotify en caché con TTL de 24 h; BPM de terceros persistentes                                              | Política de caché de Spotify                                                                                      |
| D9  | Caché detrás de una interfaz `Cache`; elegir en la fase 2 entre `better-sqlite3` y `node:sqlite`                         | `better-sqlite3` necesita binarios nativos; `node:sqlite` aún es experimental en Node 22                          |
| D10 | Orquestador puro con reloj inyectado                                                                                     | Probar la invariante de no solape sin navegador                                                                   |
| D11 | Tonalidad normalizada a Camelot (conversión desde Open Key y desde `key_of`)                                             | GetSongBPM usa Open Key; Camelot es lo habitual en DJing                                                          |
| D12 | Audius y archivos locales como fuentes principales; Spotify opcional                                                     | Spotify exige Premium para el Client ID y para reproducir                                                         |
| D13 | Solapar o no depende de la fuente (`PROVIDER_POLICIES`)                                                                  | Con audio propio o de Audius se pueden hacer fundidos; con Spotify no                                             |
| D14 | Caché en ficheros JSON en la fase 2                                                                                      | Suficiente para la CLI y sin binarios nativos; SQLite si hace falta (D9)                                          |
| D15 | El planificador cuenta cada pista como duración − fundido                                                                | Las fronteras de tramo siguen siendo correctas cuando las pistas se solapan                                       |
| D16 | Motor de reproducción sin DOM, con platos y reloj inyectados; fundidos con Web Audio                                     | Tests deterministas; fundidos suaves aunque se ralenticen los temporizadores                                      |
| D17 | El servidor solo responde a Host de loopback y solo sirve audio dentro de la carpeta de música                           | Evitar DNS rebinding y lectura de ficheros arbitrarios                                                            |
| D18 | Las pistas que deben quedarse son anclas del planificador (fijadas, o todas menos una al cambiarla)                      | Un solo mecanismo para fijar, cambiar una pista y aplicar cambios en directo                                      |
| D19 | Correcciones de BPM en un fichero de configuración compartido por web y CLI                                              | Persisten entre sesiones y fuentes; la web puede deshacerlas                                                      |
| D20 | Análisis de audio propio en TypeScript (sin Essentia, que es AGPL, ni binarios nativos)                                  | Mismo código en Node, navegador y tests; licencia MIT del proyecto intacta                                        |
| D21 | Decodificar con `audio-decode` (MIT, WASM) en Node y con `decodeAudioData` en el navegador                               | Sin ffmpeg ni dependencias del sistema                                                                            |
| D22 | La CLI y el servidor guardan solo BPM y tonalidad; las rejillas las calcula el reproductor cerca de cada transición      | Una rejilla solo es exacta cerca de donde se midió                                                                |
| D23 | El medio golpe se resuelve comparando los patrones rítmicos de las dos pistas, no en cada pista por separado             | Solo con ataques no se distingue fiablemente golpe de contratiempo                                                |
| D24 | Cuadrar con `playbackRate` (tono conservado), saltos mientras la entrante suena baja y empujones de velocidad después    | Precisión de milisegundos sin reproducir desde audio decodificado (cientos de MB por pista)                       |
| D25 | Escritorio con Electron que ejecuta el servidor existente dentro de la aplicación                                        | Reutiliza web y servidor sin cambios; el reproductor necesita Chromium (Web Audio, `playbackRate`)                |
| D26 | Proceso principal empaquetado con esbuild en un solo archivo, sin `node_modules`                                         | electron-builder y pnpm no se llevan bien con los enlaces del monorepo; el `.asar` queda mínimo                   |
| D27 | Las transiciones usan puntos de mezcla medidos en el audio, no el final del archivo                                      | Un fundido sobre la cola en silencio de una pista no suena a transición                                           |
| D28 | Cuatro transiciones de DJ elegidas por pista (tempos, géneros, arranque fuerte), con el fundido por defecto              | Cada par de pistas pide una técnica distinta; ante la duda, el fundido funciona siempre                           |
| D29 | Normalizar con nivelado por pista (−14 LUFS) más compresor y limitador propios en un AudioWorklet (techo −3 dBFS)        | `DynamicsCompressorNode` añade compensación automática y no garantiza el techo                                    |
| D30 | Drop a mano con 8 compases de filtro y ruido sintetizado, un golpe de silencio y la entrante a su tempo                  | El silencio tapa el cambio de tempo y de tono; sin muestras de audio que distribuir                               |
| D31 | Catálogo de estilos de la tabla de referencia, con los nombres compuestos separados                                      | Cada nombre se busca y se etiqueta por separado (Audius, etiquetas locales); comparten BPM y vecinos              |
| D32 | Releases por `workflow_dispatch` que compila, prueba y publica en la misma ejecución                                     | Lo publicado pasó las mismas pruebas en Windows; la versión se sube antes en un PR revisado                       |
| D33 | Sin «final a final»: quedan cambio de bajos, mezcla de una frase, corte y fundido                                        | Decisión de producto; un final limpio con arranque fuerte se resuelve con corte (canciones) o fundido             |
| D34 | Grabar el master en vivo, en WAV de 16 bits, desde un AudioWorklet tras el limitador                                     | Sin pérdidas y legible en cualquier DAW; graba exactamente lo que suena, Drop y saltos incluidos                  |
| D35 | Sesiones guardadas como JSON con candidatas y plan, abiertas tal cual                                                    | Se recupera la misma mezcla sin depender de que la búsqueda devuelva lo mismo; lo que falte se reemplaza al sonar |
| D36 | Mezclar en frases, con frases, compases y primer drop medidos en el reproductor                                          | El cambio de bajos suena natural cuando empieza una frase; portado de FluidoDJ sin sus modelos de voces (pesados) |
| D37 | Escala con los perfiles de Temperley y modo con los de Krumhansl–Kessler                                                 | En las mediciones, cada uno acierta más en su parte; el número Camelot es lo que decide la mezcla                 |
| D38 | Internet Archive como fuente, solo BY, BY-SA, CC0 y dominio público                                                      | Son las licencias que permiten mezclar y vender la aplicación                                                     |
| D39 | «Solo mis playlists» reemplaza a las otras fuentes y usa el resto de la carpeta de suplente                              | La sesión no se corta si la playlist se acaba o no encaja                                                         |

## Riesgos y preguntas abiertas

- **Catálogo de Audius:** independiente; estilos latinos y comerciales tienen pocas pistas (reggaetón dio 58
  candidatas). Mitigación: archivos locales, relajaciones y, más adelante, otras fuentes.
- **Calidad del BPM y del género en Audius:** análisis automático y géneros elegidos por el artista; hay errores de
  octava y géneros laxos. Mitigación: corrección de octava, confianza y overrides manuales (fase 4).
- **Análisis del audio:** fiable en música con pulso claro (electrónica); en pistas sin percusión, con cambios de
  tempo o intros largas sin golpes puede fallar (se marca con fiabilidad baja y, en el reproductor, se renuncia a
  cuadrar). Cuadrar golpes descarga cada pista de Audius dos veces (análisis y reproducción), y el análisis en el
  servidor ocupa su hilo 1–3 s por pista (la reproducción aguanta con lo que el navegador ya tiene en búfer).
- **Parámetros de `/tempo/`** de GetSongBPM y **términos de Deezer**: sin verificar (ver `docs/api-notes.md`).
- **Calidad del filtro `genre:`** en la búsqueda de Spotify: se medirá en la fase 2; si es pobre, se añaden
  consultas de texto libre y la biblioteca del usuario.
- **Red del entorno cloud:** los hosts de Spotify, Deezer y GetSongBPM están bloqueados aquí; las pruebas con datos
  reales se harán en local o tras permitirlos.
- **Límite de 5 usuarios** en modo desarrollo: suficiente para uso personal; el README lo explicará.
