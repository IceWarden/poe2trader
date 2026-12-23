'use strict';
// Finds an item's base type inside its displayed name, using the list from
// /api/trade2/data/items. The trade site only accepts exact base names, but the game
// shows "Superior Gold Ring", and "Healthy Gold Ring of the Fox" on a magic item.

const DISPLAY_PREFIX = /^(?:Superior|Exceptional)\s+/;

class BaseDb {
  constructor(groups) {
    this.byGroup = new Map(); // "armour" -> base names, longest first
    for (const group of groups || []) {
      const types = new Set((group.entries || []).map((e) => e.type).filter(Boolean));
      this.byGroup.set(group.id, [...types].sort((a, b) => b.length - a.length));
    }
  }

  // category is the item's trade category, such as "armour.gloves", or null.
  // partial allows other words around the base, which only magic names have.
  // Returns null for a magic name without a known base.
  resolve(name, category, partial) {
    if (!name) return null;
    const plain = name.replace(DISPLAY_PREFIX, '');
    if (!partial) return plain;
    const group = category && this.byGroup.get(category.split('.')[0]);
    const candidates = group || [...this.byGroup.values()].flat().sort((a, b) => b.length - a.length);
    return candidates.find((base) => ` ${plain} `.includes(` ${base} `)) || null;
  }
}

module.exports = { BaseDb };
