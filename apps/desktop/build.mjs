import { build } from 'esbuild';

/**
 * audio-decode loads one optional package per format on demand. Formats whose package is not
 * installed (APE, for one) stay out of the bundle; AlbumWall-DJ never asks for them.
 */
const optionalDecoders = {
  name: 'optional-decoders',
  setup(b) {
    b.onResolve({ filter: /^@audio\/decode-/ }, async (args) => {
      if (args.pluginData === 'retry') return undefined;
      const result = await b.resolve(args.path, {
        kind: args.kind,
        resolveDir: args.resolveDir,
        importer: args.importer,
        pluginData: 'retry',
      });
      return result.errors.length > 0 ? { path: args.path, external: true } : result;
    });
  },
};

// One ESM file for Electron's main process with every dependency inlined (Fastify, music-metadata,
// audio-decode and the workspace packages), so the packaged app needs no node_modules.
await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/main.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['electron'],
  plugins: [optionalDecoders],
  sourcemap: true,
  legalComments: 'linked',
  logLevel: 'info',
  // CommonJS dependencies (Fastify and friends) expect require, __filename and __dirname.
  banner: {
    js: [
      "import { createRequire as __createRequire } from 'node:module';",
      "import { fileURLToPath as __fileURLToPath } from 'node:url';",
      "import { dirname as __pathDirname } from 'node:path';",
      'const require = __createRequire(import.meta.url);',
      'const __filename = __fileURLToPath(import.meta.url);',
      'const __dirname = __pathDirname(__filename);',
    ].join('\n'),
  },
});
