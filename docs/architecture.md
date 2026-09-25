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
9. **Replanificación:** `replanMix(spec, pool, plan, fromSec)` conserva las entradas que ya han empezado y planifica
   el resto; admite `excludeIds` (vetos). Mide unos 10–20 ms con 400 candidatos (objetivo: < 1 s). Las pistas
   fijadas (`pinned`) llegan en la fase 4.
10. **Pistas sin BPM:** se dejan fuera con un aviso `missing-bpm`, también en el modo «solo estilos». Admitirlas con
    penalización (como sugiere `PROMPT.md`) se decidirá en la fase 2, cuando existan en datos reales.

## Obtención de candidatos y BPM (`packages/sources`, fase 2)

- **Candidatos:** `GET /search` con `genre:"<estilo>"` y variantes de texto, paginando de 10 en 10 hasta
  `offset` 1000; GetSongBPM `/tempo/` cerca de los BPM objetivo (si funciona, ver notas); biblioteca del usuario
  (guardadas, top, playlists propias). Cada pista acumula los estilos de las búsquedas que la encontraron.
  Deduplicación por título normalizado + artista principal + duración ±3 s.
- **Construcción incremental:** se priorizan los BPM de los primeros tramos para empezar a sonar pronto; el resto se
  completa en segundo plano.
- **Cadena de BPM:** override manual → caché → GetSongBPM → Deezer. Emparejamiento: ISRC si existe (D6); si no,
  título y artista normalizados (sin `feat.`, sin «Remastered», sin «Radio Edit», conservando el nombre del
  remix) y duración ±5 s. Varias coincidencias bajan la confianza.
- **Errores de octava:** si las fuentes difieren en ×2 o ×½, se elige el valor dentro del rango típico del estilo
  (`STYLE_TEMPO_RANGES` en `core`) y se marca `octaveAdjusted`.
- **Red:** cola con concurrencia limitada por proveedor, backoff exponencial y respeto de `Retry-After`.

### Caché SQLite (borrador del esquema)

| Tabla           | Contenido                                                                 | Retención                                          |
| --------------- | ------------------------------------------------------------------------- | -------------------------------------------------- |
| `track_meta`    | ID de Spotify, título, artistas, duración, URL de portada                 | TTL 24 h (la política solo permite caché temporal) |
| `bpm`           | ID de Spotify → bpm, tonalidad, fuente, confianza, fecha, respuesta cruda | Persistente                                        |
| `bpm_override`  | Correcciones manuales del usuario                                         | Persistente                                        |
| `provider_miss` | Búsquedas sin resultado, para no repetirlas                               | TTL 7 días                                         |
| `search_page`   | Página de búsqueda → IDs                                                  | TTL 6 h                                            |

Una orden «Borrar caché» vacía todo menos los overrides (con opción de borrarlos también).

## Servidor (`apps/server`)

- `GET /health` (fase 0).
- Autenticación (fase 2): `GET /auth/login` (genera verificador PKCE y `state` en una cookie firmada y redirige a
  Spotify), `GET /callback` (canjea el código; guarda los tokens en el servidor asociados a una cookie de sesión
  httpOnly), `GET /api/auth/token` (access token de vida corta para el SDK, refrescado si hace falta),
  `POST /api/auth/logout`.
- Datos (fase 2): `POST /api/candidates` (estilos + ventanas de BPM → página de candidatos con BPM),
  `GET|PUT /api/bpm/:id` (override manual), `POST /api/cache/clear`.
- En desarrollo, Vite (`127.0.0.1:5173`) hace de proxy de `/auth`, `/callback` y `/api` hacia el servidor
  (`127.0.0.1:8787`), así que la redirect URI registrada es `http://127.0.0.1:5173/callback`.
- La API key de GetSongBPM solo existe en el servidor.

## Reproducción

### Modo «Control BatiDJ» (Web Playback SDK)

`PlaybackOrchestrator` es una máquina de estados **pura** en `core`, dirigida por eventos y con reloj y reproductor
inyectados (así se prueba con reloj simulado, criterio de aceptación 9):

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Starting: start(plan)
  Starting --> Playing: player_state_changed (pista i suena)
  Playing --> FadingOut: t ≥ cueOut(i) − fade
  FadingOut --> Switching: volumen = 0 → pause()
  Switching --> FadingIn: pausa confirmada → play(i+1, cueIn)
  FadingIn --> Playing: pista i+1 confirmada → subir volumen
  Playing --> Finished: no quedan pistas
  Playing --> Paused: pausa del usuario
  Paused --> Playing: reanudar
```

- **Invariante:** solo se ordena `play(i+1)` cuando el estado confirma la pausa de `i`. Hay un único reproductor
  del SDK por página. Los tests comprueban que los intervalos audibles nunca se solapan.
- **Comandos serializados** (la API no garantiza el orden): cola de comandos con uno en vuelo cada vez y
  confirmación por `player_state_changed` o, como respaldo, por consulta de estado con timeout.
- **Latencia:** se mide el tiempo entre orden y confirmación (media móvil) y se adelanta el fade-out esa cantidad.
- **Control externo:** si el estado muestra otra pista u otro dispositivo, el orquestador pasa a «desincronizado»,
  lo muestra en la UI y ofrece replanificar desde ahí.
- **Pestañas en segundo plano:** los temporizadores se ralentizan cuando la pestaña no está visible; una pestaña
  que reproduce audio suele estar exenta, pero el orquestador no depende solo de temporizadores: también reacciona
  a `player_state_changed`.

### Modo «Cola Spotify» (dispositivo Connect)

- `PUT /me/player/play` con la lista de `uris` del plan en el dispositivo elegido. Las transiciones son las del
  cliente de Spotify (su crossfade si el usuario lo tiene activado). Sin recortes.
- La cola de Spotify no se puede vaciar por API. Por eso se usa `play` con `uris` en vez de `POST /queue`, y al
  replanificar se vuelve a emitir `play` en el siguiente cambio de pista para no cortar la que suena.
  (Falta confirmar en la fase 3 el máximo de `uris` por llamada.)
- Modo recomendado en móvil (ver notas de la API).

### Exportación

`POST /me/playlists` + `POST /playlists/{id}/items` en lotes de 100; también exportación a JSON del `MixPlan`.

## CLI (`apps/cli`)

- `batidj plan <opciones>`: con `--catalog synthetic` (fase 1) o `--catalog spotify` (fase 2); tabla con #,
  inicio, título – artista, BPM (fuente, confianza), BPM objetivo, Δ %, tramo; `--json` para salida máquina.
- `batidj login`: PKCE con redirect loopback propia (`http://127.0.0.1:8888/callback`, se registra como segunda
  redirect URI en el dashboard); tokens en `~/.config/batidj/tokens.json` con permisos 0600.
- `batidj play`: envía el plan a un dispositivo Connect (modo «Cola Spotify»).
- La CLI usa `core` y `sources` en el mismo proceso; no necesita el servidor arrancado.

## Calidad

- Vitest en la raíz con proyectos por paquete; `pnpm check` = ESLint + Prettier + `tsc --noEmit` + tests.
- `core`: tests unitarios exhaustivos + catálogo sintético con semilla (~500 pistas) para el planificador.
- `sources`: tests con respuestas HTTP grabadas (nunca red real en tests).
- Orquestador: tests con reloj y reproductor simulados.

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

## Riesgos y preguntas abiertas

- **Cobertura de BPM** en estilos de nicho (p. ej. vallenato): GetSongBPM y Deezer pueden no tener datos. Mitigación:
  overrides manuales y, en la fase 5, análisis local.
- **Parámetros de `/tempo/`** de GetSongBPM y **términos de Deezer**: sin verificar (ver `docs/api-notes.md`).
- **Calidad del filtro `genre:`** en la búsqueda de Spotify: se medirá en la fase 2; si es pobre, se añaden
  consultas de texto libre y la biblioteca del usuario.
- **Red del entorno cloud:** los hosts de Spotify, Deezer y GetSongBPM están bloqueados aquí; las pruebas con datos
  reales se harán en local o tras permitirlos.
- **Límite de 5 usuarios** en modo desarrollo: suficiente para uso personal; el README lo explicará.
