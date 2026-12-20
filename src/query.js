'use strict';
// Turns a parsed item into a trade search. The point of this tool: every stat
// gets a max as well as a min, so listings far better than your item are excluded.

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

function defaultFilters(item, settings, mult = 1) {
  const statsOnByDefault = item.rarity !== 'Unique';
  return item.mods.map((mod) => {
    const band = bandFor(mod, settings.rangePct, mult, settings.rangeMode);
    return {
      id: mod.id, text: mod.text, raw: mod.raw, type: mod.type, value: mod.value,
      min: band.min, max: band.max,
      enabled: statsOnByDefault && mod.type !== 'implicit' && mod.type !== 'rune' && mod.type !== 'enchant',
    };
  });
}

function widenFilters(item, filters, settings, mult) {
  const byId = new Map(item.mods.map((m) => [m.id, m]));
  return filters.map((f) => {
    const mod = byId.get(f.id);
    if (!mod || !f.enabled) return f;
    return { ...f, ...bandFor(mod, settings.rangePct, mult, settings.rangeMode) };
  });
}

function buildQuery(item, filters, opts = {}) {
  const query = { status: { option: opts.status || 'available' } };
  const typeFilters = {};

  if (item.rarity === 'Unique' && item.name) {
    query.name = item.name;
    if (item.baseType) query.type = item.baseType;
  } else if (item.category) {
    typeFilters.category = { option: item.category };
    typeFilters.rarity = { option: 'nonunique' };
    if (opts.sameBase && item.baseType) query.type = item.baseType;
  } else if (item.name) {
    query.type = item.baseType || item.name; // currency, gems and other stackables
  }

  const statFilters = filters.filter((f) => f.enabled).map((f) => {
    const value = {};
    if (f.min != null && f.min !== '') value.min = Number(f.min);
    if (f.max != null && f.max !== '') value.max = Number(f.max);
    return Object.keys(value).length ? { id: f.id, value } : { id: f.id };
  });
  // minMatch relaxes the search to "at least this many of the ticked stats".
  query.stats = opts.minMatch && opts.minMatch < statFilters.length
    ? [{ type: 'count', value: { min: opts.minMatch }, filters: statFilters }]
    : [{ type: 'and', filters: statFilters }];
  if (Object.keys(typeFilters).length) query.filters = { type_filters: { filters: typeFilters } };
  return { query, sort: { price: 'asc' } };
}

module.exports = { bandFor, defaultFilters, widenFilters, buildQuery };
