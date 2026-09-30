import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildServer } from './app';

const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 8787);
const webDist = fileURLToPath(new URL('../../web/dist', import.meta.url));

const app = buildServer({
  logger: true,
  ...(process.env.BATIDJ_MUSIC_DIR ? { musicDir: process.env.BATIDJ_MUSIC_DIR } : {}),
  ...(existsSync(webDist) ? { webDist } : {}),
});

try {
  await app.listen({ host, port });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
