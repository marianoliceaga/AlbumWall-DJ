# BatiDJ

Reproductor que genera y reproduce automáticamente sesiones musicales a partir de estilos, un rango de BPM y/o un
plan por tramos (`10m@120, 15m@125, 5m@130`). Las pistas salen de **Audius** (gratis, con BPM y tonalidad) y de tu
**carpeta de música**.

> **Sobre Spotify.** Spotify exige una cuenta Premium para desarrollar y para reproducir por API, y prohíbe solapar
> pistas. Por eso BatiDJ usa Audius y archivos locales, donde sí puede hacer fundidos reales. Spotify queda como
> fuente opcional.

## Estado

**Fase 4 completada:** la sesión se puede cambiar mientras suena (fijar, quitar o cambiar pistas, aplicar cambios
de BPM o tramos) y el BPM se puede corregir a mano. Queda como opcional la fase 5 (análisis del audio).

| Fase | Contenido                                                               | Estado    |
| ---- | ----------------------------------------------------------------------- | --------- |
| 0    | Verificación de APIs, arquitectura, esqueleto                           | ✅        |
| 1    | Parser, curva objetivo, planificador, catálogo sintético, `batidj plan` | ✅        |
| 2    | Fuentes reales: Audius y archivos locales, con caché                    | ✅        |
| 3    | Web: formulario, gráfica y reproducción con fundidos                    | ✅        |
| 4    | Replanificación en vivo, overrides de BPM, pulido                       | ✅        |
| 5    | (Opcional) Análisis local de BPM                                        | Pendiente |

## Web

```sh
pnpm install
BATIDJ_MUSIC_DIR=~/Música pnpm start     # compila la web y la sirve en http://127.0.0.1:8787
```

(`BATIDJ_MUSIC_DIR` es opcional: sin él solo se usa Audius.) Elige estilos, un rango de BPM o un plan por tramos,
pulsa «Generar sesión» y luego «Reproducir». Las pistas se encadenan con fundidos (8 s por defecto, ajustable en
«Ajustes avanzados»). En la gráfica o en la lista puedes pulsar una pista para empezar desde ella, y exportar la
sesión en JSON o como lista M3U.

Mientras suena, sin cortar la pista actual:

- **Fijar** una pista la conserva en su sitio pase lo que pase.
- **Otra** la cambia por una parecida (mismo hueco, tempo similar) sin tocar el resto.
- **Quitar** la veta y replanifica lo que viene (salvo lo fijado). «Recuperar quitadas» deshace los vetos.
- **Aplicar cambios** usa lo que haya en el formulario (estilos, BPM, tramos, fuentes) para lo que queda por sonar.
- Pulsa el **BPM** de una pista para corregirlo (y su tonalidad); las pistas sin BPM aparecen en su propio panel.
  Las correcciones se guardan en `~/.config/batidj/overrides.json` y valen también para la CLI.
- Con duración `inf`, la sesión se amplía sola una hora más cuando quedan 15 minutos.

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
| `--catalog`     | `audius` (por defecto), `local`, `synthetic` o varias: `audius,local`            |
| `--music-dir`   | Carpeta de música para `local` (o variable `BATIDJ_MUSIC_DIR`)                   |
| `--no-cache`    | No usar la caché de búsquedas y etiquetas (`~/.cache/batidj`)                    |
| `--json`        | Salida en JSON                                                                   |

Correcciones de BPM desde la terminal (el id de cada pista sale en `--json`):

```sh
pnpm -s batidj bpm audius:Ea93r 128 --key 8A    # corregir
pnpm -s batidj bpm --list                       # ver todas
pnpm -s batidj bpm audius:Ea93r --clear         # borrar
```

Si no hay pistas suficientes, el plan se relaja por pasos (tolerancia, mitad/doble tempo, estilos vecinos, repetir
artista antes) y lo avisa. Ejemplo de fichero:

```yaml
styles: [house, nu disco]
plan:
  - { duration: 10m, bpm: 118 }
  - { duration: 15m, bpm: 124>128, styles: tech house }
trim: 45s
```

En tu carpeta de música, BatiDJ lee de las etiquetas el BPM, la tonalidad y el género (los programas de DJ como
rekordbox, Traktor o Mixed In Key suelen rellenarlos) y usa los nombres de las carpetas como estilos. Las pistas sin
BPM no se planifican hasta que les pongas uno (en la web o con `batidj bpm`).

La música de Audius es de sus artistas: BatiDJ muestra el nombre y, con `--json`, el enlace a cada pista.

## Documentación

- [`PROMPT.md`](PROMPT.md): especificación completa del proyecto.
- [`docs/api-notes.md`](docs/api-notes.md): qué permiten hoy Audius, los archivos locales, Spotify y otras APIs.
- [`docs/architecture.md`](docs/architecture.md): módulos, modelo de dominio, planificador, reproducción y
  decisiones.

## Desarrollo

Requisitos: Node 22.12 o superior y pnpm 10 (`corepack enable`).

```sh
pnpm install
pnpm check          # lint + formato + tipos + tests
pnpm -s batidj --help
pnpm dev            # servidor (127.0.0.1:8787) + web con recarga (http://127.0.0.1:5173)
```

Estructura:

```
packages/core     dominio y planificador (puro, sin E/S)
packages/sources  fuentes de música: Audius, archivos locales, caché
apps/cli          comando batidj
apps/server       Fastify: candidatas, audio local y la web compilada
apps/web          Vite + React: interfaz y reproductor
docs/             notas de API y arquitectura
```

No hace falta ninguna credencial para Audius ni para los archivos locales.
