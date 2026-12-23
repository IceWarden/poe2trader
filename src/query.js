'use strict';
// Turns a parsed item into a trade search. The point of this tool: every stat
// gets a max as well as a min, so listings far better than your item are excluded.

const { normKey } = require('./stats');

function roundLike(value, n) {
  return Number.isInteger(value) ? Math.round(n) : Math.round(n * 10) / 10;
}

// Band around a roll. pct is the +/- percentage; mult widens it (1, 2, 3...).
// In 'tier' mode the band is the mod's own tier range when the item text had one.
function bandFor(mod, pct, mult = 1, mode = 'percent') {
  const v = mod.value;
  if (v == null) return { min: null, max: null };
  let lo;
  let hi;
  if (mode === 'tier' && mod.tierMin != null && mod.tierMax != null) {
    const pad = ((mod.tierMax - mod.tierMin) || Math.abs(v) * (pct / 100)) * (mult - 1);
    lo = mod.tierMin - pad;
    hi = mod.tierMax + pad;
  } else {
    const delta = Math.abs(v) * (pct / 100) * mult;
    lo = v - delta;
    hi = v + delta;
  }
  return { min: Math.min(roundLike(v, lo), v), max: Math.max(roundLike(v, hi), v) };
}

// ---------- totals (defences, damage per second, item level) ----------

// Filter ids that are not stats: "equipment.ar" is the trade site's equipment
// filter "ar", "type.ilvl" its item level filter.
const EQUIPMENT = 'equipment.';
const ITEM_LEVEL = 'type.ilvl';
const isStat = (f) => !f.id.startsWith(EQUIPMENT) && f.id !== ITEM_LEVEL;

const DEFENCES = [['ar', 'Total Armour'], ['ev', 'Total Evasion'], ['es', 'Total Energy Shield'], ['ward', 'Total Runic Ward']];
const DAMAGE = [['pdps', 'Total Physical DPS'], ['edps', 'Total Elemental DPS'], ['dps', 'Total DPS']];

const isCraftingBase = (item) => item.rarity === 'Normal' || item.rarity === 'Magic';
const isGear = (item) => /^(weapon|armour|accessory|jewel)/.test(item.category || '');

// The site compares defences and physical damage as if the item had at least 20%
// quality, and quality multiplies whatever the item already has.
function atMaxQuality(value, quality = 0) {
  return (value * (1 + Math.max(20, quality) / 100)) / (1 + quality / 100);
}

// { ar, ev, es, ward, pdps, edps, dps }, holding only what the item has.
function totals(item) {
  const p = item.properties || {};
  const out = {};
  for (const [key] of DEFENCES) if (p[key]) out[key] = Math.round(atMaxQuality(p[key], p.quality));
  if (p.aps) {
    const phys = atMaxQuality(p.physical || 0, p.quality) * p.aps;
    const elemental = (p.elemental || 0) * p.aps;
    const round = (n) => Math.round(n * 10) / 10;
    if (phys) out.pdps = round(phys);
    if (elemental) out.edps = round(elemental);
    const all = phys + elemental + (p.chaos || 0) * p.aps;
    if (all) out.dps = round(all);
  }
  return out;
}

function totalFilters(item, settings, mult) {
  const have = totals(item);
  const on = item.rarity !== 'Unique';
  const list = [];
  const add = (key, raw, enabled) => list.push({
    id: EQUIPMENT + key, text: raw, raw: `${raw}: ${have[key]}`, type: 'total', value: have[key], ...bandFor({ value: have[key] }, settings.rangePct, mult), enabled,
  });
  const hasDefence = DEFENCES.some(([key]) => have[key]);
  for (const [key, raw] of DEFENCES) {
    if (have[key]) add(key, raw, on);
    // Armour gear must not be compared with evasion or energy shield gear: other
    // attribute requirements, other buyers, other prices.
    else if (hasDefence && on && key !== 'ward') {
      list.push({ id: EQUIPMENT + key, text: raw, raw: `${raw}: none`, type: 'total', value: 0, min: null, max: 0, fixed: true, enabled: true });
    }
  }
  for (const [key, raw] of DAMAGE) {
    // A band around a small share of the damage would exclude nearly everything,
    // so only the total and the main damage type are ticked.
    if (have[key]) add(key, raw, on && (key === 'dps' || have[key] >= have.dps / 2));
  }
  return list;
}

const LOCAL_DEFENCE = /^#%? (?:to|increased) (?:(?:maximum|armour|evasion|rating|energy|shield|runic|ward|and),? ?)+$/;
const LOCAL_DAMAGE = /^(?:adds # to # (?:physical|fire|cold|lightning|chaos) damage|#% increased (?:physical damage|attack speed))$/;

// True for a mod whose effect is already in one of the totals. Searching it as
// well would demand the same total from the same mix of mods.
function isInTotals(item, mod, have) {
  const key = normKey(mod.text).replace(/ \(local\)$/, '');
  if (/^armour\./.test(item.category || '')) return DEFENCES.some(([k]) => have[k]) && LOCAL_DEFENCE.test(key);
  if (/^weapon\./.test(item.category || '')) return !!have.dps && LOCAL_DAMAGE.test(key);
  return false;
}

// ---------- filters ----------

function defaultFilters(item, settings, mult = 1) {
  const statsOnByDefault = item.rarity !== 'Unique';
  const have = totals(item);
  const filters = totalFilters(item, settings, mult);
  for (const mod of item.mods) {
    const band = bandFor(mod, settings.rangePct, mult, settings.rangeMode);
    filters.push({
      id: mod.id, alts: mod.alts, text: mod.text, raw: mod.raw, type: mod.type, value: mod.value,
      min: band.min, max: band.max,
      enabled: statsOnByDefault && mod.type !== 'implicit' && mod.type !== 'rune' && mod.type !== 'enchant' && !isInTotals(item, mod, have),
    });
  }
  // A higher item level is never worse, so this one has no max and does not
  // follow the range buttons. It decides the price of crafting bases.
  if (item.itemLevel && isGear(item)) {
    filters.push({
      id: ITEM_LEVEL, text: 'Item Level', raw: `Item Level: ${item.itemLevel}`, type: 'total', value: item.itemLevel,
      min: item.itemLevel, max: null, fixed: true, enabled: isCraftingBase(item),
    });
  }
  return filters;
}

const isBanded = (f) => f.enabled && !f.fixed && f.value != null;

function widenFilters(item, filters, settings, mult) {
  const byId = new Map(item.mods.map((m) => [m.id, m]));
  return filters.map((f) => (isBanded(f) ? { ...f, ...bandFor(byId.get(f.id) || f, settings.rangePct, mult, settings.rangeMode) } : f));
}

// White and blue items are bought for their base, so those start with "Same base" on.
function defaultSameBase(item) {
  return isCraftingBase(item) && !!item.category && !!item.baseType;
}

const RARITY = { Normal: 'normal', Magic: 'magic' };

// opts.minMatch relaxes the search to "at least this many of the ticked stats".
// opts.anyRarity compares a magic item with rares too.
function buildQuery(item, filters, opts = {}) {
  const query = { status: { option: opts.status || 'available' } };
  const typeFilters = {};
  const equipment = {};

  if (item.rarity === 'Unique' && item.name) {
    query.name = item.name;
    if (item.baseType) query.type = item.baseType;
    typeFilters.rarity = { option: 'unique' };
  } else if (item.category) {
    typeFilters.category = { option: item.category };
    typeFilters.rarity = { option: (!opts.anyRarity && RARITY[item.rarity]) || 'nonunique' };
    if (opts.sameBase && item.baseType) query.type = item.baseType;
  } else if (item.name) {
    query.type = item.baseType || item.name; // currency, gems and other stackables
  }

  const statFilters = [];
  const eitherOf = []; // stats the site lists under several ids with the same text
  for (const f of filters.filter((x) => x.enabled)) {
    const value = {};
    if (f.min != null && f.min !== '') value.min = Number(f.min);
    if (f.max != null && f.max !== '') value.max = Number(f.max);
    const hasValue = Object.keys(value).length > 0;
    if (!isStat(f)) {
      if (!hasValue) continue;
      if (f.id === ITEM_LEVEL) typeFilters.ilvl = value;
      else equipment[f.id.slice(EQUIPMENT.length)] = value;
      continue;
    }
    const entries = [f.id, ...(f.alts || [])].map((id) => (hasValue ? { id, value } : { id }));
    if (entries.length > 1) eitherOf.push(entries);
    else statFilters.push(entries[0]);
  }
  // An item only ever has one of the ids, so counting them all together is safe.
  query.stats = opts.minMatch && opts.minMatch < statFilters.length + eitherOf.length
    ? [{ type: 'count', value: { min: opts.minMatch }, filters: [...statFilters, ...eitherOf.flat()] }]
    : [{ type: 'and', filters: statFilters }, ...eitherOf.map((entries) => ({ type: 'count', value: { min: 1 }, filters: entries }))];
  query.filters = {};
  if (Object.keys(typeFilters).length) query.filters.type_filters = { filters: typeFilters };
  if (Object.keys(equipment).length) query.filters.equipment_filters = { filters: equipment };
  if (!Object.keys(query.filters).length) delete query.filters;
  return { query, sort: { price: 'asc' } };
}

module.exports = { bandFor, defaultFilters, defaultSameBase, widenFilters, buildQuery, totals, isStat, isBanded };
