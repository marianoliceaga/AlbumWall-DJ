# AlbumWall-DJ

[![CI](https://github.com/marianoliceaga/AlbumWall-DJ/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/marianoliceaga/AlbumWall-DJ/actions/workflows/ci.yml)

Reproductor que genera y reproduce automáticamente sesiones musicales a partir de estilos, un rango de BPM y/o un
plan por tramos (`10m@120, 15m@125, 5m@130`). Las pistas salen de **Audius** (gratis, con BPM y tonalidad) y de tu
**carpeta de música**.

> **Sobre Spotify.** Spotify exige una cuenta Premium para desarrollar y para reproducir por API, y prohíbe solapar
> pistas. Por eso AlbumWall-DJ usa Audius y archivos locales, donde sí puede hacer fundidos reales. Spotify queda como
> fuente opcional.

## Estado

**Fase 5 completada:** AlbumWall-DJ escucha el audio para calcular el BPM y la tonalidad de las pistas que no los traen
en las etiquetas, y cuadra los golpes en cada fundido: la pista que entra ajusta su tempo y su fase a la que sale y
después vuelve poco a poco a su tempo propio.

| Fase | Contenido                                                               | Estado |
| ---- | ----------------------------------------------------------------------- | ------ |
| 0    | Verificación de APIs, arquitectura, esqueleto                           | ✅     |
| 1    | Parser, curva objetivo, planificador, catálogo sintético, `batidj plan` | ✅     |
| 2    | Fuentes reales: Audius y archivos locales, con caché                    | ✅     |
| 3    | Web: formulario, gráfica y reproducción con fundidos                    | ✅     |
| 4    | Replanificación en vivo, overrides de BPM, pulido                       | ✅     |
| 5    | Análisis del audio: BPM, tonalidad y fundidos cuadrados al golpe        | ✅     |

## Web

```sh
pnpm install
BATIDJ_MUSIC_DIR=~/Música pnpm start     # compila la web y la sirve en http://127.0.0.1:8787
```

(`BATIDJ_MUSIC_DIR` es opcional: sin él solo se usa Audius.) Elige estilos, un rango de BPM o un plan por tramos,
pulsa «Generar sesión» y luego «Reproducir». Las pistas se encadenan con fundidos (8 s por defecto, ajustable en
«Ajustes avanzados»). En la gráfica o en la lista puedes pulsar una pista para empezar desde ella, y exportar la
sesión como lista M3U.

**Guardar y abrir sesiones:** «Guardar sesión» guarda la sesión en un archivo `.json` (en la aplicación de escritorio
también **Archivo → Guardar sesión…**, Ctrl+S) y «Abrir sesión…» la recupera tal cual (**Archivo → Abrir sesión…**,
Ctrl+O): las mismas pistas en el mismo orden, los ajustes del formulario, las pistas quitadas y las candidatas para
«Otra». Tus correcciones de BPM actuales se vuelven a aplicar. Si alguna pista ya no está (borrada de tu carpeta o
retirada de Audius), cuando le toca se cambia por otra parecida y se avisa.

**Estilos:** el campo empieza vacío. Al escribir sugiere estilos para el que estás escribiendo (el primero o
cualquiera después de una coma), agrupados en 32 familias: las de baile (House, Minimal, Techno, Trance, Breakbeats,
Drum & Bass…), las latinas (Latino y urbano, Cumbia y Cuarteto, Tropical y Caribe, Regional mexicano, Folklore y
Tango, Brasil…) y también Pop, Rock, Metal, Soul y Funk, Jazz y Blues, Reggae y Ska, Ambient y Downtempo, etc. Con
las flechas y Enter, o con un clic, se completa y queda listo para el siguiente. Cada estilo trae su rango de BPM
típico (para corregir lecturas a mitad o al doble de tempo) y sus estilos vecinos (los que la tabla de referencia
dice que enganchan con él), que se usan cuando no hay pistas suficientes de los elegidos. En tu carpeta, una familia
encuentra todos sus estilos («house» incluye el Deep House), y una pista sin género nunca queda fuera por los estilos.

**Fuentes:** se pueden combinar.

- **Audius**: música de artistas independientes, con BPM y tonalidad.
- **Internet Archive**: publicaciones de netlabels con licencia Creative Commons BY o BY-SA, CC0 o de dominio público
  (nunca NC ni ND). Cada pista muestra su licencia y enlaza a su página. No traen BPM: se analizan en segundo plano,
  hasta 16 por estilo, y se suman al plan.
- **Mi carpeta de música**.
- **Solo mis playlists**: suenan las playlists M3U o M3U8 que elijas de las que haya en tu carpeta de música,
  ordenadas por BPM y tonalidad. El resto de la carpeta solo entra si no encaja ninguna o se acaban. Las pistas sin
  BPM se analizan solas. Deja vacío el rango de BPM para que la sesión siga el tempo de la playlist.

Mientras suena, sin cortar la pista actual:

- **Fijar** una pista la conserva en su sitio pase lo que pase.
- **Otra** la cambia por una parecida (mismo hueco, tempo similar) sin tocar el resto.
- **Quitar** la veta y replanifica lo que viene (salvo lo fijado). «Recuperar quitadas» deshace los vetos.
- **Aplicar cambios** usa lo que haya en el formulario (estilos, BPM, tramos, fuentes) para lo que queda por sonar.
- Pulsa el **BPM** de una pista para corregirlo (y su tonalidad); las pistas sin BPM aparecen en su propio panel.
  Las correcciones se guardan en `~/.config/batidj/overrides.json` y valen también para la CLI.
- Con duración `inf`, la sesión se amplía sola una hora más cuando quedan 15 minutos.
- Si una pista no se puede reproducir (borrada de Audius, servidor caído, archivo dañado…), AlbumWall-DJ pone en su
  lugar otra parecida de las fuentes elegidas, de Audius o de tu carpeta, y lo avisa. Si la descarga falla antes de
  su turno, la cambia antes de que llegue, sin cortar la transición.

Los fundidos se hacen donde las dos pistas suenan: AlbumWall-DJ analiza en segundo plano la pista que suena y la
siguiente, y salta el fundido de salida y el silencio final de una y el silencio inicial de la otra. Así cada
transición mezcla dos pistas que se oyen, en vez de la cola de una con el arranque de la otra. Para mezclas más
largas, sube el fundido en «Ajustes avanzados» (16 a 30 s quedan bien en música electrónica).

**Transiciones:** AlbumWall-DJ elige para cada cambio de pista una de cuatro técnicas básicas de un DJ, según lo que
sabe de las dos pistas, y la barra muestra cuál va a usar:

- **Cambio de bajos**: entre house, techno, trance o disco con tempos que se pueden cuadrar. La siguiente entra sin
  graves, se intercambian los bajos en un golpe y la anterior se apaga.
- **Mezcla de una frase**: otros tempos que se pueden cuadrar; las dos suenan juntas 8 compases.
- **Corte**: entre canciones (urbano, latino, pop, rock…) de tempos distintos cuando la siguiente arranca con fuerza;
  cambio instantáneo en el golpe.
- **Fundido**, en cualquier otro caso o si hay dudas: la anterior baja de golpe y se apaga despacio, y la siguiente
  entra a volumen pleno en un golpe.

**En las frases:** AlbumWall-DJ busca en cada pista sus frases (intro, groove, subida, drop, break y outro) y mezcla
donde empieza una en las dos: el cambio de bajos cae cuando la siguiente llega a su groove o a su drop. Para eso puede
ceder hasta 45 s del final de la saliente (20 s en cortes y fundidos).

**Drop** (botones de la barra de reproducción): para una transición dramática cuando tú quieras. Desde el
siguiente golpe, hasta 8 compases de tensión (un filtro que va quitando los graves y un ruido que sube), un golpe de
silencio y…

- **Drop ▸ siguiente**: entra la siguiente pista a tope, a su tempo, en su primer drop (el primer bombo entero
  después de una subida o un break). Si no tiene, donde ya suena fuerte.
- **Drop aquí**: vuelve la misma pista, entera.

Si quedan menos de 8 compases, la tensión se acorta a los que caben; con menos de uno (o durante una transición) los
botones se desactivan. Saltar o pausar cancela el drop.

**Cuadrar golpes** (casilla de la barra de reproducción, activada por defecto): AlbumWall-DJ analiza en segundo plano el
principio y el final de las próximas pistas y, en las mezclas de una frase y los cambios de bajos, ajusta el tempo de la que entra (hasta ±8 %, sin
cambiar su tono) para que sus golpes caigan sobre los de la que sale. Si no encuentra un pulso claro o los tempos
están demasiado lejos, usa otra transición. Descarga cada pista de Audius una vez más para analizarla.

**Grabar** (botón de la barra de reproducción): graba el master de la mezcla, lo mismo que suena por los
altavoces (después del compresor y el limitador si «Normalizar» está activado), en WAV estéreo de 16 bits, desde que
lo pulsas hasta que lo vuelves a pulsar. Mientras la sesión está en pausa no graba, así que el archivo no tiene
silencios; si la sesión termina o la detienes, se guarda sola. Al terminar, la aplicación de escritorio pregunta dónde
guardarla (empieza en tu carpeta Música) y el navegador la descarga. Ocupa unos 10 MB por minuto; un WAV no puede
pasar de 4 GB (unas 6 horas): al llegar ahí se guarda y se avisa.

**Normalizar (−3 dB)** (casilla de la barra de reproducción, activada por defecto): iguala el volumen de todas las
pistas a −14 LUFS (sube las flojas como mucho 6 dB) y pasa toda la sesión por un compresor suave (unos 2:1 por
encima de −18 dBFS RMS) y un limitador: ningún pico supera −3 dBFS. Si el volumen de una pista se conoce cuando ya
suena (la primera, normalmente), llega a su nivel en 2 s.

Las pistas de tu carpeta sin BPM aparecen en «Pistas sin BPM» con un botón **Calcular** (o «Calcular todas»): el
servidor escucha el audio y la pista entra en el plan.

## Aplicación de escritorio para Windows

Dos formatos para Windows de 64 bits, con la misma interfaz y el mismo servidor que `pnpm start` (sin Node ni nada
más):

- **Portátil** (`AlbumWall-DJ-1.0.0-portable-x64.exe`, ~100 MB): un solo `.exe` que no se instala; se puede llevar en un
  USB. Todo lo que guarda va a la carpeta **`AlbumWall-DJ-datos`**, junto al `.exe`. Al arrancar se descomprime en una
  carpeta temporal, así que tarda unos segundos más en abrirse.
- **Instalador** (`AlbumWall-DJ-1.0.0-instalador-x64.exe`): un clic, sin permisos de administrador ni preguntas. Instala
  en tu carpeta de usuario (`%LOCALAPPDATA%\Programs\batidj`), crea accesos directos en el escritorio y en el menú Inicio, y
  se desinstala desde «Aplicaciones» de Windows. Arranca más rápido que el portátil. Guarda sus datos en
  `%APPDATA%\AlbumWall-DJ`, que se conservan al desinstalar.

En los dos:

- Al abrirlo usa tu carpeta Música de Windows. Cámbiala en **Archivo → Elegir carpeta de música…** (Ctrl+Mayús+O).
- Los datos guardados son la carpeta elegida, las correcciones de BPM, los BPM calculados, las cachés y las
  preferencias de la interfaz. Para empezar de cero, borra su carpeta de datos.
- No están firmados: Windows SmartScreen puede avisar la primera vez («Más información → Ejecutar de todas formas»).

```sh
pnpm install
pnpm --filter @batidj/desktop dist:win   # → apps/desktop/release/
```

En Windows se generan los dos. Desde Linux solo el portátil (el instalador necesita Windows o Wine), y su `.exe`
interior se queda con el icono y los datos de versión de Electron.

Para probarla sin empaquetar: `pnpm --filter @batidj/desktop start`.

GitHub Actions los compila en Windows (`.github/workflows/desktop.yml`) en cada pull request y push a `main` que toque
el código, y se puede lanzar a mano desde la pestaña Actions («Run workflow»). Arranca el portátil, instala, arranca
y desinstala el instalador para comprobar que funcionan, y los deja como descargas de la ejecución (artefactos
`AlbumWall-DJ-portable-x64`, `AlbumWall-DJ-instalador-x64` y `AlbumWall-DJ-store-x64`, 7 días; en los pull requests solo compila y prueba, sin guardarlos).

## Línea de comandos

```sh
pnpm -s batidj plan --styles techno --bpm 125-132 --duration 60m                 # Audius
pnpm -s batidj plan --styles techno --catalog local --music-dir ~/Música          # tu carpeta
pnpm -s batidj plan --styles techno --bpm 124-130 --catalog audius,local          # ambas
pnpm -s batidj plan --styles techno --catalog synthetic                           # sin red
pnpm -s batidj plan --styles "house, nu disco" --plan "10m@118, 20m@122, 15m@124>128, 5m@120"
pnpm -s batidj plan --styles "house, nu disco" --plan "10m@118, 20m@122, 15m@124>128, 5m@120" --trim 45s
pnpm -s batidj plan --styles "drum and bass" --bpm 170-176 --json
pnpm -s batidj plan --spec sesion.yaml --seed 42
```

Gramática de `--plan`: tramos `duración@BPM` separados por comas. BPM fijo (`124`), rampa (`124>128`) o rango libre
(`120-124`); estilos propios del tramo entre corchetes (`5m@120-124[nu disco]`). Duraciones: `90s`, `10m`, `1h`,
`7:30`.

| Opción          | Qué hace                                                                         |
| --------------- | -------------------------------------------------------------------------------- |
| `--styles`      | Uno o varios estilos separados por comas                                         |
| `--bpm`         | Rango global de BPM (filtro duro)                                                |
| `--duration`    | Duración sin tramos (`60m` por defecto; `inf` = continua)                        |
| `--plan`        | Tramos con duración y BPM                                                        |
| `--spec`        | Especificación en JSON o YAML (las opciones de la línea de comandos mandan)      |
| `--shape`       | Curva cuando solo hay rango: `asc` (por defecto), `flat`, `desc`, `wave`         |
| `--bpm-tol`     | Tolerancia de BPM (`3%` por defecto)                                             |
| `--no-halftime` | No interpretar pistas a mitad o doble tempo                                      |
| `--trim`        | Recorte máximo por pista para cuadrar tramos (fronteras a ±10 s en vez de ±90 s) |
| `--crossfade`   | Fundido entre pistas (p. ej. `8s`); el plan lo tiene en cuenta al cuadrar tramos |
| `--seed`        | Repite exactamente un plan                                                       |
| `--catalog`     | `audius` (por defecto), `archive`, `local`, `synthetic` o varias: `audius,local` |
| `--music-dir`   | Carpeta de música para `local` (o variable `BATIDJ_MUSIC_DIR`)                   |
| `--no-cache`    | No usar la caché de búsquedas y etiquetas (`~/.cache/batidj`)                    |
| `--json`        | Salida en JSON                                                                   |

Correcciones de BPM desde la terminal (el id de cada pista sale en `--json`):

```sh
pnpm -s batidj bpm audius:Ea93r 128 --key 8A    # corregir
pnpm -s batidj bpm --list                       # ver todas
pnpm -s batidj bpm audius:Ea93r --clear         # borrar
```

BPM y tonalidad calculados del audio, para las pistas de tu carpeta que no los tienen en las etiquetas:

```sh
pnpm -s batidj analyze --music-dir ~/Música         # las que no tienen BPM o tonalidad
pnpm -s batidj analyze --music-dir ~/Música --all   # todas, y avisa si una etiqueta no coincide
pnpm -s batidj analyze tema.mp3 otro.flac --json    # archivos concretos
```

Tarda unos segundos por pista y guarda el resultado en `~/.cache/batidj/analysis.json`; a partir de ahí el catálogo
local (CLI y web) usa esos valores donde falten en las etiquetas. Las etiquetas y las correcciones manuales mandan
siempre.

Si no hay pistas suficientes, el plan se relaja por pasos (tolerancia, mitad/doble tempo, estilos vecinos, repetir
artista antes) y lo avisa. Ejemplo de fichero:

```yaml
styles: [house, nu disco]
plan:
  - { duration: 10m, bpm: 118 }
  - { duration: 15m, bpm: 124>128, styles: tech house }
trim: 45s
```

En tu carpeta de música, AlbumWall-DJ lee de las etiquetas el BPM, la tonalidad y el género (los programas de DJ como
rekordbox, Traktor o Mixed In Key suelen rellenarlos) y usa los nombres de las carpetas como estilos. Los lee igual
en MP3 y en WAV (etiqueta ID3 dentro del WAV): BPM con decimales (`123.97`) y tonalidad en cualquier notación (Camelot
`8A`, Open Key `1m`, `Am`, `A minor`), también cuando están solo en campos propios (`TXXX:BPM`, `TXXX:INITIALKEY`,
`TXXX:KEY`). Las pistas sin
BPM no se planifican hasta que lo calcules (`batidj analyze` o «Calcular» en la web) o se lo pongas a mano.

La música de Audius es de sus artistas: AlbumWall-DJ muestra el nombre y, con `--json`, el enlace a cada pista.

## Documentación

- [`PROMPT.md`](PROMPT.md): especificación completa del proyecto.
- [`docs/api-notes.md`](docs/api-notes.md): qué permiten hoy Audius, los archivos locales, Spotify y otras APIs.
- [`docs/architecture.md`](docs/architecture.md): módulos, modelo de dominio, planificador, reproducción y
  decisiones.

### Microsoft Store

`pnpm --filter @batidj/desktop dist:store` genera `AlbumWall-DJ-<versión>-store-x64.msix` (solo en Windows: necesita
`makeappx` del SDK de Windows) con la identidad reservada en Partner Center (`2036Mendoza.AlbumWall-DJ`, editor
`Mendoza`) y sus imágenes de la tienda (`apps/desktop/build/appx`). El workflow de Windows lo compila, comprueba que
el manifiesto lleva esa identidad y lo deja como artefacto `AlbumWall-DJ-store-x64`, pero no lo publica en los
releases. Se sube a mano en Partner Center, que lo firma; el precio y los mercados se configuran allí.

### Publicar un release

1. Sube la versión en `apps/desktop/package.json` con un PR (como el #12) y fusiónalo.
2. En GitHub, **Actions → Release → Run workflow** sobre `main`, con esa misma versión (p. ej. `1.0.1`).

El workflow (`.github/workflows/release.yml`) comprueba que la versión coincide con `package.json` y que el tag no
existe; compila y prueba los dos `.exe` con el mismo workflow de Windows; y publica el release `1.0.1` (tag sin
`v`, como los anteriores) como el último, con el portátil, el instalador, `SHA256SUMS.txt` y notas generadas a
partir de los PRs.

## Desarrollo

Requisitos: Node 22.12 o superior y pnpm 10 (`corepack enable`).

```sh
pnpm install
pnpm check          # lint + formato + tipos + tests
pnpm -s batidj --help
pnpm dev            # servidor (127.0.0.1:8787) + web con recarga (http://127.0.0.1:5173)
```

GitHub Actions ejecuta `pnpm check` en cada pull request y en cada push a `main` (`.github/workflows/ci.yml`).

Estructura:

```
packages/core     dominio y planificador (puro, sin E/S)
packages/analysis análisis del audio: tempo, golpes, patrón rítmico, tonalidad (puro)
packages/sources  fuentes de música: Audius, archivos locales, análisis, caché
apps/cli          comando batidj
apps/server       Fastify: candidatas, audio local y la web compilada
apps/desktop      Electron: la web y el servidor en una aplicación portátil para Windows
apps/web          Vite + React: interfaz y reproductor
docs/             notas de API y arquitectura
```

No hace falta ninguna credencial para Audius ni para los archivos locales.
