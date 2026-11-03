# Prompt para Claude Code: AlbumWall-DJ, reproductor con mezcla automática sobre Spotify

**Cómo usarlo:** abre Claude Code en la raíz de este repositorio y pega todo lo que hay debajo de la línea
(o ejecuta `claude "$(sed '1,/^---$/d' PROMPT.md)"`). Está pensado para una sesión larga por fases;
Claude Code debe hacer un commit al cerrar cada fase.

---

## Rol y objetivo

Eres un ingeniero senior full-stack con conocimiento de DJing (BPM, mezcla armónica, curvas de energía).
Vas a construir **AlbumWall-DJ**, un reproductor que genera y reproduce automáticamente una sesión musical sobre
Spotify a partir de una especificación del usuario. La especificación puede incluir:

1. **Uno o varios estilos musicales** (p. ej. `techno`, `deep house, nu disco`, `reggaetón`).
2. **Un rango de BPM** (p. ej. `120-128`).
3. **Un plan por segmentos**: varios tramos de X minutos a Y BPM (p. ej. `10m@120, 15m@125, 5m@130`).
   Los tiempos se aproximan porque las canciones tienen duraciones fijas.

Se puede dar cualquier combinación de las tres (al menos una). AlbumWall-DJ elige las canciones, las ordena para que
las transiciones sean suaves, ajusta la duración de cada tramo y las reproduce.

UI, mensajes y README en **español**; código, identificadores y comentarios en **inglés**.

> **Actualización de la fase 2 (septiembre de 2026).** Spotify exige Premium para crear la app y para reproducir,
> así que las fuentes principales son **Audius** (API gratuita con BPM y tonalidad, MP3 completos) y los **archivos
> locales** del usuario. Spotify queda como fuente opcional. Con Audius y archivos locales se permiten fundidos
> reales entre pistas; la prohibición de solapar solo se aplica a Spotify. Ver `docs/api-notes.md` y
> `docs/architecture.md`, que mandan sobre este prompt donde difieran.
>
> **Actualización de la fase 5.** El análisis se hace sobre el audio completo de los archivos locales y de Audius
> (no sobre previews de Deezer), con código propio en TypeScript (sin Essentia, que es AGPL). Además de BPM y
> tonalidad para las pistas que no los traen, calcula rejillas de golpes para que los fundidos caigan en el golpe.

## Restricciones reales de la plataforma (léelas antes de diseñar)

A fecha de 2026, la API de Spotify tiene limitaciones que condicionan todo el diseño. **Antes de escribir código,
verifica cada punto en la documentación oficial vigente** (Web API reference y changelog, Web Playback SDK,
Developer Policy, Developer Terms) y resume lo que encuentres en `docs/api-notes.md`. Si algo de este prompt
contradice la documentación actual, manda la documentación: anótalo y adapta el diseño. **No inventes endpoints
ni campos.**

- **No hay BPM en Spotify para apps nuevas.** `audio-features`, `audio-analysis`, `recommendations`,
  `related-artists` y los `preview_url` dejaron de estar disponibles para apps nuevas en noviembre de 2024.
  El BPM tiene que venir de fuentes externas (ver «Resolución de BPM»).
- **Modo desarrollo (cambios de febrero/marzo de 2026):** el propietario de la app necesita Spotify Premium;
  máximo 5 usuarios por app; `GET /search` admite como mucho `limit=10` por página (hay que paginar con
  `offset`); `GET /playlists/{id}/items` solo funciona con playlists propias o colaborativas del usuario;
  se eliminaron `artist top tracks`, `new releases`, los endpoints de lote (`GET /tracks?ids=`, `GET /artists?ids=`)
  y la creación de playlists vía `/users/{id}/playlists` (usa `POST /me/playlists`); los tracks ya no traen
  `popularity`, `external_ids` (ISRC) ni `available_markets`. Los items de playlist se llaman `items`/`item`.
- **Autenticación:** Authorization Code con PKCE (el Implicit Grant ya no existe). Las redirect URIs deben ser
  HTTPS o loopback explícito (`http://127.0.0.1:<puerto>/callback`); `localhost` no se acepta.
- **Reproducción:** el Web Playback SDK requiere Premium en el oyente y da un único reproductor en el navegador.
  No hay acceso al audio crudo, no se puede cambiar el tempo ni el pitch.
- **Política de desarrolladores de Spotify:** está prohibido superponer, encadenar con solape ("segue"), mezclar
  o remezclar contenido de Spotify con otro audio, **incluido otro contenido de Spotify**. Por tanto:
  - **Nunca** reproduzcas dos pistas a la vez ni crees dos reproductores para solaparlas.
  - **Nunca** alteres tempo o pitch.
  - Muestra siempre portada, título, artista y atribución/enlace a Spotify junto a lo que suena.
  - No uses datos de Spotify para entrenar modelos.

  En AlbumWall-DJ, «mezcla automática» significa **selección + orden + control del tiempo y de las transiciones sin
  solape**. El valor está en el planificador. Déjalo claro en el README.

## Especificación de entrada

### Formato texto (CLI y campo avanzado de la UI)

```
--styles "deep house, nu disco"        # uno o varios estilos, separados por comas
--bpm 120-128                          # rango global (filtro duro)
--duration 60m                         # duración total (modos sin segmentos); "inf" = sesión continua
--plan "10m@118, 20m@122, 15m@124>128, 5m@120-124[nu disco]"
--shape asc|flat|desc|wave             # forma de la curva cuando solo hay rango (por defecto: asc)
--bpm-tol 3%                           # tolerancia de BPM (por defecto 3 %)
--no-halftime                          # desactiva la interpretación mitad/doble tempo
--trim 45s                             # recorte máximo por pista para cuadrar tiempos (0 = desactivado)
--seed 42                              # plan reproducible
```

Gramática de `--plan`:

```
plan     := segment ("," segment)*
segment  := duration "@" bpmSpec [ "[" styles "]" ]
duration := <n>h | <n>m | <n>min | <n>s | mm:ss          (ej. 90s, 12m, 1h, 7:30)
bpmSpec  := <bpm>              tempo fijo                (ej. 124)
          | <bpm>">"<bpm>      rampa lineal dentro del tramo (ej. 124>128)
          | <bpm>"-"<bpm>      rango libre en el tramo, se prioriza suavidad (ej. 120-124)
styles   := estilos solo para ese tramo; si no se ponen, se heredan de --styles
```

Acepta también un fichero JSON/YAML equivalente (`--spec sesion.json`) con esquema validado (zod o similar).
La UI tiene un editor visual de segmentos que genera y parsea el mismo texto (ida y vuelta sin pérdidas).

### Semántica y validación

- **Solo estilos:** sin restricción de BPM; duración por defecto 60 min; se prioriza la suavidad
  (salto entre pistas consecutivas ≤ tolerancia) y se deriva una curva suave a partir del BPM típico de los
  candidatos.
- **Solo rango (± estilos):** curva objetivo según `--shape` dentro del rango durante `--duration`.
  `asc` por defecto: sube de `min` a `max` durante el 70 % del tiempo y se mantiene.
- **Segmentos (± estilos, ± rango):** la curva objetivo es la del plan (constante, rampa o rango por tramo).
  Si hay `--bpm`, actúa como filtro duro: un segmento fuera del rango es un **error de validación** con un
  mensaje claro que diga qué segmento falla y por qué.
- **Sin estilos:** el catálogo de candidatos sale de la biblioteca del usuario (guardadas, top tracks y playlists
  propias).
- Errores de parseo con posición y sugerencia (`"15m@12O" → ¿quisiste decir 120?`).

## Resolución de BPM

Define una interfaz `BpmProvider` y una cadena de proveedores por prioridad. Cada resultado guarda
`{bpm, key?, source, confidence, resolvedAt}`:

1. **Override manual** del usuario (siempre gana; editable desde la UI).
2. **Caché local** (SQLite).
3. **GetSongBPM API** (`getsongbpm.com/api`): búsqueda por artista + título; devuelve tempo y tonalidad.
   Requiere API key y **un enlace visible a GetSongBPM.com** en la app (es condición de uso). Límite ~3000 req/h.
   Su endpoint `/tempo/` permite descubrir canciones por BPM: úsalo también como fuente de candidatos.
4. **Deezer API pública**: búsqueda por artista + título + duración y campo `bpm` de `GET /track/{id}`
   (a menudo vale 0: en ese caso se ignora).
5. *(Opcional, fase 5, desactivado por defecto)*: análisis local del preview de 30 s de Deezer para estimar BPM y
   tonalidad. Revisa antes los términos de Deezer y la licencia de la librería de análisis (essentia es AGPL).

Reglas:

- **Emparejamiento sin ISRC:** normaliza título y artista (minúsculas, sin acentos, quita
  `feat.`, `- Remastered 2011`, `(Radio Edit)`, etc., pero conserva el nombre del remix, que cambia el BPM)
  y exige que la duración coincida a ±5 s. Si hay varias coincidencias, baja la confianza.
- **Errores de octava:** si las fuentes discrepan en ×2 o ×½, elige el valor que caiga en el rango típico del
  estilo (tabla configurable, p. ej. house 118–130, techno 125–150, drum & bass 160–180, hip hop 80–100,
  reggaetón 88–100). Registra el ajuste.
- Pistas sin BPM resuelto no entran en el plan (salvo en «solo estilos», con peso penalizado) y aparecen en la UI
  como «BPM desconocido — introdúcelo a mano».
- Respeta límites de todas las APIs: cola con concurrencia limitada, backoff exponencial y `Retry-After` en 429.

## Obtención de candidatos

Por cada estilo (y por cada tramo con estilo propio):

- `GET /search?type=track&q=genre:"<estilo>"` paginando (`limit=10`, `offset`), más variantes de texto libre.
- Tracks descubiertos con GetSongBPM `/tempo/` cerca de los BPM objetivo, resueltos en Spotify con
  `track:"…" artist:"…"` y validados por duración.
- Biblioteca del usuario (guardadas, top tracks, playlists propias), filtrada por estilo cuando sea posible.
- Objetivo: un pool de 150–400 candidatos con BPM por sesión, construido de forma incremental (la sesión puede
  empezar a sonar antes de que el pool esté completo, planificando primero los tramos iniciales).
- Deduplica versiones (mismo título/artista con distinto ID, remasters, versiones explícitas y limpias).

## Motor de planificación (núcleo, puro y testeable)

Todo en un paquete sin E/S (`packages/core`), determinista con `seed`.

1. **Curva objetivo** `target(t) → {bpm, min, max}` para todo instante `t` de la sesión.
2. **BPM efectivo** de cada candidato: `bpm`, `bpm×2` o `bpm/2` (si se permite mitad/doble), el más cercano al
   objetivo. En la UI se marca cuando se usa mitad/doble.
3. **Coste de colocar una pista** que empieza en `t` (pesos configurables, valores por defecto razonables):
   - desviación del BPM efectivo respecto a `target` en el punto medio de la pista (en %, penalización fuerte si
     supera la tolerancia);
   - salto de BPM respecto a la pista anterior;
   - compatibilidad armónica (rueda Camelot: misma clave, ±1, relativa mayor/menor) si hay tonalidad;
   - encaje de estilo;
   - variedad: no repetir artista en las últimas 4 pistas ni la misma pista en la sesión;
   - encaje temporal (ver 4).
4. **Aproximación de tiempos por segmentos:**
   - Las fronteras se miden en **tiempo absoluto acumulado** (10 min, 30 min, 45 min…), no por tramo, para que
     el error no se acumule.
   - Una pista pertenece al tramo donde cae su punto medio.
   - Al acercarse a una frontera, favorece candidatos cuya duración deje el final de pista lo más cerca posible
     de ella.
   - Si `--trim` > 0 (solo en modo «Control AlbumWall-DJ»), puede acortar pistas hasta ese máximo (por el final con
     fade-out o empezando más tarde) para cuadrar la frontera.
   - Objetivo por defecto: cada frontera a **±90 s** sin recorte y **±10 s** con recorte.
5. **Búsqueda:** beam search (ancho configurable, p. ej. 8) sobre secuencias, suficientemente rápida para
   replanificar en < 1 s con 400 candidatos.
6. **Escasez de candidatos:** relaja por pasos (tolerancia 3 % → 5 % → 8 %, activar mitad/doble, estilos vecinos,
   permitir repetir artista antes) y **reporta cada relajación como aviso** en el plan. Nunca fallar en silencio
   ni colgarse.
7. **Salida `MixPlan`:** lista ordenada con hora de inicio, pista, BPM (fuente y confianza), BPM efectivo,
   BPM objetivo, Δ %, tramo y recortes; más un resumen por tramo (duración pedida frente a obtenida, BPM medio)
   y avisos.
8. **Replanificación en vivo:** si el usuario salta, veta o fija una pista, o edita un tramo futuro, se replanifica
   solo desde el momento actual, respetando lo ya sonado y las pistas fijadas.

## Reproducción y transiciones (sin solape)

Dos modos, elegibles en la UI:

- **Modo «Cola Spotify»:** AlbumWall-DJ manda la secuencia completa a un dispositivo Spotify Connect del usuario
  (`PUT /me/player/play` con `uris`, o `POST /me/player/queue`). Las transiciones las hace el propio cliente de
  Spotify; si el usuario tiene activado el crossfade en su app, se aplica ese ajuste nativo. Sin recortes.
- **Modo «Control AlbumWall-DJ»:** reproductor Web Playback SDK en el navegador. AlbumWall-DJ controla el punto de entrada
  (`position_ms`) y de salida de cada pista, y hace transiciones **secuenciales**: fade-out de volumen de la pista
  actual, pausa y arranque de la siguiente con fade-in. **Nunca suenan dos pistas a la vez.** El planificador de
  eventos debe tolerar la latencia de la API (medirla y compensarla) y recuperarse si el usuario controla la
  reproducción desde otra app.

Además:

- **Exportar el plan como playlist** (`POST /me/playlists` + `POST /playlists/{id}/items`) y como JSON.
- Refresco automático del token y manejo de desconexión del dispositivo.

## Interfaz

- Formulario de entrada: selector de estilos con autocompletado, rango de BPM (slider doble), duración, editor de
  segmentos con vista previa y campo de texto avanzado sincronizado.
- **Gráfica de la sesión:** curva de BPM objetivo frente a BPM real de cada pista (escalones), fronteras de tramo y
  posición actual.
- Lista del plan: portada, título, artista, BPM (con icono de fuente y confianza), Δ % y tramo. Acciones: fijar,
  vetar, saltar, «otra parecida», editar BPM manualmente.
- Reproductor con atribución de Spotify, enlace a cada pista en Spotify y enlace a GetSongBPM.
- Panel de avisos (relajaciones, pistas sin BPM, fronteras fuera de tolerancia).
- Usable en móvil.

## Arquitectura y stack sugerido

Puedes proponer otro stack si lo justificas en la fase 0; si no, usa este:

- **TypeScript** en un monorepo pnpm:
  - `packages/core`: parser de la especificación, curva objetivo, BPM efectivo, Camelot, planificador. Sin E/S.
  - `apps/server`: Fastify. Intercambio y refresco de tokens (PKCE, tokens en cookie httpOnly), proxy hacia
    Spotify, GetSongBPM y Deezer (la API key nunca llega al navegador), caché SQLite (`better-sqlite3`) y rate
    limiting.
  - `apps/web`: Vite + React. Web Playback SDK, UI y gráfica.
  - `apps/cli`: `batidj plan …` imprime el plan como tabla (y `--json`) sin reproducir, y `batidj play …` lo
    manda a un dispositivo Connect.
- Configuración en `.env` (con `.env.example`): `SPOTIFY_CLIENT_ID`,
  `SPOTIFY_REDIRECT_URI=http://127.0.0.1:5173/callback`, `GETSONGBPM_API_KEY`. Nunca subas secretos.
- Caché: persiste los datos de BPM de terceros; de Spotify guarda lo mínimo (ID, título, artista, duración) con TTL
  y una opción para borrarlo todo.

## Calidad

- Vitest. Tests unitarios exhaustivos de `packages/core`: parser (casos válidos, inválidos y mensajes),
  curvas, BPM efectivo, Camelot, planificador y relajaciones.
- **Catálogo sintético** de fixtures (≈500 pistas con BPM, tonalidad, estilo y duración generados con semilla)
  para probar el planificador sin red.
- Tests de proveedores con respuestas HTTP grabadas (sin llamadas reales en CI).
- ESLint + Prettier + `tsc --noEmit` sin errores. Script `pnpm check` que lo ejecute todo.
- README en español: crear la app en el dashboard de Spotify, redirect URI, añadir usuarios (máx. 5), requisitos
  Premium, obtener la key de GetSongBPM, arrancar en local, ejemplos de uso y limitaciones.

## Plan de trabajo

Trabaja por fases. Al cerrar cada una: `pnpm check` en verde, commit con mensaje descriptivo y un resumen breve de
lo hecho y lo pendiente. Si algo te bloquea (credenciales, un endpoint que no existe, un término de uso dudoso),
dilo y propone alternativa en lugar de improvisar.

0. **Verificación y diseño:** lee la documentación vigente, escribe `docs/api-notes.md` y
   `docs/architecture.md` (módulos, flujo de datos y decisiones). Crea el esqueleto del monorepo.
1. **Núcleo:** parser + validación, curva objetivo, planificador y relajaciones, catálogo sintético, tests, y
   `batidj plan` funcionando contra el catálogo sintético.
2. **Datos reales:** OAuth PKCE, obtención de candidatos, proveedores de BPM con caché, y `batidj plan` con datos
   reales.
3. **Reproducción y UI:** web con login, formulario, gráfica, plan, modo «Cola Spotify», modo «Control AlbumWall-DJ» y
   exportación a playlist.
4. **Directo y pulido:** replanificación en vivo, fijar/vetar/saltar, overrides manuales de BPM, manejo de errores
   y README final.
5. *(Opcional)* Análisis local de previews y mejoras de afinado.

## Criterios de aceptación

Con el catálogo sintético (y después con datos reales cuando haya credenciales):

1. `--styles techno --bpm 125-132 --duration 60m` → sesión de 60 min ± 90 s; todas las pistas con BPM efectivo
   en 125–132; ningún salto entre pistas consecutivas mayor que la tolerancia; ningún artista repetido en 4 pistas
   seguidas.
2. `--styles "house, nu disco" --plan "10m@118, 20m@122, 15m@124>128, 5m@120"` → fronteras en 10/30/45/50 min
   con ±90 s cada una; en el tramo 3 el BPM real sube de forma monótona (o casi) de ~124 a ~128.
3. Lo mismo con `--trim 45s` → fronteras a ±10 s.
4. `--styles "drum and bass" --bpm 170-176` → una pista con BPM de fuente 87 se interpreta como 174 y se marca
   como doble tempo.
5. `--bpm 120-128 --plan "10m@140"` → error de validación claro que nombra el tramo 1.
6. Un estilo con pocos candidatos → plan generado con avisos de relajación, sin excepción.
7. Mismo input y misma `--seed` → mismo plan.
8. Replanificar desde el minuto 20 con 400 candidatos tarda < 1 s.
9. En ningún modo suenan dos pistas simultáneamente (test del orquestador de reproducción con reloj simulado).

## Qué no hacer

- No solapar pistas, no alterar tempo o pitch, no usar dos reproductores a la vez.
- No depender de `audio-features`, `audio-analysis`, `recommendations` ni `preview_url` de Spotify.
- No hacer scraping de webs de Spotify ni usar APIs no documentadas.
- No exponer claves en el frontend ni subirlas al repo.
- No desactivar tests para que pase el CI.
