'use strict';
// The price-check pipeline: search with capped ranges, widen if too few
// listings match, then fetch the cheapest listings and pull out their rolls.

const { buildQuery, widenFilters, isBanded } = require('./query');
const { stripMarkup, average } = require('./stats');
const { tradeSiteUrl } = require('./tradeApi');

const WIDEST = 3; // widest band multiplier tried automatically
const TOTALS = [['ar', 'Armour'], ['ev', 'Evasion'], ['es', 'Energy Shield'], ['ward', 'Runic Ward'], ['pdps', 'Physical DPS'], ['edps', 'Elemental DPS'], ['dps', 'DPS']];
const NUMBER = /[+-]?\d+(?:\.\d+)?/g;

function summarizeListing(entry) {
  const item = entry.item || {};
  const listing = entry.listing || {};
  const stats = {};
  const add = (id, s) => {
    const other = stats[id];
    stats[id] = other ? { ...other, text: `${other.text}, ${s.text}`, value: other.value == null || s.value == null ? null : other.value + s.value } : s;
  };
  for (const [key, label] of TOTALS) {
    const value = item.extended && item.extended[key];
    if (value) stats[`equipment.${key}`] = { text: `${label}: ${Math.round(value * 10) / 10}`, value };
  }
  for (const key of Object.keys(item)) {
    if (!key.endsWith('Mods') || !Array.isArray(item[key])) continue;
    for (const mod of item[key]) {
      if (!mod || typeof mod !== 'object' || !mod.hash) continue;
      const text = stripMarkup(mod.description || '');
      const nums = (text.match(NUMBER) || []).map(Number);
      const id = mod.hash.replace(/^stat\./, '');
      const stat = { text, value: average(nums), tier: mod.mods && mod.mods[0] ? mod.mods[0].tier : null };
      add(id, stat);
      // A search for an explicit stat also finds these, and compares their sum.
      const explicit = id.replace(/^(fractured|desecrated|crafted)\./, 'explicit.');
      if (explicit !== id) add(explicit, stat);
    }
  }
  return {
    id: entry.id,
    name: [item.name, item.typeLine].filter(Boolean).join(' '),
    itemLevel: item.ilvl ?? null,
    corrupted: !!item.corrupted,
    price: listing.price ? { amount: listing.price.amount, currency: listing.price.currency } : null,
    seller: listing.account ? listing.account.name : null,
    indexed: listing.indexed || null,
    stats,
  };
}

// Every trade-site request takes a while on the server side, so the tight search and
// the widest search run at the same time instead of in turn.
// auto: use the tight bands if minResults listings match, else the x3 bands. Ticked stats
// and the base always apply. When auto is false the filters are searched exactly as given.
// isCurrent returns false once a newer check has replaced this one.
// onProgress is called once the search is settled, before listings are fetched.
async function priceCheck(api, item, filters, settings, { auto = true, sameBase = false, onProgress, isCurrent } = {}) {
  const run = async (mult) => {
    const used = mult === 1 ? filters : widenFilters(item, filters, settings, mult);
    const search = await api.searchCached(settings.league, buildQuery(item, used, {
      status: settings.status, sameBase,
    }), isCurrent);
    return { search, used, mult, total: search.total || 0 };
  };

  let pick;
  if (!auto || !filters.some(isBanded)) {
    pick = await run(1);
  } else {
    const [tight, wide] = await Promise.all([run(1), run(WIDEST)]);
    pick = tight.total >= settings.minResults || tight.total >= wide.total ? tight : wide;
  }

  const summary = {
    total: pick.total,
    queryId: pick.search.id,
    url: tradeSiteUrl(settings.league, pick.search.id),
    widened: pick.mult,
    filters: pick.used,
  };
  if (onProgress) onProgress(summary);
  const raw = await api.fetchListings(pick.search.result || [], pick.search.id);
  return { ...summary, listings: raw.map(summarizeListing) };
}

module.exports = { priceCheck, summarizeListing };
