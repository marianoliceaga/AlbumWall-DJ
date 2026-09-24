# BatiDJ

Reproductor que genera y reproduce automáticamente sesiones en Spotify a partir de estilos musicales, un rango de
BPM y/o un plan por tramos (`10m@120, 15m@125, 5m@130`).

> **Qué significa «mezcla» aquí.** La política de Spotify prohíbe solapar o mezclar pistas, y la API no permite
> cambiar tempo ni pitch. BatiDJ **elige, ordena y temporiza** las canciones y hace transiciones **sin solape**.
> El valor está en el planificador.

## Estado

**Fase 0 completada:** verificación de APIs, diseño y esqueleto del monorepo. Todavía no genera planes.

| Fase | Contenido                                                               | Estado    |
| ---- | ----------------------------------------------------------------------- | --------- |
| 0    | Verificación de APIs, arquitectura, esqueleto                           | ✅        |
| 1    | Parser, curva objetivo, planificador, catálogo sintético, `batidj plan` | Pendiente |
| 2    | Login con Spotify, candidatos reales, proveedores de BPM con caché      | Pendiente |
| 3    | Web: formulario, gráfica, reproducción y exportación a playlist         | Pendiente |
| 4    | Replanificación en vivo, overrides de BPM, pulido                       | Pendiente |
| 5    | (Opcional) Análisis local de BPM                                        | Pendiente |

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
