'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  hotkey: 'F4',
  windowHotkey: 'Shift+F4', // opens the window without a price check
  hotkeyAction: 'overlay', // 'overlay' (results in this app) | 'browser' (open the search on the trade site)
  league: null, // filled with the current league on first run
  rangePct: 10, // +/- percent around each roll
  rangeMode: 'percent', // 'percent' | 'tier' (tier needs advancedCopy)
  minResults: 8, // widen the ranges until this many listings match
  status: 'available', // trade-site listing status option
  onlyInGame: true, // hotkeys are only active while PoE2 is the focused window
  restoreClipboard: true,
  advancedCopy: false, // send Ctrl+Alt+C to get tier ranges in the item text
  windowLocked: false, // open at windowBounds every time instead of next to the item
  windowBounds: null, // { x, y, width, height }, saved while locked
  autoUpdate: true, // install new releases by itself; off = only say there is one
};

const bool = (v) => typeof v === 'boolean';
const text = (v) => typeof v === 'string' && v.length > 0 && v.length <= 100;
const between = (lo, hi) => (v) => Number.isFinite(v) && v >= lo && v <= hi;
const oneOf = (...options) => (v) => options.includes(v);
const VALID = {
  hotkey: text,
  windowHotkey: text,
  hotkeyAction: oneOf('overlay', 'browser'),
  league: (v) => v === null || text(v),
  rangePct: between(0, 100),
  rangeMode: oneOf('percent', 'tier'),
  minResults: between(1, 100),
  status: oneOf('available', 'securable', 'onlineleague', 'online', 'any'),
  onlyInGame: bool,
  restoreClipboard: bool,
  advancedCopy: bool,
  windowLocked: bool,
  windowBounds: (v) => v === null || (typeof v === 'object' && ['x', 'y', 'width', 'height'].every((k) => Number.isInteger(v[k])) && v.width > 0 && v.height > 0),
  autoUpdate: bool,
};

// Keeps only known settings with acceptable values.
function clean(patch) {
  return Object.fromEntries(Object.entries(patch || {}).filter(([key, v]) => Object.hasOwn(VALID, key) && VALID[key](v)));
}

class Settings {
  constructor(dir) {
    this.file = path.join(dir, 'settings.json');
    this.values = { ...DEFAULTS };
    try {
      Object.assign(this.values, clean(JSON.parse(fs.readFileSync(this.file, 'utf8'))));
    } catch { /* first run */ }
  }

  get() { return { ...this.values }; }

  set(patch) {
    Object.assign(this.values, clean(patch));
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.values, null, 2));
    return this.get();
  }
}

module.exports = { Settings, DEFAULTS };
