const { app, BrowserWindow, ipcMain, net, protocol, shell, Menu } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createCatalog } = require('./catalog.js');

const ROOT = path.join(__dirname, '..', '..', 'dist-app');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

if (!app.requestSingleInstanceLock()) app.quit();

// Map pictures, fetched here so the page itself never talks to the internet. Electron keeps them in its disk cache.
const TILES = {
  day: (z, x, y) => `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2018_3857/default/g/${z}/${y}/${x}.jpg`,
  night: (z, x, y) => `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Black_Marble/default/2016-01-01/GoogleMapsCompatible_Level8/${z}/${y}/${x}.png`,
};
async function mapTile(pathname) {
  const m = pathname.match(/^\/tiles\/(day|night)\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})$/);
  if (!m) return new Response(null, { status: 404 });
  try {
    const r = await net.fetch(TILES[m[1]](+m[2], +m[3], +m[4]), { headers: { 'User-Agent': 'OrbitViewer/1.0' }, signal: AbortSignal.timeout(20000) });
    return r.ok ? new Response(r.body, { headers: { 'Content-Type': r.headers.get('content-type') ?? 'image/jpeg' } }) : new Response(null, { status: 502 });
  } catch { return new Response(null, { status: 504 }); }
}

let win;
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());

app.whenReady().then(() => {
  protocol.handle('app', (req) => {
    const { pathname } = new URL(req.url);
    if (pathname.startsWith('/tiles/')) return mapTile(pathname);
    const file = path.normalize(path.join(ROOT, decodeURIComponent(pathname)));
    if (!file.startsWith(ROOT + path.sep)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });

  const catalog = createCatalog({
    dir: app.getPath('userData'),
    fetch: (url, opts) => net.fetch(url, opts),
    // Development only: point at a local stand-in server.
    base: app.isPackaged ? undefined : process.env.ORBIT_DATA_BASE,
  });
  ipcMain.handle('catalog:cached', () => catalog.cached());
  ipcMain.handle('catalog:load', () => catalog.load());
  ipcMain.handle('catalog:details', (_e, id) => catalog.details(id));

  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 980, minHeight: 620,
    backgroundColor: '#05070b', title: 'Orbit Viewer', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') win.setFullScreen(!win.isFullScreen());
    if (input.key === 'F12' && !app.isPackaged) win.webContents.toggleDevTools();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadURL('app://orbit/index.html');
});
