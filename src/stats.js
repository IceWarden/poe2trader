'use strict';
// Maps item mod text ("+48 to maximum Life") to trade-site stat ids
// ("explicit.stat_3299347043") using the list from /api/trade2/data/stats.

const NUMBER = /[+-]?\d+(?:\.\d+)?/g;

function stripMarkup(text) {
  // "[Resistances|Lightning Resistance]" -> "Lightning Resistance", "[Cold]" -> "Cold"
  return text.replace(/\[(?:[^\]|]*\|)?([^\]]*)\]/g, '$1');
}

function normKey(text) {
  return stripMarkup(text)
    .replace(NUMBER, '#')
    .replace(/\+#/g, '#')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim()
    .toLowerCase();
}

// For a trade stat text, which '#' slots (after normKey) are real rolls rather
// than literal numbers baked into the text ("lasts 8 seconds").
function slotMask(text) {
  const mask = [];
  const re = /\+?#|[+-]?\d+(?:\.\d+)?/g;
  let m;
  while ((m = re.exec(text))) mask.push(m[0].endsWith('#'));
  return mask;
}

const LOCAL_SUFFIX = / \(local\)$/;

class StatDb {
  constructor(groups) {
    this.plain = new Map(); // type -> key -> entry
    this.local = new Map();
    for (const group of groups || []) {
      for (const e of group.entries || []) {
        const type = e.type || group.id;
        let key = normKey(e.text);
        let target = this.plain;
        if (LOCAL_SUFFIX.test(key)) {
          key = key.replace(LOCAL_SUFFIX, '');
          target = this.local;
        }
        if (!target.has(type)) target.set(type, new Map());
        const byKey = target.get(type);
        if (!byKey.has(key)) byKey.set(key, { id: e.id, text: e.text, type, mask: slotMask(e.text) });
      }
    }
  }

  lookup(type, key, preferLocal) {
    const plain = this.plain.get(type);
    const local = this.local.get(type);
    const p = plain && plain.get(key);
    const l = local && local.get(key);
    return preferLocal ? l || p : p || l;
  }

  // Returns { id, text, type, values, value } or null.
  match(line, type, opts = {}) {
    const clean = stripMarkup(line).trim();
    const numbers = (clean.match(NUMBER) || []).map(Number);
    const tryKey = (key, sign) => {
      const entry = this.lookup(type, key, opts.preferLocal);
      if (!entry) return null;
      const values = numbers.filter((_, i) => entry.mask[i] !== false).map((n) => n * sign);
      const value = values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
      return { id: entry.id, text: entry.text, type: entry.type, values, value };
    };
    const key = normKey(clean);
    let hit = tryKey(key, 1);
    if (hit) return hit;
    // The trade site stores "reduced"/"less" rolls as negative "increased"/"more".
    const swaps = [['reduced', 'increased'], ['less', 'more'], ['increased', 'reduced'], ['more', 'less']];
    for (const [from, to] of swaps) {
      const re = new RegExp(`\\b${from}\\b`);
      if (re.test(key)) {
        hit = tryKey(key.replace(re, to), -1);
        if (hit) return hit;
      }
    }
    return null;
  }
}

module.exports = { StatDb, normKey, stripMarkup };
