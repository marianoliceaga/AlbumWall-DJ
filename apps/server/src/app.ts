import { existsSync } from 'node:fs';
import fastifyStatic from '@fastify/static';
import { applyOverrides, generateSyntheticCatalog, type CandidateTrack } from '@batidj/core';
import {
  analyzeLocalFile,
  createSources,
  defaultOverridesPath,
  HttpError,
  OverrideStore,
  parseOverride,
  type CandidateRequest,
  type SourceFactory,
} from '@batidj/sources';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { z } from 'zod';
import { openLocalStream, resolveLocalTrack } from './local-stream';

export interface ServerOptions extends FastifyServerOptions {
  /** Folder served as the "local" catalog; without it that catalog is off. */
  musicDir?: string;
  sources?: SourceFactory;
  /** Built web app to serve at "/" (apps/web/dist). */
  webDist?: string;
  useCache?: boolean;
  /** Manual BPM corrections file (default `~/.config/batidj/overrides.json`). */
  overridesPath?: string;
}

/** Only requests addressed to the loopback interface are answered (guards against DNS rebinding). */
const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

const candidatesBody = z.object({
  catalogs: z.array(z.enum(['audius', 'local', 'synthetic'])).min(1),
  /** False returns the sources' own BPM (the web app applies corrections itself, so it can undo them). */
  applyOverrides: z.boolean().optional(),
  request: z.object({
    styles: z.array(z.string()),
    bpmWindows: z.array(z.object({ min: z.number(), max: z.number() })).optional(),
    allowHalfDouble: z.boolean(),
  }),
});

export function buildServer(options: ServerOptions = {}): FastifyInstance {
  const {
    musicDir,
    sources = createSources(),
    webDist,
    useCache = true,
    overridesPath = defaultOverridesPath(),
    ...fastifyOptions
  } = options;
  const app = Fastify(fastifyOptions);
  let storePromise: Promise<OverrideStore> | undefined;
  const overrides = () => (storePromise ??= OverrideStore.open(overridesPath));

  app.addHook('onRequest', async (request, reply) => {
    if (!LOCAL_HOST.test(request.headers.host ?? '')) {
      await reply.code(403).send({ error: 'AlbumWall-DJ solo atiende peticiones a 127.0.0.1.' });
    }
  });

  app.get('/health', async () => ({ status: 'ok' }));

  app.get('/api/config', async () => ({
    catalogs: ['audius', ...(musicDir ? ['local'] : []), 'synthetic'],
    musicDir: musicDir ?? null,
  }));

  app.post('/api/candidates', async (request, reply) => {
    const parsed = candidatesBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Petición no válida.' });
    const {
      catalogs,
      request: candidateRequest,
      applyOverrides: withOverrides = true,
    } = parsed.data;
    const tracks: CandidateTrack[] = [];
    const notes: string[] = [];
    try {
      for (const catalog of new Set(catalogs)) {
        if (catalog === 'synthetic') {
          tracks.push(...generateSyntheticCatalog({ seed: 1 }));
          notes.push('Catálogo sintético: 500 pistas de prueba, sin audio.');
          continue;
        }
        if (catalog === 'local' && !musicDir) {
          return reply
            .code(400)
            .send({ error: 'No hay carpeta de música: arranca el servidor con BATIDJ_MUSIC_DIR.' });
        }
        const provider =
          catalog === 'audius'
            ? await sources.audius({ useCache })
            : await sources.local(musicDir as string, { useCache });
        const result = await provider.fetchCandidates(candidateRequest as CandidateRequest);
        for (const track of result.tracks) {
          if (track.provider === 'local')
            track.streamUrl = `/api/local/stream?id=${encodeURIComponent(track.id)}`;
          tracks.push(track);
        }
        notes.push(...result.notes);
      }
    } catch (error) {
      if (error instanceof HttpError) {
        const detail = error.status === 0 ? 'sin conexión' : `HTTP ${error.status}`;
        return reply.code(502).send({ error: `No se pudo consultar Audius (${detail}).` });
      }
      if (error instanceof Error && error.message.startsWith('No se puede leer la carpeta')) {
        return reply.code(400).send({ error: error.message });
      }
      throw error;
    }
    return {
      tracks: withOverrides ? applyOverrides(tracks, (await overrides()).all()) : tracks,
      notes,
    };
  });

  app.get('/api/overrides', async () => (await overrides()).all());

  app.put('/api/overrides/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = (request.body ?? {}) as { bpm?: unknown; key?: unknown };
    const override = parseOverride(body.bpm, body.key);
    if (typeof override === 'string') return reply.code(400).send({ error: override });
    await (await overrides()).set(id, override);
    return { id, override };
  });

  app.delete('/api/overrides/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const removed = await (await overrides()).delete(id);
    return reply.code(removed ? 204 : 404).send();
  });

  /** Tempo and key of a local track from its audio; stored, so the local catalog uses them from now on. */
  app.post('/api/analyze/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const path = musicDir ? resolveLocalTrack(musicDir, id) : undefined;
    if (!path || !existsSync(path))
      return reply.code(404).send({ error: 'Pista local no encontrada.' });
    const { cache, analyze } = await sources.analysis();
    try {
      const result = await analyzeLocalFile(path, cache, analyze);
      await cache.flush();
      return { id, ...result };
    } catch {
      return reply.code(422).send({ error: 'No se pudo leer el audio de la pista.' });
    }
  });

  app.get('/api/local/stream', async (request, reply) => {
    const id = (request.query as { id?: string }).id ?? '';
    const path = musicDir ? resolveLocalTrack(musicDir, id) : undefined;
    if (!path || !existsSync(path))
      return reply.code(404).send({ error: 'Pista local no encontrada.' });
    const file = await openLocalStream(path, request.headers.range);
    reply.header('accept-ranges', 'bytes').header('content-type', file.type);
    if (file.status === 416)
      return reply.code(416).header('content-range', `bytes */${file.size}`).send();
    reply.header('content-length', String(file.length));
    if (file.status === 206) {
      reply.header('content-range', `bytes ${file.range.start}-${file.range.end}/${file.size}`);
    }
    return reply.code(file.status).send(file.stream);
  });

  if (webDist && existsSync(webDist)) {
    void app.register(fastifyStatic, { root: webDist });
  }

  return app;
}
