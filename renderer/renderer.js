'use strict';
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};

const state = { item: null, filters: [], settings: null, leagues: [], pct: 10, url: null, searchSeq: 0 };

// ---------- price check view ----------

function showNotice(text) {
  $('notice').textContent = text || '';
  $('notice').hidden = !text;
}

function fmt(n) {
  return n == null ? '' : String(Math.round(n * 10) / 10);
}

function renderRangeButtons() {
  const box = $('range-buttons');
  box.replaceChildren();
  const options = [...new Set([5, 10, 20, 30, state.settings.rangePct])].sort((a, b) => a - b);
  for (const pct of options) {
    const b = el('button', pct === state.pct ? 'on' : '', `±${pct}%`);
    b.addEventListener('click', async () => {
      state.pct = pct;
      const bands = await window.api.bands({ item: state.item, pct });
      const byId = new Map(bands.map((f) => [f.id, f]));
      state.filters = state.filters.map((f) => (f.fixed ? f : { ...f, min: byId.get(f.id).min, max: byId.get(f.id).max }));
      renderRangeButtons();
      renderMods();
      runSearch(true, pct); // widens like the first search, so every range can find something
    });
    box.append(b);
  }
}

function renderMods() {
  const box = $('mods');
  box.replaceChildren();
  if (!state.filters.length) {
    box.append(el('div', 'muted', 'No searchable stats on this item; searching by name.'));
    return;
  }
  const head = el('div', 'mod mod-head');
  head.append(el('span'), el('span', null, 'Stat'), el('span', null, 'min'), el('span', null, 'max'));
  box.append(head);
  state.filters.forEach((f, i) => {
    const row = el('div', `mod${f.enabled ? '' : ' off'}`);
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = f.enabled;
    cb.addEventListener('change', () => { state.filters[i].enabled = cb.checked; row.classList.toggle('off', !cb.checked); searchSoon(); });
    const text = el('div', 'mod-text', f.raw);
    if (f.type !== 'explicit' && f.type !== 'total') text.append(el('span', 'mod-tag', f.type));
    const num = (key) => {
      const input = el('input');
      input.type = 'number';
      input.step = 'any';
      input.value = f[key] == null ? '' : f[key];
      input.disabled = f.value == null;
      input.addEventListener('input', () => { state.filters[i][key] = input.value === '' ? null : Number(input.value); });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { input.blur(); runSearch(false); } });
      return input;
    };
    row.append(cb, text, num('min'), num('max'));
    box.append(row);
  });
}

function age(iso) {
  if (!iso) return '';
  const mins = Math.max(0, (Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 60) return `${Math.round(mins)}m ago`;
  if (mins < 60 * 48) return `${Math.round(mins / 60)}h ago`;
  return `${Math.round(mins / 1440)}d ago`;
}

function renderResults(result) {
  const box = $('results');
  box.replaceChildren();
  const active = state.filters.filter((f) => f.enabled);
  for (const l of result.listings) {
    const card = el('div', 'listing');
    const top = el('div', 'listing-top');
    top.append(el('div', 'listing-name', l.name || '(unnamed)'));
    top.append(el('div', 'price', l.price ? `${fmt(l.price.amount)} ${l.price.currency}` : 'no price'));
    card.append(top);
    const stats = el('div', 'listing-stats');
    for (const f of active) {
      const s = [f.id, ...(f.alts || [])].map((id) => l.stats[id]).find(Boolean);
      if (!s) continue;
      // "30% reduced" is -30 in a search, but 30 in the listing's text.
      const mine = f.value < 0 && /\b(reduced|less)\b/.test(s.text) ? -f.value : f.value;
      const cls = s.value == null || mine == null || s.value === mine ? '' : s.value > mine ? 'up' : 'down';
      stats.append(el('div', cls, s.text));
    }
    if (stats.childNodes.length) card.append(stats);
    const meta = [l.itemLevel ? `ilvl ${l.itemLevel}` : null, l.corrupted ? 'corrupted' : null, l.seller, age(l.indexed)].filter(Boolean);
    card.append(el('div', 'listing-meta', meta.join(' · ')));
    box.append(card);
  }
}

// Shows the match count and any widening as soon as the search settles;
// the listings themselves arrive a few seconds later.
function applySummary(result, loading) {
  state.url = result.url;
  if (result.widened > 1 && result.filters !== state.filters) {
    state.filters = result.filters;
    renderMods();
  }
  const shown = result.listings ? result.listings.length : Math.min(10, result.total);
  let status = result.total === 0
    ? 'No listings match. Untick a stat or a total, or pick a wider range.'
    : `${result.total} listing${result.total === 1 ? '' : 's'} match; ${loading ? 'loading' : 'showing'} the ${shown} cheapest${loading ? '…' : '.'}`;
  if (result.widened > 1) status += ` Ranges were widened ×${result.widened} to find enough.`;
  $('status').textContent = status;
}

// After ticking or unticking something, so the listings always match the ticks. Waits a
// moment because several boxes are often clicked in a row and the site limits searches.
let searchTimer = null;
function searchSoon() {
  state.searchSeq++; // a late answer for the previous ticks would undo this one
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => runSearch(false), 600);
}

// pct: the range button's percentage, when it is not the default from the settings.
async function runSearch(auto, pct) {
  clearTimeout(searchTimer);
  if (!state.item) return;
  const seq = ++state.searchSeq;
  $('btn-search').disabled = true;
  $('status').textContent = 'Searching…';
  $('results').replaceChildren();
  const result = await window.api.search({
    item: state.item, filters: state.filters, auto, pct, sameBase: $('same-base').checked, seq,
  });
  if (seq !== state.searchSeq) return; // a newer search replaced this one
  $('btn-search').disabled = false;
  if (result.error) {
    $('status').textContent = result.error;
    return;
  }
  applySummary(result, false);
  renderResults(result);
}

function showItem({ item, filters, sameBase, settings }) {
  clearTimeout(searchTimer);
  state.searchSeq++; // an answer for the previous item must not show up under this one
  $('btn-search').disabled = false;
  state.item = item;
  state.filters = filters;
  state.settings = settings;
  state.pct = settings.rangePct;
  state.url = null;
  showNotice('');
  showView('check');
  $('welcome').hidden = true;
  $('check').hidden = false;
  $('item-name').textContent = item.name || 'Unknown item';
  $('item-sub').textContent = [item.rarity, item.baseType && item.baseType !== item.name ? item.baseType : item.itemClass,
    item.itemLevel ? `ilvl ${item.itemLevel}` : null, settings.league].filter(Boolean).join(' · ');
  $('same-base').checked = sameBase;
  $('same-base-wrap').hidden = !(item.baseType && item.category && item.rarity !== 'Unique');
  $('unmatched').textContent = item.unmatched.length ? `Not searchable: ${item.unmatched.join(' | ')}` : '';
  renderRangeButtons();
  renderMods();
  if (item.unidentified) {
    $('status').textContent = 'This item is unidentified, so there are no stats to compare.';
    $('results').replaceChildren();
    return;
  }
  runSearch(true);
}

// ---------- settings view ----------

function showView(name) {
  $('view-check').hidden = name !== 'check';
  $('view-settings').hidden = name !== 'settings';
}

function settingsMessage(text, ok) {
  $('settings-msg').textContent = text || '';
  $('settings-msg').hidden = !text;
  $('settings-msg').classList.toggle('ok', !!ok);
}

// The button that changes each hotkey setting.
const HOTKEY_BUTTONS = { hotkey: 'hotkey-btn', windowHotkey: 'window-hotkey-btn' };

function renderHotkeys() {
  $('welcome-hotkey').textContent = state.settings.hotkey;
  $('welcome-window-hotkey').textContent = state.settings.windowHotkey;
  for (const [name, id] of Object.entries(HOTKEY_BUTTONS)) $(id).textContent = state.settings[name];
}

async function loadState() {
  const s = await window.api.getState();
  state.settings = s.settings;
  state.leagues = s.leagues;
  renderHotkeys();
  renderLock();
  $('only-in-game').checked = s.settings.onlyInGame;
  $('hotkey-action').value = s.settings.hotkeyAction;
  $('status-opt').value = s.settings.status;
  $('range-pct').value = s.settings.rangePct;
  $('min-results').value = s.settings.minResults;
  $('restore-clipboard').checked = s.settings.restoreClipboard;
  $('advanced-copy').checked = s.settings.advancedCopy;
  $('auto-update').checked = s.settings.autoUpdate;
  state.version = s.version;
  renderUpdate(s.update);
  renderAccount(s.account);
  const league = $('league');
  league.replaceChildren();
  for (const id of s.leagues.length ? s.leagues : [s.settings.league].filter(Boolean)) {
    const opt = el('option', null, id);
    opt.value = id;
    league.append(opt);
  }
  if (s.settings.league) league.value = s.settings.league;
  if (!s.nativeOk) showNotice('The hotkey cannot press Ctrl+C for you on this system. Use Ctrl+C in game, then "Price check the clipboard".');
}

// The bar under the title for a new version, and the status line in the settings.
function renderUpdate(u) {
  const name = `Version ${u.version}`;
  const page = ['Open download page', () => window.api.openUpdatePage()];
  const bar = {
    available: [`${name} is available.`, ...(u.canInstall ? ['Update now', () => window.api.installUpdate()] : page)],
    downloading: [`Downloading version ${u.version}: ${u.percent}%`],
    ready: [`${name} is installed and starts next time.`, 'Restart now', () => window.api.restartIntoUpdate()],
    failed: [`${name} could not be installed (${u.error}).`, ...page],
  }[u.state];
  $('update').hidden = !bar;
  if (bar) {
    $('update-text').textContent = bar[0];
    $('update-btn').hidden = !bar[1];
    $('update-btn').textContent = bar[1] || '';
    $('update-btn').onclick = bar[2] || null;
  }
  const status = {
    checking: 'checking for updates',
    current: 'up to date',
    error: `could not check for updates (${u.error})`,
    downloading: `downloading version ${u.version}: ${u.percent}%`,
    ready: `version ${u.version} is installed, restart to use it`,
  }[u.state] || `version ${u.version} is available`;
  $('version').textContent = `PoE2 Trader ${state.version}: ${status}.`;
  // Nothing more to find once a new version is downloading or waiting for a restart.
  $('btn-check-update').disabled = ['checking', 'downloading', 'ready'].includes(u.state);
}

// One account button in the settings, repeated on the start screen unless signed in.
function renderAccount({ state: account, ms }) {
  const [text, label, action] = {
    checking: ['Checking whether you are signed in.', 'Checking…', null],
    in: ['Signed in.', 'Sign out', () => window.api.signOut()],
    out: ['Not signed in.', 'Sign in', () => window.api.signIn()],
    unknown: ['Could not check whether you are signed in.', 'Check again', () => window.api.checkAccount()],
  }[account];
  for (const id of ['btn-account', 'welcome-account-btn']) {
    $(id).textContent = label;
    $(id).disabled = !action;
    $(id).onclick = action;
  }
  $('account-status').textContent = text + (ms ? ` Last request took ${(ms / 1000).toFixed(1)} s.` : '');
  $('welcome-account-text').textContent = account === 'out' ? 'You are not signed in to the trade site.' : text;
  $('welcome-account').hidden = account !== 'out' && account !== 'unknown';
}

function renderLock() {
  const locked = state.settings.windowLocked;
  document.body.classList.toggle('locked', locked);
  $('btn-lock').textContent = locked ? '\u{1F512}' : '\u{1F513}';
  $('btn-lock').title = locked ? 'Locked: always opens here. Click to unlock.' : 'Unlocked: opens away from the item. Drag the window where you want it, then click to lock it there.';
}

async function save(patch) {
  const res = await window.api.setSettings(patch);
  state.settings = res.settings;
  renderHotkeys();
  return res;
}

// Turns a key press into an Electron accelerator string such as "Ctrl+Shift+D".
const NAMED_KEYS = {
  Space: 'Space', Tab: 'Tab', Backquote: '`', Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End',
  PageUp: 'PageUp', PageDown: 'PageDown', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
  Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\',
};
function acceleratorFrom(e) {
  let key = null;
  let needsModifier = true;
  if (/^F([1-9]|1\d|2[0-4])$/.test(e.code)) { key = e.code; needsModifier = false; }
  else if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (/^Numpad\d$/.test(e.code)) { key = `num${e.code.slice(6)}`; needsModifier = false; }
  else if (NAMED_KEYS[e.code]) { key = NAMED_KEYS[e.code]; needsModifier = !['Insert', 'Home', 'End', 'PageUp', 'PageDown'].includes(key); }
  if (!key) return { error: 'That key cannot be used as a hotkey.' };
  const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean);
  if (needsModifier && !mods.length) return { error: 'Combine that key with Ctrl, Alt or Shift so it does not block normal typing.' };
  return { accelerator: [...mods, key].join('+') };
}

let recording = null; // the hotkey setting waiting for a key press
function stopRecording() {
  recording = null;
  for (const id of Object.values(HOTKEY_BUTTONS)) $(id).classList.remove('recording');
  renderHotkeys();
}

function wireSettings() {
  for (const [name, id] of Object.entries(HOTKEY_BUTTONS)) {
    $(id).addEventListener('click', () => {
      stopRecording(); // in case the other button was still waiting
      recording = name;
      settingsMessage('');
      $(id).classList.add('recording');
      $(id).textContent = 'Press a key…';
    });
  }
  window.addEventListener('keydown', async (e) => {
    if (recording) {
      e.preventDefault();
      e.stopPropagation();
      if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
      if (e.key === 'Escape') { stopRecording(); return; }
      const { accelerator, error } = acceleratorFrom(e);
      if (error) { settingsMessage(error); return; }
      const res = await save({ [recording]: accelerator });
      stopRecording();
      settingsMessage(res.ok ? `Hotkey set to ${accelerator}.` : res.error, res.ok);
      return;
    }
    if (e.key === 'Escape') window.api.hide();
  }, true);

  $('hotkey-action').addEventListener('change', (e) => save({ hotkeyAction: e.target.value }));
  $('only-in-game').addEventListener('change', (e) => save({ onlyInGame: e.target.checked }));
  $('league').addEventListener('change', (e) => save({ league: e.target.value }));
  $('status-opt').addEventListener('change', (e) => save({ status: e.target.value }));
  $('restore-clipboard').addEventListener('change', (e) => save({ restoreClipboard: e.target.checked }));
  $('advanced-copy').addEventListener('change', (e) => save({ advancedCopy: e.target.checked, rangeMode: e.target.checked ? 'tier' : 'percent' }));
  $('auto-update').addEventListener('change', (e) => save({ autoUpdate: e.target.checked }));
  $('btn-check-update').addEventListener('click', () => {
    $('btn-check-update').disabled = true; // renderUpdate() enables it again with the result
    window.api.checkUpdate();
  });
  const numeric = (id, key, lo, hi) => $(id).addEventListener('change', (e) => {
    const n = Math.min(hi, Math.max(lo, Number(e.target.value) || lo));
    e.target.value = n;
    save({ [key]: n });
  });
  numeric('range-pct', 'rangePct', 0, 100);
  numeric('min-results', 'minResults', 1, 100);
}

// ---------- wiring ----------

$('btn-close').addEventListener('click', () => window.api.hide());
$('btn-lock').addEventListener('click', async () => {
  state.settings = await window.api.setLocked(!state.settings.windowLocked);
  renderLock();
});
function closeSettings() {
  stopRecording();
  showView('check');
  window.api.wantKeyboard(false);
}
$('btn-settings').addEventListener('click', () => {
  if (!$('view-settings').hidden) { closeSettings(); return; }
  settingsMessage('');
  showView('settings');
  window.api.wantKeyboard(true);
});
$('btn-settings-done').addEventListener('click', closeSettings);
// The window leaves the keyboard with the game except while something is typed here.
const needsKeyboard = (node) => !!node && !!node.closest && !!node.closest('#view-settings, #mods input[type=number]');
window.addEventListener('pointerdown', (e) => {
  if (needsKeyboard(e.target)) { window.api.wantKeyboard(true); return; }
  if (document.activeElement && document.activeElement.matches('input[type=number]')) document.activeElement.blur();
});
$('mods').addEventListener('focusout', (e) => {
  if (e.target.matches('input[type=number]') && document.hasFocus() && !needsKeyboard(e.relatedTarget)) window.api.wantKeyboard(false);
});
$('btn-clipboard').addEventListener('click', () => window.api.checkClipboard());
$('btn-search').addEventListener('click', () => runSearch(false));
$('same-base').addEventListener('change', searchSoon);
// Opens the current ticked stats and ranges on the official site straight away,
// without waiting for this window's own (slower) search.
$('btn-open').addEventListener('click', () => {
  if (state.item) window.api.openQuery({ item: state.item, filters: state.filters, sameBase: $('same-base').checked });
});

window.api.onItem(showItem);
window.api.onSearchProgress((p) => { if (p.seq === state.searchSeq) applySummary(p, true); });
window.api.onNotice((text) => { showView('check'); showNotice(text); });
window.api.onUpdate(renderUpdate);
window.api.onAccount(renderAccount);
window.api.onStateChanged(loadState);
wireSettings();
loadState();
