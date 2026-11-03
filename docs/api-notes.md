# Notas de API

Fase 0 verificada el 2026-09-24; Audius y archivos locales añadidos en la fase 2 (2026-09-27); análisis del audio
en la fase 5 (2026-09-30). Este documento
recoge qué ofrecen hoy las APIs que usa AlbumWall-DJ y qué implica cada punto para el diseño. Cuando algo contradice
`PROMPT.md`, se indica y manda lo que dice aquí.

> **Cambio de rumbo (fase 2).** Spotify exige una cuenta **Premium** tanto para crear la app (Client ID) como para
> controlar la reproducción. Las fuentes principales pasan a ser **Audius** (gratis) y **archivos locales**;
> Spotify queda como fuente opcional para quien tenga Premium. Las secciones de Spotify se conservan como referencia.

## Audius (verificado con peticiones reales desde este entorno)

- API REST pública en `https://api.audius.co/v1`. **Leer no necesita clave**; con una clave gratuita
  (`api.audius.co/plans`) suben los límites. AlbumWall-DJ envía `app_name=batidj` y un `User-Agent` propio (un cliente
  sin él recibió 403).
- `GET /tracks/search`: `query`, `genre` (lista cerrada de géneros de Audius), `mood`, `key`, **`bpm_min`,
  `bpm_max`**, `sort_method` (`relevant`, `popular`, `recent`), `limit` (admite 100 o más), `offset`. Con
  `genre=Techno&bpm_min=125&bpm_max=132` devolvió 50 pistas, todas en ese rango.
- Cada pista trae **`bpm`** y **`musical_key`** (análisis propio con Essentia y libKeyFinder; `is_custom_bpm` indica
  que lo fijó el artista), `genre`, `mood`, `duration` (s), `artwork`, `permalink`, `user.name`, `is_streamable`,
  `is_stream_gated` y `stream_conditions`.
- Tonalidad en palabras: «G flat minor», «E minor»… → `parseAnyKey` la pasa a Camelot.
- A veces el BPM viene a la mitad (64,9 en un techno) → `correctOctave` lo dobla si el estilo lo pide y baja la
  confianza. También se busca en la ventana de BPM a la mitad para no perder esas pistas.
- Muchos resultados son **sesiones de DJ de una hora**: se descartan fuera de 90–720 s.
- `GET /tracks/{id}/stream` redirige (302) al **MP3 completo**; admite peticiones por rangos (206). Con
  `no_redirect=true` devuelve la URL en JSON.
- **Licencia:** la Audius Open Music License (2 de julio de 2025) concede a los reproductores («Music Players») el
  derecho a «reproduce, publicly perform, distribute, … stream, and otherwise use in whole or part» las pistas. La
  atribución es obligatoria en usos comerciales; AlbumWall-DJ atribuye siempre (artista y enlace a la pista).
  **Pendiente:** leer los API Terms (`audius.co/legal/api-terms` devolvía error 500).
- Los artistas pueden desactivar el acceso por API a sus pistas: esas no aparecen o no son reproducibles.
- **Catálogo:** artistas independientes, fuerte en electrónica y hip hop; no tiene los catálogos de las grandes
  discográficas. Estilos sin género propio en Audius (reggaetón, nu disco, minimal…) se buscan como género padre +
  texto (`Latin` + «reggaeton», `Techno` + «hypnotic», `House` + «tribal»). Cumbia villera, argentina y colombiana
  tienen muy pocas pistas etiquetadas así (2–9 en octubre de 2026): se busca cumbia en general (`Latin` + «cumbia»);
  en archivos locales sí se distinguen por etiqueta o carpeta.

## Archivos locales

- Etiquetas leídas con `music-metadata` (MIT): `bpm` (ID3 `TBPM`), `key` (`TKEY`; se aceptan Camelot, Open Key y
  nombres), `genre`, título, artista y duración. Formatos: MP3, FLAC, M4A/AAC, OGG/Opus, WAV y AIFF.
- BPM y tonalidad se toman de los campos crudos de cualquier formato de etiqueta (`native`), así MP3 y WAV con
  etiqueta ID3 (fragmento `id3 ` o `ID3 `) se leen igual: `TBPM` conserva los decimales (`music-metadata` los trunca
  en `common.bpm`: 123,97 → 123) y se aceptan campos propios `TXXX:BPM`, `TXXX:INITIALKEY` y `TXXX:KEY` (o sus
  equivalentes Vorbis/iTunes). La caché de etiquetas usa claves `tags2:` para releer lo leído con la versión
  anterior.
- Sin título ni artista en las etiquetas se usa el nombre del archivo («Artista - Título»). Las **carpetas cuentan
  como estilos**, porque muchos DJ organizan su música por género.
- Las pistas sin BPM en las etiquetas se listan pero el planificador las deja fuera (aviso) hasta que se les pone
  uno a mano o se calcula del audio (`batidj analyze` o «Calcular» en la web; ver abajo).
- Al ser audio propio, no hay restricciones de plataforma sobre fundidos ni cambios de tempo.

## Análisis del audio (fase 5)

- **Qué se analiza:** el audio completo de los archivos locales (CLI y servidor) y, para cuadrar golpes, los MP3 de
  Audius y los archivos locales en el navegador. No se usan previews de Deezer (la opción que planteaba el prompt):
  Deezer está bloqueado en este entorno y el audio completo es mejor.
- **Decodificación en Node:** `audio-decode` 3.12 (MIT; decodificadores en WASM para MP3, FLAC, Ogg/Opus, WAV, AIFF,
  M4A/AAC…). Unos 6,6 MB de dependencias, sin binarios nativos. Una pista de 6 min ocupa ~130 MB decodificada, por
  poco tiempo: se analiza de una en una.
- **Decodificación en el navegador:** `OfflineAudioContext(1, 1, 22050).decodeAudioData`, que además remuestrea.
  Para las pistas de Audius hace falta CORS: el MP3 llega con `Access-Control-Allow-Origin: *` (el mismo requisito
  que ya tenía el paso por Web Audio).
- **Cambio de tempo:** `HTMLMediaElement.playbackRate` con `preservesPitch = true` (Chrome, Firefox y Safari).
- **Licencias:** el análisis es código propio; no se usa Essentia (AGPL).

## Cómo se verificó

El entorno donde se hizo la fase 0 tiene la red restringida: `developer.spotify.com`, `api.spotify.com`,
`accounts.spotify.com`, `sdk.scdn.co`, `api.deezer.com`, `getsongbpm.com` y `api.getsong.co` están bloqueados.
Por eso las fuentes son:

| Fuente                                                                                                                                                                                                                  | Qué aporta                                               | Fiabilidad                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------- |
| OpenAPI oficial de Spotify, vía el espejo [sonallux/spotify-web-api](https://github.com/sonallux/spotify-web-api) (`fixed-spotify-open-api.yml`, versión 2026.5.31, regenerado automáticamente desde el schema oficial) | Endpoints, parámetros, límites, scopes, campos obsoletos | Alta                             |
| `@types/spotify-web-playback-sdk` 0.1.19 (npm)                                                                                                                                                                          | Métodos y eventos del Web Playback SDK                   | Alta                             |
| Blog de Spotify sobre OAuth (feb. y oct. de 2025), TechCrunch (nov. 2024, feb. 2026), issue [rspotify#550](https://github.com/ramsayleung/rspotify/issues/550)                                                          | Calendario de cambios, modo desarrollo                   | Media-alta                       |
| Texto de la Developer Policy citado en resultados de búsqueda                                                                                                                                                           | Cláusulas de mezcla, caché, uso comercial                | Media (no leída directamente)    |
| Cliente Perl [WebService::GetSongBPM](https://github.com/ology/WebService-GetSongBPM) y resultados de búsqueda                                                                                                          | Endpoints y formato de GetSongBPM                        | Media                            |
| Conocimiento previo de la API de Deezer                                                                                                                                                                                 | Endpoints de Deezer                                      | Baja: **pendiente de verificar** |

**Pendiente para la fase 2** (con red y credenciales reales): grabar respuestas reales de cada endpoint como
fixtures y revisar los puntos marcados como _sin verificar_.

## Spotify Web API

### Acceso y modo desarrollo

- Desde febrero de 2026 (apps nuevas; las existentes migraron el 9 de marzo): el propietario de la app necesita
  **Premium** (si caduca, la app deja de funcionar); **1 Client ID por desarrollador y 5 usuarios por app**.
- El modo extendido exige ser una organización con 250 000 usuarios activos mensuales: **AlbumWall-DJ está pensado para
  modo desarrollo** (uso personal, hasta 5 personas).

### Autenticación

- **Authorization Code con PKCE.** El Implicit Grant se eliminó el 27 de noviembre de 2025.
- **Redirect URIs:** HTTPS, o HTTP solo en loopback explícito (`http://127.0.0.1:<puerto>` o `http://[::1]:<puerto>`).
  `localhost` **no** se acepta. → La web se sirve en `http://127.0.0.1:5173` y la redirect URI es
  `http://127.0.0.1:5173/callback`.
- Endpoints de OAuth: `https://accounts.spotify.com/authorize` y `https://accounts.spotify.com/api/token`.
- Scopes que necesitará AlbumWall-DJ:

| Scope                                                    | Para qué                                      |
| -------------------------------------------------------- | --------------------------------------------- |
| `streaming`, `user-read-email`, `user-read-private`      | Requisito del Web Playback SDK                |
| `user-read-playback-state`, `user-modify-playback-state` | Dispositivos, play, cola, volumen, transferir |
| `user-library-read`                                      | Canciones guardadas como candidatas           |
| `user-top-read`                                          | Top tracks como candidatas                    |
| `playlist-read-private`, `playlist-read-collaborative`   | Playlists propias como candidatas             |
| `playlist-modify-private`, `playlist-modify-public`      | Exportar el plan como playlist                |

### Endpoints que usará AlbumWall-DJ (todos presentes y no obsoletos en el OpenAPI)

| Endpoint                                         | Uso                                               | Límites y notas                                                                                                                                                                             |
| ------------------------------------------------ | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /search?type=track`                         | Candidatos por estilo                             | `limit` 1–**10** (por defecto 5), `offset` 0–1000. Filtros en `q`: `album`, `artist`, `track`, `year`, `upc`, `tag:hipster`, `tag:new`, `isrc`, **`genre`** (válido para artistas y tracks) |
| `GET /tracks/{id}`                               | Metadatos de una pista                            | El endpoint de lote `GET /tracks?ids=` está obsoleto: una petición por pista                                                                                                                |
| `GET /me/tracks`                                 | Canciones guardadas                               | `limit` ≤ 50                                                                                                                                                                                |
| `GET /me/top/tracks`                             | Top tracks                                        | `limit` ≤ 50, `time_range`                                                                                                                                                                  |
| `GET /me/playlists`                              | Playlists del usuario                             | `limit` ≤ 50 (incluye seguidas, pero solo se pueden leer las propias)                                                                                                                       |
| `GET /playlists/{id}/items`                      | Pistas de una playlist                            | Solo playlists **propias o colaborativas** (si no, 403). `limit` ≤ 50. El campo es `item` (`track` está obsoleto)                                                                           |
| `POST /me/playlists`                             | Crear playlist al exportar                        | `name` obligatorio; `public`, `collaborative`, `description`                                                                                                                                |
| `POST /playlists/{id}/items`                     | Añadir pistas al exportar                         | Máximo **100 URIs** por petición                                                                                                                                                            |
| `GET /me/player/devices`, `GET /me/player`       | Dispositivos y estado                             |                                                                                                                                                                                             |
| `PUT /me/player`                                 | Transferir la reproducción al dispositivo del SDK | Un solo `device_id`                                                                                                                                                                         |
| `PUT /me/player/play`                            | Reproducir                                        | Premium. Cuerpo: `uris`, `offset` (solo con `context_uri`), `position_ms`. Admite `device_id` en la query                                                                                   |
| `POST /me/player/queue`                          | Modo «Cola Spotify»                               | Premium. Una URI por llamada                                                                                                                                                                |
| `PUT /me/player/volume`, `pause`, `seek`, `next` | Control                                           | Premium                                                                                                                                                                                     |

**Advertencia literal de la API en todos los endpoints del reproductor:** _«The order of execution is not
guaranteed when you use this API with other Player API endpoints»_. → Los comandos al reproductor se
**serializan** (uno cada vez, esperando confirmación por estado o evento) y nunca se lanzan en paralelo.

### Endpoints obsoletos (no usar)

`audio-features`, `audio-analysis`, `recommendations` (y `available-genre-seeds`), `artists/{id}/related-artists`,
`artists/{id}/top-tracks`, lotes (`GET /tracks`, `/artists`, `/albums`, `/shows`, `/episodes`…), `GET /users/{id}`,
`/users/{id}/playlists` (leer y crear), `browse/*` (categorías, destacadas, novedades), `GET /markets`,
`/playlists/{id}/tracks` (sustituido por `/items`), y las variantes por tipo de guardar/seguir
(`PUT/DELETE /me/tracks`, `/me/following`…), sustituidas por `PUT/DELETE /me/library` y `GET /me/library/contains`.

### Campos obsoletos que afectan al diseño

| Objeto          | Campos obsoletos                                                   | Consecuencia para AlbumWall-DJ                                                                                                                                    |
| --------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Track           | `popularity`, `preview_url`, `available_markets`, `linked_from`    | Sin popularidad para desempatar; sin previews de Spotify                                                                                                          |
| Artist          | **`genres`**, `popularity`, `followers`                            | **No hay estilo por artista en Spotify.** El estilo de una pista se deduce de la búsqueda que la encontró (`genre:"…"`) y de los géneros de artista de GetSongBPM |
| Usuario (`/me`) | **`product`**, `email`, `country`, `explicit_content`, `followers` | No se puede comprobar Premium con `/me`: se detecta por el evento `account_error` del SDK o por un 403 en los endpoints del reproductor                           |

**Discrepancia sin resolver: `external_ids` (ISRC).** El OpenAPI de mayo de 2026 **no** lo marca como obsoleto,
pero rspotify#550 y otros resúmenes del cambio de febrero de 2026 dicen que se eliminó en modo desarrollo.
Decisión: tratar `external_ids.isrc` como **opcional**. Si llega, se usa para emparejar con Deezer (confianza alta);
si no, se empareja por título + artista + duración (ver `docs/architecture.md`).

### Límites de uso

Ventana deslizante de 30 s; al superarla, **429** con cabecera `Retry-After` (segundos). Respetarla siempre y
limitar la concurrencia.

## Web Playback SDK

- Script `https://sdk.scdn.co/spotify-player.js`; callback global `window.onSpotifyWebPlaybackSDKReady`.
- Requiere **Premium completo** (no valen los planes solo móvil como Lite o Mini) y un navegador con EME.
- Métodos: `connect`, `disconnect`, `getCurrentState`, `getVolume`/`setVolume` (0–1), `pause`, `resume`,
  `togglePlay`, `seek`, `previousTrack`, `nextTrack`, `activateElement`, `setName`.
- Eventos: `ready`/`not_ready` (con `device_id`), `player_state_changed`, `autoplay_failed`,
  `initialization_error`, `authentication_error`, `account_error` (usuario sin Premium), `playback_error`.
- El SDK solo crea un dispositivo; la reproducción se lanza con la Web API (`PUT /me/player/play?device_id=…`).
- **Móvil:** funciona en la mayoría de casos, pero con limitaciones de autoplay (hace falta que el usuario toque la
  página: `activateElement`) y de reproducción en segundo plano. → En móvil se recomienda el modo «Cola Spotify»
  (controlar la app de Spotify del teléfono vía Connect).
- El SDK necesita el access token en el navegador (`getOAuthToken`). → El servidor entrega access tokens de vida
  corta al navegador y el refresh token **nunca** sale del servidor.

## Developer Policy y Terms (cláusulas que condicionan el diseño)

- **Sin mezcla:** _«Do not permit any device or system to segue, mix, re-mix, or overlap any Spotify Content with
  any other audio content (including other Spotify Content)»_. → Nunca dos pistas sonando a la vez; transiciones
  secuenciales; sin cambios de tempo ni de pitch.
- **Atribución:** el contenido mostrado (metadatos, portadas) debe atribuirse a Spotify y enlazar al contenido en
  Spotify; nada suena sin mostrar su portada y metadatos.
- **Caché:** no se puede cachear contenido de Spotify salvo **caché temporal de metadatos y portadas** para
  rendimiento. → Metadatos de Spotify con TTL corto (24 h); los datos de BPM de terceros sí se guardan de forma
  persistente, indexados por ID de Spotify.
- **Uso comercial:** las apps con streaming no pueden monetizarse (ni venta, ni pagos dentro de la app, ni
  publicidad). → Uso personal; el README debe advertir que no sirve para ambientar locales.
- **IA:** no usar contenido de Spotify para entrenar modelos.

## GetSongBPM (_sin verificar desde este entorno_)

- Gratis con API key (registro en `getsongbpm.com/api`). Condición: **enlace visible a GetSongBPM.com** en la app
  (si falta, suspenden la cuenta). Límite: **3000 peticiones/hora**.
- URL base: `https://api.getsong.co` según fuentes recientes; el cliente Perl usa la antigua
  `https://api.getsongbpm.com`. → Configurable con `GETSONGBPM_BASE_URL`.
- Endpoints:
  - `GET /search/?api_key=…&type=both&lookup=song:<título> artist:<artista>` (también `type=song|artist`).
  - `GET /song/?api_key=…&id=…` y `GET /artist/?api_key=…&id=…`.
  - `GET /tempo/?api_key=…&bpm=…`: canciones por BPM. **Parámetros sin confirmar**; si no funciona como se espera,
    el descubrimiento de candidatos se apoya solo en Spotify.
- Campos de respuesta conocidos: `tempo` (**string**), `time_sig`, `key_of` (p. ej. `Em`), `open_key`
  (p. ej. `2m`, notación Open Key, **no** Camelot), `danceability`, `acousticness`, `artist { name, genres, … }`,
  `album { title, year }`.
- Conversión Open Key → Camelot: `camelot = ((n + 6) mod 12) + 1`, con `m`→`A` (menor) y `d`→`B` (mayor).
  Ejemplos: `1m` (La menor) → `8A`; `2m` (Mi menor) → `9A`; `1d` (Do mayor) → `8B`.

## Deezer (_sin verificar desde este entorno_)

- API pública sin autenticación para búsqueda y lectura de pistas.
- `GET https://api.deezer.com/search?q=artist:"…" track:"…"`. La búsqueda avanzada admite también `dur_min`,
  `dur_max`, `bpm_min` y `bpm_max` (útil para descubrir, pero depende del campo `bpm`, que a menudo vale 0).
- `GET /track/{id}`: incluye `bpm` (0 si es desconocido), `gain`, `isrc`, `duration` (s), `preview` (MP3 de 30 s).
- `GET /track/isrc:{ISRC}`: búsqueda directa por ISRC.
- Cuota conocida: unas 50 peticiones cada 5 s por IP.
- **Pregunta abierta:** revisar los términos de Deezer sobre usar sus datos junto a otro servicio. (Analizar sus
  previews ya no hace falta: la fase 5 analiza el audio completo de Audius y de los archivos locales.)

## Correcciones a `PROMPT.md`

1. `genres` de artista también está obsoleto (el prompt no lo decía). → El estilo se deduce de la búsqueda.
2. `external_ids` (ISRC): el OpenAPI no lo marca como obsoleto. → Se trata como opcional en vez de darlo por perdido.
3. `product` de `/me` está obsoleto. → Premium se detecta por error del SDK o del reproductor.
4. El Web Playback SDK funciona en móvil con limitaciones (el prompt no lo matizaba). → Se recomienda «Cola Spotify»
   en móvil.
5. Los comandos del reproductor no garantizan orden. → Hay que serializarlos.
6. `typescript-eslint` (8.70) solo admite TypeScript < 6.1, así que se fija **TypeScript 6.0** en lugar de la 7.

## Red del entorno cloud

`api.audius.co` y los nodos de contenido de Audius **son accesibles** desde este entorno. Para Spotify:

Para la fase 2 con datos reales **desde este entorno cloud** hay que permitir en la política de red:
`api.spotify.com`, `accounts.spotify.com`, `sdk.scdn.co`, `api.getsong.co` (y/o `api.getsongbpm.com`) y
`api.deezer.com`. En local (tu ordenador) no hace falta nada: AlbumWall-DJ se ejecuta en `127.0.0.1`.
