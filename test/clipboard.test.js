'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// Electron's clipboard.readText() / writeText() return promises. Used without
// "await" they hand a Promise to the item parser or back to writeText(), which
// throws, and the price check hotkey silently does nothing.
test('every clipboard call in main.js is awaited', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const calls = [...source.matchAll(/(await\s+)?clipboard\.(readText|writeText)\(/g)];
  assert.ok(calls.length > 0, 'expected main.js to use the clipboard');
  for (const call of calls) {
    const line = source.slice(0, call.index).split('\n').length;
    assert.ok(call[1], `clipboard.${call[2]}() on line ${line} of src/main.js is not awaited`);
  }
});
