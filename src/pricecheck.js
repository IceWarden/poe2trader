'use strict';
// The price-check pipeline: search with capped ranges, widen if too few
// listings match, then fetch the cheapest listings and pull out their rolls.

const { buildQuery, widenFilters, isStat, isBanded } = require('./query');
const { stripMarkup } = require('./stats');
const { tradeSiteUrl } = require('./tradeApi');

const WIDEST = 3; // widest band multiplier tried automatically
const TOTALS = [['ar', 'Armour'], ['ev', 'Evasion'], ['es', 'Energy Shield'], ['ward', 'Runic Ward'], ['pdps', 'Physical DPS'], ['edps', 'Elemental DPS'], ['dps', 'DPS']];
const NUMBER = /[+-]?\d+(?:\.\d+)?/g;

function summarizeListing(entry) {
  const item = entry.item || {};
  const listing = entry.listing || {};
  const stats = {};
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
      stats[mod.hash.replace(/^stat\./, '')] = {
        text,
        value: nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null,
        tier: mod.mods && mod.mods[0] ? mod.mods[0].tier : null,
      };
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
// auto: use the tight bands if minResults listings match, else the x3 bands, else
// accept listings that miss one ticked stat, and if there are still none, half of them.
// Magic items without any match are then also compared with other bases and rares. Totals and item
// level always apply. When auto is false the filters are searched exactly as given.
// isCurrent returns false once a newer check has replaced this one.
// onProgress is called once the search is settled, before listings are fetched.
async function priceCheck(api, item, filters, settings, { auto = true, sameBase = false, onProgress, isCurrent } = {}) {
  const statCount = filters.filter((f) => f.enabled && isStat(f)).length;
  const run = async (mult, drop, loose = false) => {
    const used = mult === 1 ? filters : widenFilters(item, filters, settings, mult);
    const search = await api.searchCached(settings.league, buildQuery(item, used, {
      status: settings.status, sameBase: sameBase && !loose, anyRarity: loose, minMatch: drop ? statCount - drop : null,
    }), isCurrent);
    return { search, used, mult, drop, loose, total: search.total || 0 };
  };
  const enough = (r) => r.total >= settings.minResults;
  const better = (a, b) => (b.total > a.total ? b : a);

  let pick;
  if (!auto || !filters.some(isBanded)) {
    pick = await run(1, 0);
  } else {
    const [tight, wide] = await Promise.all([run(1, 0), run(WIDEST, 0)]);
    pick = enough(tight) ? tight : better(tight, wide);
    if (!enough(pick) && statCount >= 3) pick = better(pick, await run(WIDEST, 1));
    const loose = item.rarity === 'Magic';
    if (!pick.total && (loose || statCount >= 4)) pick = better(pick, await run(WIDEST, Math.floor(statCount / 2), loose));
  }

  const summary = {
    total: pick.total,
    queryId: pick.search.id,
    url: tradeSiteUrl(settings.league, pick.search.id),
    widened: pick.mult,
    dropped: pick.drop,
    loose: pick.loose, // other bases and rares were included
    filters: pick.used,
  };
  if (onProgress) onProgress(summary);
  const raw = await api.fetchListings(pick.search.result || [], pick.search.id);
  return { ...summary, listings: raw.map(summarizeListing) };
}

module.exports = { priceCheck, summarizeListing };
