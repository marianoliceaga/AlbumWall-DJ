# BatiDJ

Reproductor que genera y reproduce automáticamente sesiones en Spotify a partir de estilos musicales, un rango de
BPM y/o un plan por tramos (`10m@120, 15m@125, 5m@130`).

> **Qué significa «mezcla» aquí.** La política de Spotify prohíbe solapar o mezclar pistas, y la API no permite
> cambiar tempo ni pitch. BatiDJ **elige, ordena y temporiza** las canciones y hace transiciones **sin solape**.
> El valor está en el planificador.

## Estado

**Fase 1 completada:** el planificador funciona con un catálogo sintético de 500 pistas. Todavía no se conecta a
Spotify (fase 2) ni reproduce (fase 3).

| Fase | Contenido                                                               | Estado    |
| ---- | ----------------------------------------------------------------------- | --------- |
| 0    | Verificación de APIs, arquitectura, esqueleto                           | ✅        |
| 1    | Parser, curva objetivo, planificador, catálogo sintético, `batidj plan` | ✅        |
| 2    | Login con Spotify, candidatos reales, proveedores de BPM con caché      | Pendiente |
| 3    | Web: formulario, gráfica, reproducción y exportación a playlist         | Pendiente |
| 4    | Replanificación en vivo, overrides de BPM, pulido                       | Pendiente |
| 5    | (Opcional) Análisis local de BPM                                        | Pendiente |

## Uso (catálogo sintético)

```sh
pnpm -s batidj plan --styles techno --bpm 125-132 --duration 60m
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
| `--seed`        | Repite exactamente un plan                                                       |
| `--json`        | Salida en JSON                                                                   |

Si no hay pistas suficientes, el plan se relaja por pasos (tolerancia, mitad/doble tempo, estilos vecinos, repetir
artista antes) y lo avisa. Ejemplo de fichero:

```yaml
styles: [house, nu disco]
plan:
  - { duration: 10m, bpm: 118 }
  - { duration: 15m, bpm: 124>128, styles: tech house }
trim: 45s
```

## Documentación

- [`PROMPT.md`](PROMPT.md): especificación completa del proyecto.
- [`docs/api-notes.md`](docs/api-notes.md): qué permiten hoy Spotify, GetSongBPM y Deezer, y cómo afecta al diseño.
- [`docs/architecture.md`](docs/architecture.md): módulos, modelo de dominio, planificador, reproducción y
  decisiones.

## Desarrollo

Requisitos: Node 22.12 o superior y pnpm 10 (`corepack enable`).

```sh
pnpm install
pnpm check          # lint + formato + tipos + tests
pnpm -s batidj --help
pnpm dev:server     # http://127.0.0.1:8787/health
pnpm dev:web        # http://127.0.0.1:5173
```

Estructura:

```
packages/core   dominio y planificador (puro, sin E/S)
apps/cli        comando batidj
apps/server     Fastify: OAuth, candidatos, caché de BPM
apps/web        Vite + React: interfaz y reproductor
docs/           notas de API y arquitectura
```

Copia `.env.example` a `.env` cuando llegue la fase 2 (credenciales de Spotify y GetSongBPM).
