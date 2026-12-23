'use strict';
// Parses the text Path of Exile 2 puts on the clipboard for a hovered item
// (Ctrl+C, or Ctrl+Alt+C for the advanced form that includes tier ranges).

const { BaseDb } = require('./bases');

const CLASS_TO_CATEGORY = {
  Rings: 'accessory.ring', Amulets: 'accessory.amulet', Belts: 'accessory.belt',
  'Body Armours': 'armour.chest', Helmets: 'armour.helmet', Gloves: 'armour.gloves',
  Boots: 'armour.boots', Quivers: 'armour.quiver', Shields: 'armour.shield',
  Bucklers: 'armour.buckler', Foci: 'armour.focus',
  Claws: 'weapon.claw', Daggers: 'weapon.dagger', 'One Hand Swords': 'weapon.onesword',
  'One Hand Axes': 'weapon.oneaxe', 'One Hand Maces': 'weapon.onemace', Spears: 'weapon.spear',
  Flails: 'weapon.flail', 'Two Hand Swords': 'weapon.twosword', 'Two Hand Axes': 'weapon.twoaxe',
  'Two Hand Maces': 'weapon.twomace', Quarterstaves: 'weapon.warstaff', Talismans: 'weapon.talisman',
  Bows: 'weapon.bow', Crossbows: 'weapon.crossbow', Wands: 'weapon.wand', Sceptres: 'weapon.sceptre',
  Staves: 'weapon.staff', Traps: 'weapon.trap',
  Jewels: 'jewel', 'Life Flasks': 'flask.life', 'Mana Flasks': 'flask.mana', Charms: 'flask.charm',
  Waystones: 'map.waystone', Tablet: 'map.tablet', Relics: 'sanctum.relic',
};

const MOD_SUFFIX = /\s*\((implicit|rune|enchant|fractured|desecrated|crafted)\)\s*$/;
const TIER_RANGE = /\((-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)\)/g;
const PROPERTY_LINE = /^[^:]{1,40}:(\s|$)/;

// Lines above the mods that the trade site can filter on.
const NUMERIC_PROPERTIES = { Armour: 'ar', 'Evasion Rating': 'ev', Evasion: 'ev', 'Energy Shield': 'es', 'Runic Ward': 'ward', Quality: 'quality', 'Attacks per Second': 'aps' };
const DAMAGE_PROPERTIES = {
  'Physical Damage': 'physical', 'Elemental Damage': 'elemental', 'Fire Damage': 'elemental', 'Cold Damage': 'elemental',
  'Lightning Damage': 'elemental', 'Chaos Damage': 'chaos',
};

// "Armour: 1,171 (augmented)", "Elemental Damage: 83-104 (augmented), 32-48 (augmented)"
function readProperty(line, properties) {
  const colon = line.indexOf(':');
  const name = line.slice(0, colon);
  const rest = line.slice(colon + 1).replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
  if (Object.hasOwn(NUMERIC_PROPERTIES, name)) {
    const n = rest.match(/\d+(?:\.\d+)?/);
    if (n) properties[NUMERIC_PROPERTIES[name]] = Number(n[0]);
  } else if (Object.hasOwn(DAMAGE_PROPERTIES, name)) {
    const key = DAMAGE_PROPERTIES[name];
    // Average hit; an item can have a line per damage type.
    for (const [, lo, hi] of rest.matchAll(/(\d+)\s*[-\u2013]\s*(\d+)/g)) properties[key] = (properties[key] || 0) + (Number(lo) + Number(hi)) / 2;
  }
}

// On weapons every mod with a "(Local)" version is that version. On armour only the
// defences are: attack speed or accuracy on gloves applies to the whole character.
function localRule(category) {
  if (/^weapon\./.test(category || '')) return true;
  if (/^armour\./.test(category || '') && category !== 'armour.quiver') return (key) => /armour|evasion|energy shield|block/.test(key);
  return false;
}

function isItemText(text) {
  return typeof text === 'string' && /^\s*Item Class: /.test(text);
}

// baseDb (see bases.js) is only needed to recognise the base of magic items.
function parseItem(text, statDb, baseDb = new BaseDb()) {
  if (!isItemText(text)) return null;
  const sections = text.replace(/\r/g, '').trim().split(/\n-{4,}\n/).map((s) => s.split('\n').map((l) => l.trim()).filter(Boolean));
  const header = sections.shift() || [];

  const item = {
    itemClass: null, rarity: null, name: null, baseType: null, category: null,
    itemLevel: null, corrupted: false, unidentified: false, properties: {}, mods: [], unmatched: [],
  };
  const names = [];
  for (const line of header) {
    if (line.startsWith('Item Class: ')) item.itemClass = line.slice(12);
    else if (line.startsWith('Rarity: ')) item.rarity = line.slice(8);
    else names.push(line);
  }
  item.name = names[0] || null;
  item.category = CLASS_TO_CATEGORY[item.itemClass] || null;
  if (item.rarity === 'Rare' || item.rarity === 'Unique') item.baseType = baseDb.resolve(names[1], item.category);
  else if (item.rarity === 'Normal') item.baseType = baseDb.resolve(names[0], item.category);
  else if (item.rarity === 'Magic') item.baseType = baseDb.resolve(names[0], item.category, true);

  const preferLocal = localRule(item.category);
  const seen = new Set();

  for (const lines of sections) {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line === 'Corrupted') { item.corrupted = true; continue; }
      if (line === 'Unidentified') { item.unidentified = true; continue; }
      const ilvl = line.match(/^Item Level: (\d+)/);
      if (ilvl) { item.itemLevel = Number(ilvl[1]); continue; }
      if (line.startsWith('{')) continue; // advanced-copy mod header
      if (PROPERTY_LINE.test(line)) { readProperty(line, item.properties); continue; } // "Armour: 120", "Requirements:", "Note: ..."

      const parse = (raw) => {
        const suffix = raw.match(MOD_SUFFIX);
        const type = suffix ? suffix[1] : 'explicit';
        let body = raw.replace(MOD_SUFFIX, '');
        const ranges = [];
        body = body.replace(TIER_RANGE, (_, lo, hi) => { ranges.push([Number(lo), Number(hi)]); return ''; });
        body = body.replace(/\s+—\s+Unscalable Value$/, '').trim();
        let hit = statDb.match(body, type, { preferLocal });
        if (!hit && type !== 'explicit' && type !== 'implicit') hit = statDb.match(body, 'explicit', { preferLocal });
        if (!hit) return null;
        const mod = { raw: body, type: hit.type, id: hit.id, alts: hit.alts, text: hit.text, value: hit.value };
        if (ranges.length && ranges.length === hit.values.length) {
          const avg = (k) => ranges.reduce((a, r) => a + r[k], 0) / ranges.length;
          mod.tierMin = Math.min(avg(0), avg(1));
          mod.tierMax = Math.max(avg(0), avg(1));
        }
        return mod;
      };

      let mod = parse(line);
      if (!mod && i + 1 < lines.length) {
        // Some mods wrap over two lines on the item.
        mod = parse(`${line}\n${lines[i + 1]}`);
        if (mod) i++;
      }
      if (mod) {
        if (!seen.has(mod.id)) { seen.add(mod.id); item.mods.push(mod); }
      } else if (/\d/.test(line)) {
        item.unmatched.push(line);
      }
    }
  }
  return item;
}

module.exports = { parseItem, isItemText, CLASS_TO_CATEGORY };
