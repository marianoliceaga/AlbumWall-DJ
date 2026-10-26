import type { AddressInfo } from 'node:net';
import { buildServer } from '@batidj/server/app';
import { createSources } from '@batidj/sources';
import { dataPaths } from './paths';

/**
 * Port tried first. A fixed port keeps the page's origin, and with it what the page remembers in
 * the browser (like «Cuadrar golpes»), from one launch to the next.
 */
export const PREFERRED_PORT = 47821;

export interface RunningServer {
  url: string;
  port: number;
  close(): Promise<void>;
}

export interface ServerSetup {
  dataDir: string;
  /** Built web app (apps/web/dist). */
  webDist: string;
  musicDir?: string;
  /** Port to try first (default PREFERRED_PORT); a free one is used if it is taken. */
  port?: number;
}

/** The same server as `pnpm start`, inside the app, on the loopback interface only. */
export async function startServer(setup: ServerSetup): Promise<RunningServer> {
  const paths = dataPaths(setup.dataDir);
  const build = () =>
    buildServer({
      webDist: setup.webDist,
      sources: createSources(paths.cache),
      overridesPath: paths.overrides,
      ...(setup.musicDir ? { musicDir: setup.musicDir } : {}),
    });
  let app = build();
  try {
    await app.listen({ host: '127.0.0.1', port: setup.port ?? PREFERRED_PORT });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    await app.close();
    app = build();
    await app.listen({ host: '127.0.0.1', port: 0 });
  }
  const { port } = app.server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/`, port, close: () => app.close() };
}
