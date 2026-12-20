'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { StatDb } = require('../src/stats');
const { parseItem } = require('../src/parser');
const { bandFor, defaultFilters, widenFilters, buildQuery } = require('../src/query');
const { Limiter, TradeApi } = require('../src/tradeApi');
const { summarizeListing } = require('../src/pricecheck');

const db = new StatDb([
  { id: 'explicit', entries: [
    { id: 'explicit.life', text: '# to maximum Life', type: 'explicit' },
    { id: 'explicit.lres', text: '#% to Lightning Resistance', type: 'explicit' },
    { id: 'explicit.fres', text: '#% to Fire Resistance', type: 'explicit' },
    { id: 'explicit.fire', text: 'Adds # to # Fire Damage to Attacks', type: 'explicit' },
    { id: 'explicit.manaregen', text: '#% increased Mana Regeneration Rate', type: 'explicit' },
    { id: 'explicit.armour', text: '# to Armour', type: 'explicit' },
    { id: 'explicit.armour_local', text: '# to Armour (Local)', type: 'explicit' },
    { id: 'explicit.ground', text: 'Drop Ignited Ground which lasts 8 seconds dealing #% of your maximum Life', type: 'explicit' },
  ] },
  { id: 'implicit', entries: [{ id: 'implicit.cres', text: '#% to Cold Resistance', type: 'implicit' }] },
]);
const ringText = fs.readFileSync(path.join(__dirname, 'sample-ring.txt'), 'utf8');
const settings = { rangePct: 10, rangeMode: 'percent', status: 'available' };

test('parses a rare ring', () => {
  const item = parseItem(ringText, db);
  assert.equal(item.rarity, 'Rare');
  assert.equal(item.name, 'Doom Loop');
  assert.equal(item.baseType, 'Sapphire Ring');
  assert.equal(item.category, 'accessory.ring');
  assert.equal(item.itemLevel, 45);
  const byId = Object.fromEntries(item.mods.map((m) => [m.id, m]));
  assert.equal(byId['explicit.life'].value, 48);
  assert.equal(byId['implicit.cres'].value, 25);
  const extra = parseItem('Item Class: Rings\nRarity: Rare\nA\nB\n--------\nAdds 3 to 7 Fire Damage to Attacks\n12% reduced Mana Regeneration Rate', db);
  assert.equal(extra.mods[0].value, 5); // average of 3 and 7
  assert.equal(extra.mods[1].value, -12); // "reduced" is negative "increased"
  assert.deepEqual(item.unmatched, []);
});

test('rejects text that is not an item', () => {
  assert.equal(parseItem('hello world', db), null);
});

test('prefers local stats on armour and ignores literal numbers', () => {
  const chest = parseItem('Item Class: Body Armours\nRarity: Rare\nA\nB\n--------\n+80 to Armour\nDrop Ignited Ground which lasts 8 seconds dealing 20% of your maximum Life', db);
  assert.equal(chest.mods[0].id, 'explicit.armour_local');
  assert.equal(chest.mods[1].value, 20);
  const ring = parseItem('Item Class: Rings\nRarity: Rare\nA\nB\n--------\n+80 to Armour', db);
  assert.equal(ring.mods[0].id, 'explicit.armour');
});

test('reads tier ranges from advanced item text', () => {
  const item = parseItem('Item Class: Rings\nRarity: Rare\nA\nB\n--------\n{ Prefix Modifier "Virile" (Tier: 1) — Life }\n+129(120-139) to maximum Life', db);
  assert.equal(item.mods[0].value, 129);
  assert.equal(item.mods[0].tierMin, 120);
  assert.equal(item.mods[0].tierMax, 139);
  assert.deepEqual(bandFor(item.mods[0], 10, 1, 'tier'), { min: 120, max: 139 });
});

test('bands cap both sides and widen', () => {
  assert.deepEqual(bandFor({ value: 48 }, 10), { min: 43, max: 53 });
  assert.deepEqual(bandFor({ value: 48 }, 10, 2), { min: 38, max: 58 });
  assert.deepEqual(bandFor({ value: -12 }, 10), { min: -13, max: -11 });
  assert.deepEqual(bandFor({ value: 4 }, 10), { min: 4, max: 4 });
  assert.deepEqual(bandFor({ value: null }, 10), { min: null, max: null });
});

test('builds a capped query for a rare', () => {
  const item = parseItem(ringText, db);
  const filters = defaultFilters(item, settings);
  assert.equal(filters.find((f) => f.id === 'implicit.cres').enabled, false);
  const body = buildQuery(item, filters, { status: 'securable' });
  assert.equal(body.query.status.option, 'securable');
  assert.equal(body.query.filters.type_filters.filters.category.option, 'accessory.ring');
  assert.equal(body.query.type, undefined);
  const life = body.query.stats[0].filters.find((f) => f.id === 'explicit.life');
  assert.deepEqual(life.value, { min: 43, max: 53 });
  assert.equal(body.query.stats[0].filters.some((f) => f.id === 'implicit.cres'), false);
  const relaxed = buildQuery(item, filters, { minMatch: 2 });
  assert.equal(relaxed.query.stats[0].type, 'count');
  assert.deepEqual(relaxed.query.stats[0].value, { min: 2 });
  const wide = widenFilters(item, filters, settings, 3);
  assert.deepEqual([wide[1].min, wide[1].max], [34, 62]);
});

test('uniques search by name with stats off', () => {
  const item = parseItem('Item Class: Rings\nRarity: Unique\nKalandra\'s Touch\nRing\n--------\n+48 to maximum Life', db);
  const body = buildQuery(item, defaultFilters(item, settings));
  assert.equal(body.query.name, "Kalandra's Touch");
  assert.equal(body.query.type, 'Ring');
  assert.deepEqual(body.query.stats[0].filters, []);
});

test('limiter waits when a window is full and honours server counts', () => {
  const limiter = new Limiter([{ max: 2, period: 10 }]);
  const now = Date.now();
  assert.equal(limiter.waitMs(now), 0);
  limiter.rules[0].stamps.push(now - 1000, now - 500);
  assert.ok(limiter.waitMs(now) > 8000);
  const other = new Limiter([{ max: 5, period: 10 }]);
  other.update(new Headers({ 'x-rate-limit-rules': 'Ip', 'x-rate-limit-ip': '3:10:60', 'x-rate-limit-ip-state': '3:10:0' }));
  assert.ok(other.waitMs() > 0);
  // Catching up on a long window must not block a short one.
  const two = new Limiter([{ max: 5, period: 10 }]);
  two.update(new Headers({ 'x-rate-limit-rules': 'Ip', 'x-rate-limit-ip': '5:10:60,30:300:1800', 'x-rate-limit-ip-state': '1:10:0,20:300:0' }));
  assert.equal(two.waitMs(), 0);
});

test('sign-in status is unknown until the site says, and survives error pages', async () => {
  let answer;
  const api = new TradeApi(async () => answer());
  const reply = (rules, status = 200) => () => new Response('{}', { status, headers: rules ? { 'x-rate-limit-rules': rules } : {} });
  assert.equal(api.signedIn, null);
  answer = reply(null, 503);
  await assert.rejects(api.search('L', {}));
  assert.equal(api.signedIn, null);
  answer = reply('Account,Ip');
  await api.search('L', {});
  assert.equal(api.signedIn, true);
  answer = reply(null, 503);
  await assert.rejects(api.search('L', {}));
  assert.equal(api.signedIn, true);
  answer = reply('Ip');
  await api.search('L', {});
  assert.equal(api.signedIn, false);
});

test('an answer from before signing out does not count', async () => {
  let release;
  const api = new TradeApi(() => new Promise((resolve) => { release = resolve; }));
  const pending = api.search('L', {});
  await new Promise((resolve) => setImmediate(resolve));
  api.resetAccount(false);
  release(new Response('{}', { headers: { 'x-rate-limit-rules': 'Account' } }));
  await pending;
  assert.equal(api.signedIn, false);
});

test('summarizes a fetched listing', () => {
  const s = summarizeListing({
    id: 'x',
    item: { name: 'Doom Loop', typeLine: 'Sapphire Ring', ilvl: 45,
      explicitMods: [{ description: '+23% to [Resistances|Lightning Resistance]', hash: 'stat.explicit.lres', mods: [{ tier: 'S5' }] }] },
    listing: { price: { amount: 3, currency: 'exalted' }, account: { name: 'seller' } },
  });
  assert.equal(s.name, 'Doom Loop Sapphire Ring');
  assert.deepEqual(s.price, { amount: 3, currency: 'exalted' });
  assert.equal(s.stats['explicit.lres'].value, 23);
  assert.equal(s.stats['explicit.lres'].text, '+23% to Lightning Resistance');
});
