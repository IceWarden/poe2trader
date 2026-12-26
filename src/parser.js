'use strict';
// Parses the text Path of Exile 2 puts on the clipboard for a hovered item
// (Ctrl+C, or Ctrl+Alt+C for the advanced form that includes tier ranges).

const { BaseDb } = require('./bases');
const { average, withValues } = require('./stats');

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

// What kind of mod a line is. The game says so behind the line, "+18% to Fire Resistance
// (rune)", or in the advanced text above it, "{ Implicit Modifier — Chaos, Resistance }".
const MOD_SUFFIX = /\s*\((?:added )?(implicit|rune|enchant|fractured|desecrated|crafted)\)[ \t]*$/gm;
// The site's "explicit" stats include these. The others are stats of their own: a rune's
// fire resistance is never found by a search for explicit fire resistance.
const EXPLICIT_KINDS = new Set(['explicit', 'fractured', 'desecrated', 'crafted']);

// "{ Desecrated Prefix Modifier "Pulsing" (Tier: 2) — Life — 22% Increased }"
function readModHeader(line) {
  const kind = line.replace(/"[^"]*"/, '').split('—')[0];
  const found = [['implicit', /Implicit/], ['enchant', /Corrupt|Enchant/], ['fractured', /Fractured/], ['desecrated', /Desecrated/], ['crafted', /Crafted/]]
    .find(([, re]) => re.test(kind));
  const more = line.match(/—\s*(\d+)% Increased\s*\}$/);
  return { kind: found ? found[0] : 'explicit', increased: more ? Number(more[1]) : 0 };
}

const round2 = (n) => Math.round(n * 100) / 100;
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

// One entry per stat. An item can have the same stat from two mods (a life mod and a life
// and armour mod, say), and the site compares their sum.
function addUp(found) {
  const byId = new Map();
  for (const mod of found) {
    const first = byId.get(mod.hit.id);
    if (!first) { byId.set(mod.hit.id, { ...mod }); continue; }
    if (first.kind !== mod.kind) first.kind = 'explicit';
    first.values = first.values.map((v, i) => round2(v + mod.values[i]));
    first.tiers = first.tiers && mod.tiers && first.tiers.map((t, i) => round2(t + mod.tiers[i]));
  }
  return [...byId.values()].map(({ hit, kind, body, values, tiers }) => ({
    raw: values === hit.values ? body : withValues(hit, values),
    type: kind, id: hit.id, alts: hit.alts, text: hit.text, value: average(values),
    ...(tiers ? { tierMin: tiers[0], tierMax: tiers[1] } : {}),
  }));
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
  const found = [];
  let hasHeaders = false;

  sections.forEach((lines, section) => {
    let modHeader = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^(Twice )?Corrupted$/.test(line)) { item.corrupted = true; continue; }
      if (/^Unidentified( \(Tier \d+\))?$/.test(line)) { item.unidentified = true; continue; }
      const ilvl = line.match(/^Item Level: (\d+)/);
      if (ilvl) { item.itemLevel = Number(ilvl[1]); continue; }
      if (line.startsWith('{')) { modHeader = readModHeader(line); hasHeaders = true; continue; }
      if (PROPERTY_LINE.test(line) && line.search(MOD_SUFFIX) < 0) { readProperty(line, item.properties); continue; } // "Armour: 120", "Requirements:", "Note: ..."

      const parse = (raw) => {
        let kind = modHeader && modHeader.kind;
        let body = raw.replace(MOD_SUFFIX, (_, suffix) => { kind = suffix; return ''; });
        const ranges = [];
        body = body.replace(TIER_RANGE, (_, lo, hi) => { ranges.push([Number(lo), Number(hi)]); return ''; });
        const scalable = !/\s+—\s+Unscalable Value$/.test(body);
        body = body.replace(/\s+—\s+Unscalable Value$/, '').trim();
        const match = (type) => statDb.match(body, type, { preferLocal });
        const hit = kind && !EXPLICIT_KINDS.has(kind) ? match(kind) : match('explicit') || match(kind || 'implicit');
        if (!hit) return null;
        const mod = { hit, kind: kind || hit.type, marked: !!kind, section, body, values: hit.values, tiers: null };
        if (ranges.length && ranges.length === hit.values.length) {
          mod.tiers = [0, 1].map((k) => average(ranges.map((r) => r[k])) * hit.sign).sort((x, y) => x - y);
        }
        // Rolls are listed without the bonus their header mentions.
        if (modHeader && modHeader.increased && scalable) {
          const scale = (n) => (Number.isInteger(n) ? Math.trunc : round2)(round2(n * (1 + modHeader.increased / 100)));
          mod.values = mod.values.map(scale);
          mod.tiers = mod.tiers && mod.tiers.map(scale);
        }
        return mod;
      };

      let mod = parse(line);
      if (!mod && i + 1 < lines.length) {
        // Some mods wrap over two lines on the item.
        mod = parse(`${line}\n${lines[i + 1]}`);
        if (mod) i++;
      }
      if (mod) found.push(mod);
      else if (/\d/.test(line)) item.unmatched.push(line.replace(MOD_SUFFIX, ' ($1)'));
    }
  });

  // Text that marks neither: a section above the explicit mods holds the implicits.
  if (!hasHeaders && /^(weapon|armour|accessory)\./.test(item.category || '')) {
    const last = Math.max(...found.filter((m) => EXPLICIT_KINDS.has(m.kind)).map((m) => m.section));
    for (const mod of found) {
      const hit = !mod.marked && mod.section < last && statDb.match(mod.body, 'implicit', { preferLocal });
      if (hit) Object.assign(mod, { hit, kind: 'implicit', values: hit.values });
    }
  }
  item.mods = addUp(found);
  return item;
}

module.exports = { parseItem, isItemText, CLASS_TO_CATEGORY };
