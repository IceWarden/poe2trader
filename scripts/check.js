'use strict';
// Command-line price check, without the overlay:
//   node scripts/check.js path/to/item.txt ["League Name"]
const fs = require('fs');
const { StatDb } = require('../src/stats');
const { parseItem } = require('../src/parser');
const { BaseDb } = require('../src/bases');
const { defaultFilters, defaultSameBase } = require('../src/query');
const { TradeApi } = require('../src/tradeApi');
const { priceCheck } = require('../src/pricecheck');
const { DEFAULTS } = require('../src/settings');

(async () => {
  const file = process.argv[2];
  if (!file) { console.error('usage: node scripts/check.js item.txt [league]'); process.exit(1); }
  const api = new TradeApi();
  const [stats, items] = await Promise.all([api.stats(), api.items()]);
  const db = new StatDb(stats);
  const league = process.argv[3] || (await api.leagues())[0];
  const settings = { ...DEFAULTS, league };
  const item = parseItem(fs.readFileSync(file, 'utf8'), db, new BaseDb(items));
  if (!item) { console.error('Not a Path of Exile 2 item.'); process.exit(1); }
  const filters = defaultFilters(item, settings);
  console.log(`${item.name} (${item.rarity} ${item.itemClass}) in ${league}`);
  if (item.unmatched.length) console.log('  not searchable:', item.unmatched.join(' | '));
  const result = await priceCheck(api, item, filters, settings, { sameBase: defaultSameBase(item) });
  for (const f of result.filters) {
    console.log(`  [${f.enabled ? 'x' : ' '}] ${f.raw}  ->  ${f.min ?? ''}..${f.max ?? ''}  (${f.id})`);
  }
  console.log(`${result.total} listings match (ranges widened x${result.widened}, stats dropped: ${result.dropped}, other bases and rares: ${result.loose}). ${result.url}`);
  for (const l of result.listings) {
    const rolls = result.filters.filter((f) => f.enabled && l.stats[f.id]).map((f) => l.stats[f.id].text).join('; ');
    console.log(`  ${l.price ? `${l.price.amount} ${l.price.currency}` : 'no price'}  |  ${rolls}`);
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
