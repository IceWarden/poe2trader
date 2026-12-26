'use strict';
const test = require('node:test');
const assert = require('node:assert');

const { StatDb } = require('../src/stats');
const { BaseDb } = require('../src/bases');
const { parseItem } = require('../src/parser');
const { defaultFilters, defaultSameBase, widenFilters, buildQuery, totals } = require('../src/query');
const { priceCheck } = require('../src/pricecheck');
const { TradeApi } = require('../src/tradeApi');

const texts = {
  life: '# to maximum Life', lres: '#% to Lightning Resistance', fres: '#% to Fire Resistance', cres: '#% to Cold Resistance',
  armour_local: '# to Armour (Local)', pct_armour_local: '#% increased Armour (Local)', armour: '# to Armour',
  as_local: '#% increased Attack Speed (Local)', as: '#% increased Attack Speed',
  acc_local: '# to Accuracy Rating (Local)', acc: '# to Accuracy Rating',
  stat_587431675: '#% increased Critical Hit Chance', stat_2375316951: '#% increased Critical Hit Chance',
  phys: 'Adds # to # Physical Damage', pct_phys: '#% increased Physical Damage', mana: 'Grants # Life per Enemy Hit',
  attr: '# to all Attributes', attr2: '# to all Attributes',
};
const db = new StatDb([{ id: 'explicit', entries: Object.entries(texts).map(([id, text]) => ({ id: `explicit.${id}`, text, type: 'explicit' })) }]);
const bases = new BaseDb([
  { id: 'accessory', entries: [{ type: 'Gold Ring' }, { type: 'Ring' }] },
  { id: 'armour', entries: [{ type: 'Ornate Mitts' }] },
  { id: 'jewel', entries: [{ type: 'Ruby' }] },
]);
const settings = { rangePct: 10, rangeMode: 'percent', status: 'available', minResults: 8, league: 'L' };
const item = (cls, rarity, names, ...lines) => parseItem(`Item Class: ${cls}\nRarity: ${rarity}\n${names}\n--------\n${lines.join('\n--------\n')}`, db, bases);
const byId = (filters) => Object.fromEntries(filters.map((f) => [f.id, f]));

test('gloves are compared by total armour, without evasion or energy shield gear', () => {
  const gloves = item('Gloves', 'Rare', 'Grim Grasp\nOrnate Mitts', 'Quality: +7% (augmented)\nArmour: 801 (augmented)', 'Item Level: 77', '+50 to Armour\n18% increased Armour\n+83 to maximum Life');
  assert.equal(totals(gloves).ar, 898); // the site's own figure for this listing was 899
  const f = byId(defaultFilters(gloves, settings));
  assert.equal(f['explicit.armour_local'].enabled, false); // already in the total
  assert.equal(f['explicit.pct_armour_local'].enabled, false);
  assert.equal(f['explicit.life'].enabled, true);
  const { query } = buildQuery(gloves, Object.values(f));
  assert.deepEqual(query.filters.equipment_filters.filters, { ar: { min: 808, max: 988 }, ev: { max: 0 }, es: { max: 0 } });
  assert.equal(query.filters.type_filters.filters.ilvl, undefined); // shown, but off for rares
  const wide = byId(widenFilters(gloves, Object.values(f), settings, 3));
  assert.deepEqual([wide['equipment.ar'].min, wide['equipment.es'].max], [629, 0]);
});

test('large and hybrid defences are read', () => {
  const chest = item('Body Armours', 'Rare', 'A\nB', 'Quality: +20% (augmented)\nArmour: 1,171 (augmented)\nEnergy Shield: 81', '+83 to maximum Life');
  assert.deepEqual(totals(chest), { ar: 1171, es: 81 });
});

test('weapons are compared by damage per second', () => {
  const spear = item('Spears', 'Rare', 'Hate Edge\nFlying Spear',
    'Physical Damage: 62-108 (augmented)\nElemental Damage: 83-104 (augmented), 32-48 (augmented)\nCritical Hit Chance: 5.00%\nAttacks per Second: 1.55', 'Adds 15 to 29 Physical Damage\n6% increased Attack Speed\n20% increased Critical Hit Chance');
  assert.deepEqual(totals(spear), { pdps: 158.1, edps: 206.9, dps: 365 }); // site: 158.1, 206.93, 365.03
  const f = byId(defaultFilters(spear, settings));
  assert.deepEqual(['pdps', 'edps', 'dps'].map((k) => f[`equipment.${k}`].enabled), [false, true, true]);
  assert.equal(f['explicit.phys'].enabled, false);
  assert.equal(f['explicit.as_local'].enabled, false);
  assert.equal(f['explicit.stat_2375316951'].enabled, true); // the only crit stat weapons have
});

test('attack speed, accuracy and crit on other gear are the global stats', () => {
  for (const cls of ['Gloves', 'Quivers', 'Rings']) {
    const ids = item(cls, 'Rare', 'A\nB', '6% increased Attack Speed\n+79 to Accuracy Rating\n20% increased Critical Hit Chance').mods.map((m) => m.id);
    assert.deepEqual(ids, ['explicit.as', 'explicit.acc', 'explicit.stat_587431675'], cls);
  }
});

test('a stat listed under two ids is searched as either', () => {
  const ring = item('Rings', 'Rare', 'A\nB', '+10 to all Attributes\n+50 to maximum Life');
  const { stats } = buildQuery(ring, defaultFilters(ring, settings)).query;
  assert.deepEqual(stats[1].value, { min: 1 });
  assert.deepEqual(stats[1].filters.map((f) => f.id), ['explicit.attr', 'explicit.attr2']);
});

test('white and blue items are searched by base, own rarity and item level', () => {
  const white = item('Rings', 'Normal', 'Superior Gold Ring', 'Item Level: 80');
  assert.equal(white.baseType, 'Gold Ring');
  const q = buildQuery(white, defaultFilters(white, settings), { sameBase: defaultSameBase(white) }).query;
  assert.equal(q.type, 'Gold Ring');
  assert.deepEqual(q.filters.type_filters.filters, { category: { option: 'accessory.ring' }, rarity: { option: 'normal' }, ilvl: { min: 80 } });
  const blue = item('Rings', 'Magic', 'Healthy Gold Ring of the Fox', 'Item Level: 30', '+20 to maximum Life');
  assert.equal(blue.baseType, 'Gold Ring');
  assert.equal(defaultSameBase(blue), true);
  assert.equal(item('Rings', 'Magic', 'Healthy Unheard Ringlet', 'Item Level: 30').baseType, null);
});

test('uniques only match uniques', () => {
  const ring = item('Rings', 'Unique', 'Andvarius\nGold Ring', 'Item Level: 81', '+10 to maximum Life');
  const filters = defaultFilters(ring, settings);
  assert.ok(filters.every((f) => !f.enabled));
  const { query } = buildQuery(ring, filters);
  assert.deepEqual(query.filters, { type_filters: { filters: { rarity: { option: 'unique' } } } });
});

// Answers with totals in turn and records the queries.
function stub(...answers) {
  const queries = [];
  const api = new TradeApi(async (url, init) => {
    if (init && init.body) queries.push(JSON.parse(init.body).query);
    return Response.json({ id: `q${queries.length}`, total: answers[queries.length - 1] ?? 0, result: [] });
  });
  return { api, queries };
}
const ring4 = () => item('Rings', 'Rare', 'A\nB', '+50 to maximum Life\n+20% to Fire Resistance\n+20% to Cold Resistance\n+20% to Lightning Resistance');

test('a search without matches widens the ranges but keeps every ticked stat', async () => {
  const { api, queries } = stub(0, 0, 99);
  const ring = ring4();
  const filters = defaultFilters(ring, settings);
  const r = await priceCheck(api, ring, filters, settings);
  assert.equal(r.total, 0);
  assert.equal(queries.length, 2);
  for (const q of queries) assert.deepEqual([q.stats.length, q.stats[0].type, q.stats[0].filters.length], [1, 'and', 4]);
  filters[0].enabled = false;
  await priceCheck(api, ring, filters, settings, { auto: false });
  assert.deepEqual(queries[2].stats[0].filters.map((f) => f.id), ['explicit.fres', 'explicit.cres', 'explicit.lres']);
});

test('going back to an earlier range repeats its answer without new requests', async () => {
  const { api, queries } = stub(0, 20, 0, 30);
  const ring = ring4();
  const check = (rangePct) => { const s = { ...settings, rangePct }; return priceCheck(api, ring, defaultFilters(ring, s), s); };
  const first = await check(10);
  assert.equal(first.total, 20);
  assert.equal((await check(20)).total, 30);
  assert.equal(queries.length, 4);
  assert.equal((await check(10)).queryId, first.queryId);
  assert.equal(queries.length, 4);
});

test('same base is kept even when nothing matches', async () => {
  const white = item('Rings', 'Normal', 'Gold Ring', 'Item Level: 80');
  const one = stub(0);
  await priceCheck(one.api, white, defaultFilters(white, settings), settings, { sameBase: true });
  assert.equal(one.queries.length, 1);
  const blue = item('Rings', 'Magic', 'Healthy Gold Ring', 'Item Level: 30', '+20 to maximum Life');
  const { api, queries } = stub(0, 0, 9);
  await priceCheck(api, blue, defaultFilters(blue, settings), settings, { sameBase: true });
  assert.deepEqual(queries.map((q) => [q.type, q.filters.type_filters.filters.rarity.option]), [['Gold Ring', 'magic'], ['Gold Ring', 'magic']]);
});

test('a search waiting for the rate limit is not sent once a newer one replaced it', async () => {
  const { api, queries } = stub();
  api.limiters.search.blockedUntil = Date.now() + 60000;
  let current = true;
  const ring = ring4();
  const pending = priceCheck(api, ring, defaultFilters(ring, settings), settings, { isCurrent: () => current });
  current = false;
  await assert.rejects(pending, /newer search/);
  assert.equal(queries.length, 0);
});
