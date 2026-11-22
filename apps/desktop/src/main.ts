import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, Menu, shell, type MenuItemConstructorOptions } from 'electron';
import { dataLocation, dataPaths } from './paths';
import { startServer, type RunningServer } from './server';
import { loadSettings, resolveMusicDir, saveSettings, type DesktopSettings } from './settings';

const location = dataLocation(process.env, app.getPath('userData'));
const paths = dataPaths(location.dir);
// Keep Chromium's profile with the rest of the data (beside the .exe when portable).
app.setPath('userData', paths.browser);

/** The built web app: next to the bundle in development, in resources/ once packaged. */
const webDist = app.isPackaged
  ? join(process.resourcesPath, 'web')
  : fileURLToPath(new URL('../../web/dist', import.meta.url));

let server: RunningServer | undefined;
let window: BrowserWindow | undefined;
let settings: DesktopSettings = {};

function fail(title: string, error: unknown): void {
  dialog.showErrorBox(title, error instanceof Error ? error.message : String(error));
}

async function restartServer(): Promise<void> {
  const previous = server;
  await previous?.close();
  const musicDir = resolveMusicDir(settings, app.getPath('music'));
  server = await startServer({
    dataDir: location.dir,
    webDist,
    ...(musicDir ? { musicDir } : {}),
    ...(previous ? { port: previous.port } : {}),
  });
}

async function chooseMusicFolder(): Promise<void> {
  const result = await dialog.showOpenDialog({
    title: 'Elige tu carpeta de música',
    ...(settings.musicDir ? { defaultPath: settings.musicDir } : {}),
    properties: ['openDirectory'],
  });
  const chosen = result.filePaths[0];
  if (result.canceled || !chosen) return;
  settings = { ...settings, musicDir: chosen };
  try {
    await saveSettings(paths.settings, settings);
    await restartServer();
    await window?.loadURL(server?.url ?? 'about:blank');
  } catch (error) {
    fail('No se pudo cambiar la carpeta de música', error);
  }
}

/** Asks the page to save or open a session (the page holds the session; see App.tsx). */
function sendMenuAction(action: 'save-session' | 'open-session'): void {
  // Run as a user gesture, so that the page may open its file chooser.
  void window?.webContents.executeJavaScript(
    `window.dispatchEvent(new CustomEvent('albumwall:menu', { detail: ${JSON.stringify(action)} }))`,
    true,
  );
}

function buildMenu(): Menu {
  const template: MenuItemConstructorOptions[] = [
    {
      label: 'Archivo',
      submenu: [
        {
          label: 'Abrir sesión…',
          accelerator: 'CmdOrCtrl+O',
          click: () => sendMenuAction('open-session'),
        },
        {
          label: 'Guardar sesión…',
          accelerator: 'CmdOrCtrl+S',
          click: () => sendMenuAction('save-session'),
        },
        { type: 'separator' },
        {
          label: 'Elegir carpeta de música…',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: () => void chooseMusicFolder(),
        },
        { label: 'Abrir carpeta de datos', click: () => void shell.openPath(location.dir) },
        { type: 'separator' },
        { role: 'quit', label: 'Salir' },
      ],
    },
    {
      label: 'Ver',
      submenu: [
        { role: 'reload', label: 'Recargar' },
        { type: 'separator' },
        { role: 'resetZoom', label: 'Tamaño normal' },
        { role: 'zoomIn', label: 'Ampliar' },
        { role: 'zoomOut', label: 'Reducir' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: 'Pantalla completa' },
      ],
    },
    {
      label: 'Ayuda',
      submenu: [
        {
          label: 'Acerca de AlbumWall-DJ',
          click: () =>
            void dialog.showMessageBox({
              type: 'info',
              title: 'Acerca de AlbumWall-DJ',
              message: `AlbumWall-DJ ${app.getVersion()}`,
              detail: [
                'Sesiones automáticas por estilos, BPM y tramos de tiempo.',
                `Carpeta de música: ${resolveMusicDir(settings, app.getPath('music')) ?? 'ninguna (solo Audius)'}`,
                `Datos: ${location.dir}${location.portable ? ' (portátil)' : ''}`,
              ].join('\n'),
            }),
        },
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

function isAppUrl(url: string): boolean {
  return server !== undefined && url.startsWith(server.url);
}

async function createWindow(): Promise<void> {
  window = new BrowserWindow({
    width: 1280,
    height: 900,
    minWidth: 380,
    title: 'AlbumWall-DJ',
    backgroundColor: '#f7f7f5',
    show: false,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // The player's clock drives every transition: keep it running when the window is hidden.
      backgroundThrottling: false,
    },
  });
  // Downloads (recordings of the master, exported sessions) ask where to save, starting in Music.
  window.webContents.session.on('will-download', (_event, item) => {
    const name = item.getFilename();
    const ext = name.toLowerCase().split('.').pop();
    item.setSaveDialogOptions({
      title: ext === 'wav' ? 'Guardar grabación' : ext === 'json' ? 'Guardar sesión' : 'Guardar',
      defaultPath: join(app.getPath('music'), name),
      ...(ext === 'wav' ? { filters: [{ name: 'Audio WAV', extensions: ['wav'] }] } : {}),
      ...(ext === 'json'
        ? { filters: [{ name: 'Sesión de AlbumWall-DJ', extensions: ['json'] }] }
        : {}),
    });
  });
  // Links to Audius and the like open in the user's browser; the window only shows AlbumWall-DJ.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url)) event.preventDefault();
  });
  window.once('ready-to-show', () => window?.show());
  window.on('closed', () => (window = undefined));
  await window.loadURL(server?.url ?? 'about:blank');
}

async function start(): Promise<void> {
  await mkdir(location.dir, { recursive: true });
  settings = await loadSettings(paths.settings);
  if (!existsSync(webDist)) throw new Error(`Falta la interfaz web en «${webDist}».`);
  await restartServer();
  Menu.setApplicationMenu(buildMenu());
  await createWindow();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => void server?.close());
  app
    .whenReady()
    .then(start)
    .catch((error: unknown) => {
      fail('AlbumWall-DJ no pudo arrancar', error);
      app.quit();
    });
}
