'use strict';
// Parses the text Path of Exile 2 puts on the clipboard for a hovered item
// (Ctrl+C, or Ctrl+Alt+C for the advanced form that includes tier ranges).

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

function isItemText(text) {
  return typeof text === 'string' && /^\s*Item Class: /.test(text);
}

function parseItem(text, statDb) {
  if (!isItemText(text)) return null;
  const sections = text.replace(/\r/g, '').trim().split(/\n-{4,}\n/).map((s) => s.split('\n').map((l) => l.trim()).filter(Boolean));
  const header = sections.shift() || [];

  const item = {
    itemClass: null, rarity: null, name: null, baseType: null, category: null,
    itemLevel: null, corrupted: false, unidentified: false, mods: [], unmatched: [],
  };
  const names = [];
  for (const line of header) {
    if (line.startsWith('Item Class: ')) item.itemClass = line.slice(12);
    else if (line.startsWith('Rarity: ')) item.rarity = line.slice(8);
    else names.push(line);
  }
  item.name = names[0] || null;
  if (item.rarity === 'Rare' || item.rarity === 'Unique') item.baseType = names[1] || null;
  else if (item.rarity === 'Normal') item.baseType = names[0] || null;
  item.category = CLASS_TO_CATEGORY[item.itemClass] || null;

  const preferLocal = !!item.category && /^(weapon|armour)\./.test(item.category);
  const seen = new Set();

  for (const lines of sections) {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line === 'Corrupted') { item.corrupted = true; continue; }
      if (line === 'Unidentified') { item.unidentified = true; continue; }
      const ilvl = line.match(/^Item Level: (\d+)/);
      if (ilvl) { item.itemLevel = Number(ilvl[1]); continue; }
      if (line.startsWith('{')) continue; // advanced-copy mod header
      if (PROPERTY_LINE.test(line)) continue; // "Armour: 120", "Requirements:", "Note: ..."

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
        const mod = { raw: body, type: hit.type, id: hit.id, text: hit.text, value: hit.value };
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
