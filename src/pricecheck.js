'use strict';
// The price-check pipeline: search with capped ranges, widen if too few
// listings match, then fetch the cheapest listings and pull out their rolls.

const { buildQuery, widenFilters } = require('./query');
const { stripMarkup } = require('./stats');
const { tradeSiteUrl } = require('./tradeApi');

const WIDEST = 3; // widest band multiplier tried automatically
const NUMBER = /[+-]?\d+(?:\.\d+)?/g;

function summarizeListing(entry) {
  const item = entry.item || {};
  const listing = entry.listing || {};
  const stats = {};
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

// Every trade-site request takes about 4 seconds on the server side, so the
// tight search and the widest search run at the same time instead of in turn.
// auto: use the tight bands if minResults listings match, else the x3 bands,
// else accept listings that miss one ticked stat. When auto is false the
// filters are searched exactly as given.
// onProgress is called once the search is settled, before listings are fetched.
async function priceCheck(api, item, filters, settings, { auto = true, sameBase = false, onProgress } = {}) {
  const enabledCount = filters.filter((f) => f.enabled).length;
  const run = async (mult, drop) => {
    const used = mult === 1 ? filters : widenFilters(item, filters, settings, mult);
    const minMatch = drop ? enabledCount - drop : null;
    const search = await api.search(settings.league, buildQuery(item, used, { status: settings.status, sameBase, minMatch }));
    return { search, used, mult, drop, total: search.total || 0 };
  };
  const enough = (r) => r.total >= settings.minResults;

  let pick;
  if (!auto || !enabledCount) {
    pick = await run(1, 0);
  } else {
    const [tight, wide] = await Promise.all([run(1, 0), run(WIDEST, 0)]);
    if (enough(tight)) pick = tight;
    else if (enough(wide) || enabledCount < 3) pick = wide.total > tight.total ? wide : tight;
    else {
      const relaxed = await run(WIDEST, 1);
      pick = relaxed.total > wide.total ? relaxed : wide.total > tight.total ? wide : tight;
    }
  }

  const summary = {
    total: pick.total,
    queryId: pick.search.id,
    url: tradeSiteUrl(settings.league, pick.search.id),
    widened: pick.mult,
    dropped: pick.drop,
    filters: pick.used,
  };
  if (onProgress) onProgress(summary);
  const raw = await api.fetchListings(pick.search.result || [], pick.search.id);
  return { ...summary, listings: raw.map(summarizeListing) };
}

module.exports = { priceCheck, summarizeListing };
