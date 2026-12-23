'use strict';
const { app, BrowserWindow, Tray, Menu, globalShortcut, clipboard, ipcMain: electronIpc, nativeImage, net, screen, session, shell } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const { Settings } = require('./settings');
const { StatDb } = require('./stats');
const { parseItem } = require('./parser');
const { BaseDb } = require('./bases');
const { defaultFilters, defaultSameBase, buildQuery } = require('./query');
const { TradeApi, tradeSiteQueryUrl } = require('./tradeApi');
const { priceCheck } = require('./pricecheck');
const { isSiteUrl, parseHttps, mayOpenExternally } = require('./urls');
const updater = require('./updater');
const win32 = require('./win');

const DATA_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const WIDTH = 480;
const LOG_MAX_BYTES = 1024 * 1024;

let settings;
let statDb = new StatDb([]);
let baseDb = new BaseDb([]);
let leagues = [];
let overlay = null;
let overlayReady = null; // resolves once the window's page can receive messages
let tray = null;
let busy = false;
let update = { state: 'checking', version: null };
// Requests go through Chromium's network stack so they carry the cookies from
// the in-app pathofexile.com sign-in window (see openSignIn). The app never
// sees the password; it only reuses the session the site gives that window.
const api = new TradeApi(
  (url, init) => net.fetch(url, { ...init, credentials: 'include' }),
  {
    userAgent: app.userAgentFallback,
    onTiming: (kind, ms, signedIn, waited) => {
      log('request', kind, `${ms} ms`, signedIn === null ? 'account unknown' : signedIn ? 'signed in' : 'anonymous', waited > 200 ? `(held ${waited} ms for rate limit)` : '');
      sendAccount();
    },
  },
);
const SITE = 'https://www.pathofexile.com';
let signInWindow = null;
let checkingAccount = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Small diagnostic log: %APPDATA%\poe2trader\poe2trader.log
// Never log clipboard text, window titles, cookies or account details: people
// paste this file into bug reports.
const logFile = () => path.join(app.getPath('userData'), 'poe2trader.log');
function log(...parts) {
  try {
    fs.appendFileSync(logFile(), `${new Date().toISOString()} ${parts.join(' ')}\n`);
  } catch { /* logging must never break the app */ }
}

function trimLog() {
  try { if (fs.statSync(logFile()).size > LOG_MAX_BYTES) fs.rmSync(logFile()); } catch { /* no log yet */ }
}

// The only way anything reaches the user's browser.
function openExternal(url) {
  if (mayOpenExternally(url)) shell.openExternal(url);
  else log('refused to open an unexpected address');
}

// ---------- trade data ----------

// A day-old copy is good enough, and any copy is better than nothing.
async function loadCached(name, fetchGroups) {
  const cacheFile = path.join(app.getPath('userData'), name);
  let cached = null;
  try { cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { /* no cache yet */ }
  if (cached && Date.now() - cached.savedAt < DATA_MAX_AGE_MS) return cached.groups;
  try {
    const groups = await fetchGroups();
    fs.writeFileSync(cacheFile, JSON.stringify({ savedAt: Date.now(), groups }));
    return groups;
  } catch (err) {
    if (cached) return cached.groups;
    throw err;
  }
}

async function loadStats() {
  statDb = new StatDb(await loadCached('stats-cache.json', () => api.stats()));
}

// Without the list, only the bases of magic items are unknown.
async function loadBases() {
  try {
    baseDb = new BaseDb(await loadCached('items-cache.json', () => api.items()));
  } catch (err) {
    log('could not load item bases:', err.message);
  }
}

async function loadLeagues() {
  leagues = await api.leagues();
  if (!settings.get().league || !leagues.includes(settings.get().league)) {
    if (leagues.length) settings.set({ league: leagues[0] });
  }
}

// ---------- overlay window ----------

function createOverlay() {
  overlay = new BrowserWindow({
    width: WIDTH,
    height: 760,
    show: false,
    frame: false,
    resizable: true,
    skipTaskbar: true,
    focusable: false, // see setKeyboard
    alwaysOnTop: true,
    backgroundColor: '#14110e',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  // This window only ever shows the app's own page.
  overlay.webContents.on('will-navigate', (e) => e.preventDefault());
  overlay.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  overlay.setAlwaysOnTop(true, 'screen-saver'); // above a windowed-fullscreen game
  overlayReady = overlay.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  overlay.on('close', (e) => {
    if (!app.isQuitting) { e.preventDefault(); hideOverlay(); }
  });
  // The user clicked another program. Windows is still switching at this point, and
  // changing this window now would leave the keyboard with neither of the two.
  overlay.on('blur', () => setTimeout(() => {
    if (!app.isQuitting && !overlay.isDestroyed() && !overlay.isFocused()) setKeyboard(false);
  }, 100));
  overlay.on('resized', saveLockedBounds);
}

// Where the window opens: its locked place, or else the edge of the screen away from
// the cursor. Item tooltips open towards the middle, so right next to the cursor it
// would cover the item's stats.
function overlayBounds() {
  const { windowLocked, windowBounds } = settings.get();
  if (windowLocked && windowBounds) {
    const area = screen.getDisplayMatching(windowBounds).workArea;
    const width = Math.min(windowBounds.width, area.width);
    const height = Math.min(windowBounds.height, area.height);
    // Pulled back on screen in case a monitor was removed or changed.
    return {
      x: Math.max(area.x, Math.min(windowBounds.x, area.x + area.width - width)),
      y: Math.max(area.y, Math.min(windowBounds.y, area.y + area.height - height)),
      width, height,
    };
  }
  const cursor = screen.getCursorScreenPoint();
  const area = screen.getDisplayNearestPoint(cursor).workArea;
  const cursorOnRight = cursor.x > area.x + area.width / 2;
  return {
    x: cursorOnRight ? area.x + 10 : area.x + area.width - WIDTH - 10,
    y: area.y + 40, width: WIDTH, height: Math.min(760, area.height - 80),
  };
}

// Shows the window without taking keyboard focus from the game, see setKeyboard.
function showOverlay() {
  overlay.setBounds(overlayBounds());
  overlay.showInactive();
  overlay.moveTop();
}

function hideOverlay() {
  setKeyboard(false);
  overlay.hide();
}

// The window cannot be activated, so clicking or dragging it leaves the keyboard with
// the game. Only typing needs the keyboard: the page asks for it when a number box or
// the settings are clicked, and it goes back to the previous program afterwards.
let keyboard = false;
function setKeyboard(on) {
  if (on === keyboard) return;
  keyboard = on;
  if (on) {
    win32.rememberForeground();
    overlay.setFocusable(true);
    overlay.setSkipTaskbar(true); // setFocusable(true) puts it in the taskbar
    overlay.focus();
  } else {
    // If the user has already moved on to another program, that one keeps the keyboard.
    if (!overlay.isFocused()) win32.rememberForeground();
    // This also activates whatever window is next in line, even the taskbar.
    overlay.setFocusable(false);
    win32.restoreForeground();
  }
}

function saveLockedBounds() {
  if (settings.get().windowLocked && overlay.isVisible()) settings.set({ windowBounds: overlay.getBounds() });
}

function overlayFocused() {
  return !!overlay && !overlay.isDestroyed() && overlay.isVisible() && overlay.isFocused();
}

function send(channel, payload) {
  if (overlay && !overlay.isDestroyed()) overlay.webContents.send(channel, payload);
}

// ---------- trade site sign-in ----------

function prepareSession() {
  // Neither the app's page nor the trade site needs camera, location, notifications etc.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, answer) => answer(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.on('will-download', (e) => e.preventDefault());
  // Cloudflare marks its cookies "Partitioned", which net.fetch cannot match to a
  // partition, so they would never be sent back. Dropping the attribute keeps them usable.
  session.defaultSession.webRequest.onHeadersReceived({ urls: ['https://*.pathofexile.com/*'] }, (details, next) => {
    const headers = details.responseHeaders || {};
    for (const name of Object.keys(headers)) {
      if (name.toLowerCase() === 'set-cookie') headers[name] = headers[name].map((c) => c.replace(/;\s*Partitioned/gi, ''));
    }
    next({ responseHeaders: headers });
  });
}

function accountState() {
  const state = api.signedIn === null ? (checkingAccount ? 'checking' : 'unknown') : api.signedIn ? 'in' : 'out';
  return { state, ms: api.lastMs || null };
}

function sendAccount() { send('account', accountState()); }

// One cheap search to learn whether the site treats us as signed in, and how fast it
// answers. The cookies outlive the app, so this also runs on every start.
async function checkAccount() {
  if (checkingAccount) return;
  checkingAccount = true;
  sendAccount();
  let error = null;
  try {
    await api.search(settings.get().league || 'Standard', {
      query: { status: { option: 'securable' }, type: 'Sapphire Ring', stats: [{ type: 'and', filters: [] }] }, sort: { price: 'asc' },
    });
  } catch (err) {
    error = err.message; // the answer may still have settled the question
  } finally {
    checkingAccount = false;
  }
  log('account check:', accountState().state, error || '');
  sendAccount();
}

function openSignIn() {
  hideOverlay(); // the overlay is always-on-top and would cover the sign-in page
  if (signInWindow) { signInWindow.focus(); return; }
  signInWindow = new BrowserWindow({
    width: 1000, height: 820, title: 'Sign in to pathofexile.com', autoHideMenuBar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  // Signing in through Steam, Epic etc. leaves pathofexile.com, so other sites are
  // allowed here, but only over https. There is no address bar, so the title
  // always shows which site is asking for a password.
  const contents = signInWindow.webContents;
  const httpsOnly = (e) => { if (!parseHttps(e.url)) e.preventDefault(); };
  contents.on('will-navigate', httpsOnly);
  contents.on('will-redirect', httpsOnly);
  contents.setWindowOpenHandler(({ url }) => { if (parseHttps(url)) signInWindow.loadURL(url); return { action: 'deny' }; });
  signInWindow.on('page-title-updated', (e) => e.preventDefault());
  signInWindow.loadURL(`${SITE}/login`);
  // Once the site moves on from its login page to an account page, sign-in is done.
  contents.on('did-navigate', (_e, url) => {
    const { hostname, pathname } = new URL(url);
    signInWindow.setTitle(`Sign in: ${hostname}`);
    if (isSiteUrl(url) && !pathname.startsWith('/login')) {
      setTimeout(() => { if (signInWindow) signInWindow.close(); }, 600);
    }
  });
  signInWindow.on('closed', async () => {
    signInWindow = null;
    log('sign-in window closed');
    if (app.isQuitting) return;
    await session.defaultSession.cookies.flushStore();
    api.resetAccount();
    checkAccount();
    showOverlay();
  });
}

async function signOut() {
  await session.defaultSession.clearStorageData({ origin: SITE });
  await session.defaultSession.clearStorageData({ origin: 'https://pathofexile.com' });
  api.resetAccount(false);
  log('signed out: cleared pathofexile.com cookies');
  sendAccount();
}

function openOnTradeSite(item, filters, sameBase) {
  const s = settings.get();
  const url = tradeSiteQueryUrl(s.league, buildQuery(item, filters, { status: s.status, sameBase }));
  log('open in browser', `${url.length} chars`);
  openExternal(url);
}

// ---------- item capture ----------

async function copyHoveredItem() {
  const s = settings.get();
  // While a number is being typed in the results window, the copy keystroke would
  // go to that window instead of the game, so give the game the keyboard back first.
  if (overlayFocused()) {
    setKeyboard(false);
    win32.focusGame();
    await sleep(80);
  }
  // Electron's clipboard calls return promises: every one must be awaited.
  const before = await clipboard.readText();
  const sentinel = `__poe2trader_${Date.now()}__`;
  await clipboard.writeText(sentinel);
  win32.sendCopy(s.advancedCopy);
  let text = null;
  for (let waited = 0; waited < 600; waited += 30) {
    await sleep(30);
    const now = await clipboard.readText();
    if (now !== sentinel) { text = now; break; }
  }
  if (s.restoreClipboard || text === null) await clipboard.writeText(before);
  log('copy', text === null ? 'timed out: game put nothing on the clipboard' : `got ${text.length} chars`);
  return text;
}

function presentItem(text, manual) {
  const item = parseItem(text, statDb, baseDb);
  log('parse', item ? `ok: ${item.rarity} ${item.itemClass}, ${item.mods.length} mods` : 'not an item');
  if (!item) {
    if (manual) {
      showOverlay();
      send('notice', 'The clipboard does not contain a Path of Exile 2 item. Hover an item in game and press Ctrl+C first.');
    }
    return;
  }
  const filters = defaultFilters(item, settings.get());
  if (settings.get().hotkeyAction === 'browser' && !manual) {
    // Fast path: hand the capped search to the official site in the user's own browser.
    openOnTradeSite(item, filters, defaultSameBase(item));
    return;
  }
  showOverlay();
  send('item', { item, filters, sameBase: defaultSameBase(item), settings: settings.get() });
}

async function checkClipboard() {
  try {
    presentItem(await clipboard.readText(), true);
  } catch (err) {
    log('clipboard check failed:', err.message);
  }
}

async function onHotkey() {
  log('hotkey pressed', busy ? '(ignored, busy)' : '', win32.isGameFocused() ? 'in game' : 'outside the game');
  if (busy) return;
  busy = true;
  try {
    const text = await copyHoveredItem();
    if (text) presentItem(text, false);
  } catch (err) {
    log('price check failed:', err.message);
  } finally {
    busy = false;
  }
}

// ---------- hotkeys ----------

// Opens the window with whatever it showed last, or hides it.
function onWindowHotkey() {
  if (overlay.isVisible()) hideOverlay();
  else showOverlay();
}

// Keyed by the setting that holds the accelerator.
const hotkeys = {
  hotkey: { run: onHotkey, registered: false, failLogged: false },
  windowHotkey: { run: onWindowHotkey, registered: false, failLogged: false },
};

function registerHotkey(name) {
  const entry = hotkeys[name];
  if (entry.registered) return;
  const accelerator = settings.get()[name];
  try {
    entry.registered = globalShortcut.register(accelerator, entry.run);
  } catch {
    entry.registered = false;
  }
  if (entry.registered || !entry.failLogged) log('register', name, accelerator, entry.registered ? 'ok' : 'FAILED (another program may own this key)');
  entry.failLogged = !entry.registered;
}

function unregisterHotkey(name) {
  const entry = hotkeys[name];
  if (!entry.registered) return;
  const accelerator = settings.get()[name];
  globalShortcut.unregister(accelerator);
  entry.registered = false;
  log('unregister', name, accelerator);
}

// With "only in game" on, the keys are claimed only while PoE2 or this app's own
// results window is focused, so they keep their normal meaning in every other program.
function syncHotkeys() {
  const wanted = !settings.get().onlyInGame || !win32.available() || win32.isGameFocused() || overlayFocused();
  for (const name of Object.keys(hotkeys)) {
    if (wanted) registerHotkey(name);
    else unregisterHotkey(name);
  }
}

function changeHotkey(name, accelerator) {
  const current = settings.get();
  if (accelerator === current[name]) return { ok: true };
  if (Object.keys(hotkeys).some((other) => current[other] === accelerator)) {
    return { ok: false, error: `"${accelerator}" is already used by the other hotkey.` };
  }
  unregisterHotkey(name);
  let ok = false;
  try { ok = globalShortcut.register(accelerator, hotkeys[name].run); } catch { ok = false; }
  if (!ok) {
    syncHotkeys();
    return { ok: false, error: `"${accelerator}" could not be registered. Another program may be using it.` };
  }
  globalShortcut.unregister(accelerator);
  settings.set({ [name]: accelerator });
  syncHotkeys();
  buildTray();
  return { ok: true };
}

// ---------- tray ----------

function trayIcon() {
  const size = 16;
  const buf = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const x = i % size;
    const y = Math.floor(i / size);
    const inside = Math.hypot(x - 7.5, y - 7.5) < 7;
    buf.set(inside ? [0x3a, 0xa8, 0xd8, 0xff] : [0, 0, 0, 0], i * 4); // BGRA gold disc
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

function buildTray() {
  if (!tray) tray = new Tray(trayIcon());
  tray.setToolTip(`PoE2 Trader — price check: ${settings.get().hotkey}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Price check hotkey: ${settings.get().hotkey}`, enabled: false },
    { label: `Open window (${settings.get().windowHotkey})`, click: () => showOverlay() },
    { label: 'Price check clipboard', click: () => checkClipboard() },
    { type: 'separator' },
    { label: 'Quit', click: () => { app.isQuitting = true; app.quit(); } },
  ]));
}

// ---------- updates ----------

// The exe the user downloaded and started; it unpacks the app elsewhere (build/launcher.nsi).
function portableExe() {
  const file = process.env.PORTABLE_EXECUTABLE_FILE;
  return app.isPackaged && file && path.isAbsolute(file) && /\.exe$/i.test(file) && fs.existsSync(file) ? file : null;
}

let updateFetch = null;
let updateFile = null;

function setUpdate(next) {
  update = { ...next, canInstall: !!(portableExe() && updateFile) };
  send('update', update);
}

// Once, at startup.
function prepareUpdater() {
  // Its own in-memory session: no pathofexile.com cookies, and every request,
  // redirects included, must match the updater's short list of addresses.
  const ses = session.fromPartition('updater', { cache: false });
  ses.setUserAgent('poe2trader-updater');
  ses.webRequest.onBeforeRequest((details, next) => next({ cancel: !updater.isUpdateUrl(details.url) }));
  updateFetch = (url, init) => ses.fetch(url, { ...init, credentials: 'omit' });

  const exe = portableExe();
  if (exe) {
    updater.removeQuietly(`${exe}.old`);
    // Later, so a previous version that is just exiting after an update is gone.
    setTimeout(() => {
      try { updater.removeOldVersions(path.dirname(process.execPath)); } catch (err) { log('cleanup failed:', err.code); }
    }, 15000);
  }
}

let checkingUpdate = false;

// Runs in the background on every start, and again when the user asks in the
// settings (manual). The app never waits for it. A check the user asked for
// installs what it finds, whatever the "install automatically" setting says.
async function checkUpdates(manual) {
  if (checkingUpdate || update.state === 'downloading' || update.state === 'ready') return;
  checkingUpdate = true;
  try {
    if (manual) setUpdate({ state: 'checking', version: null });
    const { file, ...result } = await updater.checkForUpdate(updateFetch, app.getVersion());
    updateFile = file || null;
    log('update check:', JSON.stringify(result));
    setUpdate(result);
  } finally {
    checkingUpdate = false;
  }
  if (update.state === 'available' && update.canInstall && (manual || settings.get().autoUpdate)) await installUpdate();
}

async function installUpdate() {
  const exe = portableExe();
  if (update.state !== 'available' || !exe || !updateFile) return;
  const { version } = update;
  try {
    let shown = -1;
    setUpdate({ state: 'downloading', version, percent: 0 });
    const newExe = await updater.download(updateFetch, updateFile, exe, (part) => {
      const percent = Math.floor(part * 100);
      if (percent !== shown) { shown = percent; setUpdate({ state: 'downloading', version, percent }); }
    });
    updater.swap(exe, newExe);
    log('update installed:', version);
    setUpdate({ state: 'ready', version });
  } catch (err) {
    log('update failed:', err.code || err.message);
    setUpdate({ state: 'failed', version, error: err.code || err.message });
  }
}

function restartIntoUpdate() {
  const exe = portableExe();
  if (update.state !== 'ready' || !exe) return;
  app.releaseSingleInstanceLock();
  const child = spawn(exe, [], { cwd: path.dirname(exe), detached: true, stdio: 'ignore' });
  child.once('error', (err) => {
    app.requestSingleInstanceLock();
    log('restart failed:', err.code);
    setUpdate({ state: 'failed', version: update.version, error: err.code });
  });
  child.once('spawn', () => { child.unref(); app.isQuitting = true; app.quit(); });
}

// ---------- IPC ----------

function registerIpc() {
  // Only the app's own page may call these, never the sign-in window.
  const ipcMain = {
    handle: (channel, fn) => electronIpc.handle(channel, (e, ...args) => {
      if (!overlay || e.senderFrame !== overlay.webContents.mainFrame) throw new Error('not allowed');
      return fn(e, ...args);
    }),
  };
  ipcMain.handle('get-state', () => ({ settings: settings.get(), leagues, nativeOk: win32.available(), account: accountState(), version: app.getVersion(), update }));
  ipcMain.handle('sign-in', () => openSignIn());
  ipcMain.handle('sign-out', () => signOut());
  ipcMain.handle('check-account', () => checkAccount());
  ipcMain.handle('set-settings', (_e, patch) => {
    const { hotkey, windowHotkey, ...rest } = patch || {};
    let result = { ok: true };
    if (hotkey) result = changeHotkey('hotkey', hotkey);
    else if (windowHotkey) result = changeHotkey('windowHotkey', windowHotkey);
    settings.set(rest);
    syncHotkeys();
    return { ...result, settings: settings.get() };
  });
  ipcMain.handle('bands', (_e, { item, pct }) => defaultFilters(item, { ...settings.get(), rangePct: pct, rangeMode: 'percent' }));
  let latestSearch = 0;
  ipcMain.handle('search', async (_e, { item, filters, auto, pct, sameBase, seq }) => {
    latestSearch = seq;
    try {
      const started = Date.now();
      const onProgress = (summary) => send('search-progress', { seq, ...summary });
      const result = await priceCheck(api, item, filters, Number.isFinite(pct) ? { ...settings.get(), rangePct: pct, rangeMode: 'percent' } : settings.get(), { auto, sameBase, onProgress, isCurrent: () => seq === latestSearch });
      log('search', `${result.total} matches, widened x${result.widened}, dropped ${result.dropped}${result.loose ? ', other bases' : ''}, ${Date.now() - started} ms`);
      return result;
    } catch (err) {
      return { error: err.message };
    }
  });
  ipcMain.handle('open-query', (_e, { item, filters, sameBase }) => openOnTradeSite(item, filters, sameBase));
  ipcMain.handle('check-clipboard', () => checkClipboard());
  ipcMain.handle('hide', () => hideOverlay());
  ipcMain.handle('want-keyboard', (_e, on) => setKeyboard(!!on));
  ipcMain.handle('set-locked', (_e, on) => settings.set(on ? { windowLocked: true, windowBounds: overlay.getBounds() } : { windowLocked: false }));
  ipcMain.handle('update-check', () => checkUpdates(true).catch((err) => log('update check failed:', err.message)));
  ipcMain.handle('update-install', () => installUpdate());
  ipcMain.handle('update-restart', () => restartIntoUpdate());
  ipcMain.handle('update-page', () => openExternal(updater.RELEASES_PAGE));
}

// ---------- startup ----------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showOverlay());
  app.whenReady().then(async () => {
    settings = new Settings(app.getPath('userData'));
    trimLog();
    log('--- started', app.getVersion(), 'native calls', win32.available() ? 'ok' : 'UNAVAILABLE');
    prepareSession();
    registerIpc();
    createOverlay();
    buildTray();
    setInterval(syncHotkeys, 300);
    syncHotkeys();
    prepareUpdater();
    checkUpdates(false).catch((err) => log('update check failed:', err.message));
    checkAccount(); // in the background; the window shows the result when it arrives

    let startupError = null;
    try {
      await Promise.all([loadStats(), loadBases(), loadLeagues()]);
    } catch (err) {
      startupError = `Could not load trade data: ${err.message}`;
    }
    await overlayReady;
    send('state-changed');

    // Developer smoke test: price check a text file and save a screenshot.
    const smokeItem = !app.isPackaged && process.env.POE2TRADER_SMOKE_ITEM;
    if (smokeItem) {
      presentItem(fs.readFileSync(smokeItem, 'utf8'), true);
      await sleep(Number(process.env.POE2TRADER_SMOKE_WAIT || 9000));
      const image = await overlay.webContents.capturePage();
      fs.writeFileSync(process.env.POE2TRADER_SMOKE_OUT, image.toPNG());
      app.isQuitting = true;
      app.quit();
      return;
    }

    showOverlay();
    if (startupError) send('notice', startupError);
  });
  app.on('will-quit', () => globalShortcut.unregisterAll());
  app.on('window-all-closed', () => { /* keep running in the tray */ });
}
