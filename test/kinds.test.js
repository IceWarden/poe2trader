'use strict';
// Runes, enchants, implicits and the item's own mods can carry the same text, but are
// different stats on the trade site.
const test = require('node:test');
const assert = require('node:assert');

const { StatDb } = require('../src/stats');
const { parseItem } = require('../src/parser');
const { defaultFilters, buildQuery } = require('../src/query');
const { summarizeListing } = require('../src/pricecheck');

const texts = {
  fres: '#% to Fire Resistance', lres: '#% to Lightning Resistance', chaos: '#% to Chaos Resistance', all: '#% to all Elemental Resistances',
  life: '# to maximum Life', mana: '# to maximum Mana', ms: '#% increased Movement Speed', str: '# to Strength', attr: '#% increased Attribute Requirements',
  phys: 'Adds # to # Physical Damage', bolt: 'Loads an additional bolt', arrow: 'Bow Attacks fire # additional Arrows', chance: '#% chance to fire an additional Projectile',
};
// The site gives the stats of runes the type "augment", but the id "rune.".
const group = (id, type, keys = Object.keys(texts)) => ({ id, entries: keys.map((k) => ({ id: `${id}.${k}`, text: texts[k], type })) });
const db = new StatDb([
  group('explicit', 'explicit'), group('fractured', 'fractured'), group('desecrated', 'desecrated'), group('crafted', 'crafted'), group('enchant', 'enchant'),
  group('rune', 'augment', ['fres', 'life', 'arrow']),
  { id: 'implicit', entries: [...group('implicit', 'implicit', ['fres', 'chaos', 'all', 'bolt']).entries, { id: 'implicit.charm', text: 'Has # Charm Slot', type: 'implicit' }] },
]);
const settings = { rangePct: 10, rangeMode: 'percent' };
const item = (cls, rarity, names, ...sections) => parseItem([`Item Class: ${cls}\nRarity: ${rarity}\n${names}`, 'Item Level: 71', ...sections].join('\n--------\n'), db);
const mods = (i) => i.mods.map((m) => [m.id, m.value, m.type]);
const searched = (i) => buildQuery(i, defaultFilters(i, settings)).query.stats[0].filters;

test('a rune does not hide the same stat of the item itself', () => {
  const boots = item('Boots', 'Rare', 'Wrath Tread\nOrnate Greaves', '+18% to Fire Resistance (rune)',
    '30% increased Movement Speed\n+118 to maximum Mana\n+113 to maximum Life\n+38% to Fire Resistance\n+35% to Lightning Resistance\n+17 to Strength');
  assert.deepEqual(mods(boots)[0], ['rune.fres', 18, 'rune']);
  assert.deepEqual(searched(boots).find((f) => f.id === 'explicit.fres').value, { min: 34, max: 42 });
  assert.equal(searched(boots).some((f) => f.id === 'rune.fres'), false); // listed, but not ticked
  const ticked = defaultFilters(boots, settings).map((f) => ({ ...f, enabled: f.id === 'rune.fres' }));
  assert.deepEqual(buildQuery(boots, ticked).query.stats[0].filters, [{ id: 'rune.fres', value: { min: 16, max: 20 } }]);
});

test('an implicit is recognised by its suffix, its header or its place', () => {
  const names = 'Amethyst Ring of the Rainbow';
  for (const [implicit, explicit] of [
    ['+10% to Chaos Resistance (implicit)', '+16% to all Elemental Resistances'],
    ['{ Implicit Modifier — Chaos, Resistance }\n+10(7-13)% to Chaos Resistance', '{ Suffix Modifier "of the Rainbow" (Tier: 1) — Elemental }\n+16(15-16)% to all Elemental Resistances'],
    ['+10% to Chaos Resistance', '+16% to all Elemental Resistances'],
  ]) {
    const ring = item('Rings', 'Magic', names, implicit, explicit);
    assert.deepEqual(mods(ring), [['implicit.chaos', 10, 'implicit'], ['explicit.all', 16, 'explicit']], implicit);
    assert.deepEqual(searched(ring).map((f) => f.id), ['explicit.all']);
  }
});

test('headers name the kind; the site finds special affixes as explicit', () => {
  const boots = item('Boots', 'Rare', 'A\nB', '{ Corruption Enhancement — Mana }\n+20(10-20) to maximum Mana',
    '{ Fractured Prefix Modifier "x" (Tier: 1) — Life }\n+50(40-60) to maximum Life\n{ Desecrated Suffix Modifier "y" (Tier: 1) }\n+17(13-17)% to Chaos Resistance\n{ Crafted Suffix Modifier "Enchant" }\n+9(5-10) to Strength');
  assert.deepEqual(mods(boots), [['enchant.mana', 20, 'enchant'], ['explicit.life', 50, 'fractured'], ['explicit.chaos', 17, 'desecrated'], ['explicit.str', 9, 'crafted']]);
  assert.deepEqual(searched(boots).map((f) => f.id), ['explicit.life', 'explicit.chaos', 'explicit.str']);
});

test('a stat the site does not know for that kind is not searched as another kind', () => {
  const boots = item('Boots', 'Rare', 'A\nB', '+12 to Strength (rune)', '+50 to maximum Life');
  assert.deepEqual(mods(boots), [['explicit.life', 50, 'explicit']]);
  assert.deepEqual(boots.unmatched, ['+12 to Strength (rune)']);
});

test('the same stat from two mods is added up', () => {
  const chest = item('Body Armours', 'Rare', 'A\nB', '+102(100-120) to maximum Life\n+46(42-49) to maximum Life (desecrated)\nAdds 1 to 5 Physical Damage\nAdds 2 to 7 Physical Damage\n30% reduced Attribute Requirements\n10% reduced Attribute Requirements');
  assert.deepEqual(chest.mods[0], { raw: '+148 to maximum Life', type: 'explicit', id: 'explicit.life', alts: [], text: '# to maximum Life', value: 148, tierMin: 142, tierMax: 169 });
  assert.equal(chest.mods[1].raw, 'Adds 3 to 12 Physical Damage');
  assert.deepEqual([chest.mods[2].raw, chest.mods[2].value], ['40% reduced Attribute Requirements', -40]);
});

test('rolls include the bonus named in their header', () => {
  const belt = item('Belts', 'Rare', 'A\nB', '{ Suffix Modifier "x" (Tier: 3) — Resistance — 22% Increased }\n+33(31-35)% to Lightning Resistance');
  assert.deepEqual([belt.mods[0].raw, belt.mods[0].value, belt.mods[0].tierMin, belt.mods[0].tierMax], ['+40% to Lightning Resistance', 40, 37, 42]);
});

test('one and several of the same thing are one stat', () => {
  assert.deepEqual(mods(item('Belts', 'Rare', 'A\nB', '{ Implicit Modifier — Charm }\nHas 2(1-3) Charm Slots')), [['implicit.charm', 2, 'implicit']]);
  assert.deepEqual(mods(item('Crossbows', 'Rare', 'A\nB', 'Loads 2 additional bolts')), [['explicit.bolt', 2, 'explicit']]);
  assert.deepEqual(mods(item('Crossbows', 'Rare', 'A\nB', 'Loads an additional bolt')), [['explicit.bolt', 1, 'explicit']]);
  assert.deepEqual(mods(item('Bows', 'Rare', 'A\nB', 'Bow Attacks fire an additional Arrow (rune)')), [['rune.arrow', 1, 'rune']]);
  assert.deepEqual(mods(item('Bows', 'Rare', 'A\nB', '25% chance to fire an additional Projectile')), [['explicit.chance', 25, 'explicit']]);
});

test('a listing shows special affixes under the explicit stat, runes apart', () => {
  const { stats } = summarizeListing({ item: {
    runeMods: [{ description: '+18% to [Resistances|Fire Resistance]', hash: 'stat.rune.fres' }],
    explicitMods: [{ description: '+46 to maximum Life', hash: 'stat.desecrated.life' }, { description: '+102 to maximum Life', hash: 'stat.explicit.life' }, { description: '+30% to [Resistances|Fire Resistance]', hash: 'stat.fractured.fres' }],
  } });
  assert.equal(stats['explicit.life'].value, 148);
  assert.equal(stats['explicit.life'].text, '+46 to maximum Life, +102 to maximum Life');
  assert.equal(stats['explicit.fres'].value, 30);
  assert.equal(stats['rune.fres'].value, 18);
});
