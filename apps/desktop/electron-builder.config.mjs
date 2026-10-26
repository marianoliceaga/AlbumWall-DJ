/**
 * Windows x64 portable build: one .exe that unpacks itself to a temporary folder on each run and
 * keeps BatiDJ's data in «BatiDJ-datos» next to it.
 * @type {import('electron-builder').Configuration}
 */
export default {
  appId: 'io.batidj.app',
  productName: 'BatiDJ',
  directories: { output: 'release', buildResources: 'build' },
  // Everything the main process needs is in the esbuild bundle: no node_modules.
  files: ['package.json', 'dist/main.mjs', 'dist/main.mjs.LEGAL.txt'],
  extraResources: [{ from: '../web/dist', to: 'web' }],
  asar: true,
  // No auto-update: a portable .exe is replaced by hand.
  publish: null,
  npmRebuild: false,
  electronLanguages: ['es', 'en-US'],
  win: {
    target: [{ target: 'portable', arch: ['x64'] }],
    icon: 'build/icon.png',
    // Editing the .exe's icon and version info needs Windows (or Wine); elsewhere it is skipped.
    signAndEditExecutable: process.platform === 'win32',
  },
  portable: {
    artifactName: 'BatiDJ-${version}-portable-x64.${ext}',
    requestExecutionLevel: 'user',
  },
};
