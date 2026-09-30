# Arquitectura de BatiDJ

Documento de diseño de la fase 0. Complementa a `PROMPT.md` (qué se construye) y a `docs/api-notes.md` (qué
permiten hoy las APIs). Las decisiones numeradas (D1, D2…) están al final.

## Visión general

BatiDJ convierte una especificación de sesión (estilos, rango de BPM y/o segmentos) en un **plan** (lista ordenada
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
  O -->|Modo Control BatiDJ| SDK[Web Playback SDK]
  O -->|Modo Cola Spotify| CON[Dispositivo Spotify Connect]
  M --> X[Exportar playlist / JSON]
  U[Acciones del usuario: fijar, vetar, saltar, editar tramo] --> R[replan]
  R --> PL
```

## Módulos

Monorepo pnpm. Los paquetes internos exportan código TypeScript fuente (sin paso de build, D2).

| Paquete            | Responsabilidad                                                                                                                                                                                                               | E/S                              | Fase               |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ------------------ |
| `packages/core`    | Tipos de dominio, parser y validación de la especificación, curva objetivo, BPM efectivo (mitad/doble), Camelot, planificador, relajaciones, replanificación, catálogo sintético, lógica pura del orquestador de reproducción | **Ninguna** (puro, determinista) | 0–1, 3–4           |
| `packages/sources` | Cliente tipado de la Web API de Spotify, proveedores de BPM (GetSongBPM, Deezer), emparejamiento de pistas, obtención de candidatos, interfaz `Cache` e implementación SQLite, rate limiting                                  | Red y disco                      | 2                  |
| `apps/server`      | Fastify: OAuth PKCE (el refresh token nunca sale del servidor), entrega de access tokens al SDK, API de candidatos y BPM, overrides manuales, borrado de caché; en producción sirve la web compilada                          | HTTP                             | 0 (esqueleto), 2–4 |
| `apps/web`         | Vite + React: formulario y editor de segmentos, gráfica, lista del plan, reproductor (SDK), avisos. Ejecuta el planificador en el navegador para replanificar en < 1 s                                                        | Navegador                        | 0 (esqueleto), 3–4 |
| `apps/cli`         | `batidj plan` (tabla o `--json`), `batidj play` (dispositivo Connect), `batidj login`                                                                                                                                         | Terminal                         | 0 (esqueleto), 1–3 |

Regla de dependencias: `core` no depende de nada del repo; `sources` depende de `core`; las apps dependen de
`core` y `sources`. Ninguna app importa de otra.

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
- **Archivos locales** (`LocalLibraryProvider`): recorre la carpeta, lee etiquetas y usa las carpetas como estilos;
  confianza 0,85 (etiquetas), 0,6 si se corrigió la octava. Devuelve toda la biblioteca: el planificador filtra.
- **Sintético**: el catálogo de la fase 1, para pruebas sin red.
- **Spotify** (futuro, opcional): exige Premium; se mantiene el diseño de la fase 0 para cuando haga falta.
- **Red:** `HttpClient` secuencial con separación mínima entre peticiones (150 ms), reintentos en 429 y 5xx
  (respetando `Retry-After`) y en errores de red, con backoff exponencial.

### Política por fuente (`PROVIDER_POLICIES` en `core`)

| Fuente           | ¿Puede solapar (fundidos)? | Motivo                                         |
| ---------------- | -------------------------- | ---------------------------------------------- |
| Audius           | Sí                         | El MP3 pasa por BatiDJ; la licencia lo permite |
| Archivos locales | Sí                         | Audio del propio usuario                       |
| Sintético        | Sí                         | Pruebas                                        |
| Spotify          | **No**                     | La Developer Policy prohíbe solapar y mezclar  |

El reproductor de la fase 3 hará **fundidos reales** entre pistas de Audius o locales (Web Audio) y transiciones
secuenciales solo con Spotify.

### Caché

Fichero JSON por fuente en `$XDG_CACHE_HOME/batidj` (o `~/.cache/batidj`), detrás de la interfaz `Cache`:
`audius.json` (páginas de búsqueda, 6 h) y `local-tags.json` (etiquetas por ruta + tamaño + fecha de
modificación). `--no-cache` la desactiva. Se sustituirá por SQLite si crece (D9).

## Servidor (`apps/server`, fase 3)

Fastify en `127.0.0.1:8787`. En desarrollo, Vite (`127.0.0.1:5173`) le reenvía `/api`; con `pnpm start` sirve
también la web compilada (`apps/web/dist`).

| Ruta                         | Qué hace                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------- |
| `GET /health`                | Comprobación de vida                                                                              |
| `GET /api/config`            | Catálogos disponibles (`local` solo si hay `BATIDJ_MUSIC_DIR`)                                    |
| `POST /api/candidates`       | `{ catalogs, request }` → `{ tracks, notes }`; cuerpo validado con zod; 502 si Audius no responde |
| `GET /api/local/stream?id=…` | Audio de un archivo local con soporte de rangos (`206`, `416`)                                    |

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

- Cada 100 ms mira la posición del plato activo. Cuando quedan `fadeOutSec` segundos (o el MP3 real termina antes
  de lo que decía el catálogo), arranca la siguiente pista en el otro plato desde su `cueInSec` y lanza un fundido
  de igual potencia (`crossfadeGains`): coseno para la que sale y seno para la que entra.
- Sin fundido permitido: para la pista y solo después arranca la siguiente.
- Todo se guía por posiciones de plato, así que saltar, pausar o un arranque lento no descuadran las transiciones
  siguientes. Saltar hace un fundido corto (2 s).
- Pistas sin audio (catálogo sintético) se saltan; si una falla al cargar o reproducir, se avisa y se pasa a la
  siguiente.

### Plato real (`webaudio.ts`)

Un `<audio crossOrigin="anonymous">` conectado a un `GainNode` de Web Audio; los fundidos son curvas programadas
con `setValueCurveAtTime` en el reloj de audio, así que suenan suaves aunque el navegador ralentice los
temporizadores. El `AudioContext` se crea en el primer «Reproducir» (gesto del usuario, como exigen los
navegadores). Audius sirve los MP3 con `Access-Control-Allow-Origin: *` (comprobado), requisito para pasarlos por
Web Audio; los archivos locales llegan del mismo origen.

### Interfaz (`apps/web`)

Formulario (estilos, rango de BPM, duración o tramos, fuentes, ajustes avanzados), editor de tramos sincronizado
en los dos sentidos con el texto de `--plan` (con botón para aplicar la sugerencia de un error), gráfica SVG de BPM
objetivo frente a BPM de las pistas (con cruceta, tooltip, teclado y clic para reproducir desde una pista), tabla
del plan, barra de reproducción fija, avisos y fuentes. Colores de la paleta de referencia de visualización,
validados en claro y en oscuro; sin desbordamiento horizontal a 390 px.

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
- La CLI usa `core` y `sources` en el mismo proceso; no necesita el servidor arrancado.

## Calidad

- Vitest en la raíz con proyectos por paquete; `pnpm check` = ESLint + Prettier + `tsc --noEmit` + tests.
- `core`: tests unitarios exhaustivos + catálogo sintético con semilla (~500 pistas) para el planificador.
- `sources`: tests con respuestas reales de Audius grabadas en `packages/sources/test/fixtures` y un MP3 con
  etiquetas ID3 generado en el propio test (nunca red real en tests).
- Reproductor: tests del motor con platos y reloj simulados (fundidos, no solape con Spotify, saltos, pausa,
  errores, MP3 más cortos de lo anunciado, recortes).
- Servidor: tests con `inject` (rangos, rutas maliciosas, Host ajeno, web estática).
- Comprobación manual con Chromium headless (Playwright): interfaz, errores, modo oscuro, móvil y reproducción real
  de archivos locales con fundidos. En el entorno cloud, Chromium no confía en la interceptación TLS del proxy, así
  que la reproducción de Audius en el navegador se verificó solo a nivel de cabeceras (CORS) con curl.

## Decisiones

| #   | Decisión                                                                                                                 | Motivo                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| D1  | TypeScript **6.0**, no 7                                                                                                 | `typescript-eslint` 8.70 exige TypeScript < 6.1                                          |
| D2  | Paquetes internos exportan `.ts` fuente; las apps se ejecutan con `tsx` (Node) y Vite (web); `moduleResolution: Bundler` | Sin pasos de build intermedios ni extensiones `.js` en imports                           |
| D3  | El planificador corre en el navegador y en la CLI, no en el servidor                                                     | Replanificación en < 1 s sin red; el servidor solo aporta datos                          |
| D4  | Los comandos del reproductor los lanza el navegador directamente contra `api.spotify.com`                                | Menos latencia; el access token ya está en el navegador por el SDK                       |
| D5  | Estilo de una pista = estilos de las búsquedas que la encontraron + géneros de artista de GetSongBPM                     | `genres` de artista está obsoleto en Spotify                                             |
| D6  | ISRC opcional                                                                                                            | El OpenAPI no lo marca obsoleto, pero hay informes de que desaparece en modo desarrollo  |
| D7  | Premium se detecta por `account_error` del SDK o por 403 del reproductor                                                 | `product` de `/me` está obsoleto                                                         |
| D8  | Metadatos de Spotify en caché con TTL de 24 h; BPM de terceros persistentes                                              | Política de caché de Spotify                                                             |
| D9  | Caché detrás de una interfaz `Cache`; elegir en la fase 2 entre `better-sqlite3` y `node:sqlite`                         | `better-sqlite3` necesita binarios nativos; `node:sqlite` aún es experimental en Node 22 |
| D10 | Orquestador puro con reloj inyectado                                                                                     | Probar la invariante de no solape sin navegador                                          |
| D11 | Tonalidad normalizada a Camelot (conversión desde Open Key y desde `key_of`)                                             | GetSongBPM usa Open Key; Camelot es lo habitual en DJing                                 |
| D12 | Audius y archivos locales como fuentes principales; Spotify opcional                                                     | Spotify exige Premium para el Client ID y para reproducir                                |
| D13 | Solapar o no depende de la fuente (`PROVIDER_POLICIES`)                                                                  | Con audio propio o de Audius se pueden hacer fundidos; con Spotify no                    |
| D14 | Caché en ficheros JSON en la fase 2                                                                                      | Suficiente para la CLI y sin binarios nativos; SQLite si hace falta (D9)                 |
| D15 | El planificador cuenta cada pista como duración − fundido                                                                | Las fronteras de tramo siguen siendo correctas cuando las pistas se solapan              |
| D16 | Motor de reproducción sin DOM, con platos y reloj inyectados; fundidos con Web Audio                                     | Tests deterministas; fundidos suaves aunque se ralenticen los temporizadores             |
| D17 | El servidor solo responde a Host de loopback y solo sirve audio dentro de la carpeta de música                           | Evitar DNS rebinding y lectura de ficheros arbitrarios                                   |
| D18 | Las pistas que deben quedarse son anclas del planificador (fijadas, o todas menos una al cambiarla)                      | Un solo mecanismo para fijar, cambiar una pista y aplicar cambios en directo             |
| D19 | Correcciones de BPM en un fichero de configuración compartido por web y CLI                                              | Persisten entre sesiones y fuentes; la web puede deshacerlas                             |

## Riesgos y preguntas abiertas

- **Catálogo de Audius:** independiente; estilos latinos y comerciales tienen pocas pistas (reggaetón dio 58
  candidatas). Mitigación: archivos locales, relajaciones y, más adelante, otras fuentes.
- **Calidad del BPM y del género en Audius:** análisis automático y géneros elegidos por el artista; hay errores de
  octava y géneros laxos. Mitigación: corrección de octava, confianza y overrides manuales (fase 4).
- **Parámetros de `/tempo/`** de GetSongBPM y **términos de Deezer**: sin verificar (ver `docs/api-notes.md`).
- **Calidad del filtro `genre:`** en la búsqueda de Spotify: se medirá en la fase 2; si es pobre, se añaden
  consultas de texto libre y la biblioteca del usuario.
- **Red del entorno cloud:** los hosts de Spotify, Deezer y GetSongBPM están bloqueados aquí; las pruebas con datos
  reales se harán en local o tras permitirlos.
- **Límite de 5 usuarios** en modo desarrollo: suficiente para uso personal; el README lo explicará.
