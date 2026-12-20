'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { isSiteUrl, mayOpenExternally } = require('../src/urls');
const { Settings, DEFAULTS } = require('../src/settings');
const { tradeSiteQueryUrl } = require('../src/tradeApi');
const updater = require('../src/updater');

const tempDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2trader-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const body = Buffer.from('new exe contents');
const sha256 = crypto.createHash('sha256').update(body).digest('hex');
const release = (tag, asset = {}) => async (url) => {
  assert.equal(url, updater.API_URL);
  return Response.json({ tag_name: tag, assets: [{ name: updater.ASSET, size: body.length, digest: `sha256:${sha256}`, browser_download_url: 'https://evil.example/x.exe', ...asset }] });
};

test('only expected pages reach the browser', () => {
  assert.ok(mayOpenExternally(tradeSiteQueryUrl('Some League', { query: { name: '"><script>' } })));
  assert.ok(mayOpenExternally(updater.RELEASES_PAGE));
  for (const bad of ['http://www.pathofexile.com/trade2/x', 'https://www.pathofexile.com/logout', 'https://www.pathofexile.com.evil.com/trade2/',
    'https://www.pathofexile.com@evil.com/trade2/', 'https://www.pathofexile.com/trade2/../logout', 'https://github.com/other/repo',
    'file:///C:/Windows/System32/calc.exe', 'javascript:alert(1)', null, {}]) assert.equal(mayOpenExternally(bad), false, String(bad));
});

test('look-alike domains are not the trade site', () => {
  assert.ok(isSiteUrl('https://www.pathofexile.com/my-account'));
  assert.equal(isSiteUrl('https://evilpathofexile.com/'), false);
  assert.equal(isSiteUrl('http://www.pathofexile.com/'), false);
});

test('settings ignore unknown keys and bad values', (t) => {
  const s = new Settings(tempDir(t));
  s.set(JSON.parse('{"__proto__":{"x":1},"constructor":1,"extra":1,"rangePct":"lots","status":"nope","minResults":5}'));
  assert.deepEqual(s.get(), { ...DEFAULTS, minResults: 5 });
});

test('versions compare numerically and never downgrade', () => {
  assert.ok(updater.isNewer('v0.10.0', '0.9.9'));
  assert.equal(updater.isNewer('v0.1.0', '0.1.0'), false);
  assert.equal(updater.isNewer('v0.0.9', '0.1.0'), false);
  assert.equal(updater.isNewer('v9.0.0-beta', '0.1.0'), false);
});

test('update check: up to date, available, offline, rate limited', async () => {
  assert.deepEqual(await updater.checkForUpdate(release('v0.1.0'), '0.1.0'), { state: 'current' });
  const found = await updater.checkForUpdate(release('v0.2.0'), '0.1.0');
  assert.equal(found.state, 'available');
  assert.equal(found.version, '0.2.0');
  assert.equal(found.file.url, `https://github.com/${updater.REPO}/releases/download/v0.2.0/${updater.ASSET}`);
  assert.equal((await updater.checkForUpdate(release('v0.2.0', { digest: null }), '0.1.0')).file, null);
  assert.equal((await updater.checkForUpdate(release('../../evil'), '0.1.0')).state, 'error');
  const offline = await updater.checkForUpdate(async () => { throw new Error('net::ERR_INTERNET_DISCONNECTED'); }, '0.1.0');
  assert.equal(offline.state, 'error');
  assert.equal((await updater.checkForUpdate(async () => new Response('', { status: 403 }), '0.1.0')).error, 'GitHub returned HTTP 403');
});

test('the updater only talks to the official repository', () => {
  assert.ok(updater.isUpdateUrl(updater.API_URL));
  assert.ok(updater.isUpdateUrl('https://release-assets.githubusercontent.com/x'));
  for (const bad of ['https://api.github.com/repositories/1/releases/latest', 'https://github.com/other/repo/releases/download/v1.0.0/PoE2-Trader.exe',
    'http://github.com/IceWarden/poe2trader/releases/download/v1.0.0/x', 'https://release-assets.githubusercontent.com.evil.com/']) assert.equal(updater.isUpdateUrl(bad), false, bad);
});

test('a verified download replaces the exe, a bad one is thrown away', async (t) => {
  const exe = path.join(tempDir(t), 'My Trader.exe');
  fs.writeFileSync(exe, 'old exe');
  const serve = async () => new Response(body);
  const file = { url: 'https://example/', sha256, size: body.length };
  await assert.rejects(updater.download(serve, { ...file, sha256: '0'.repeat(64) }, exe), /checksum/);
  await assert.rejects(updater.download(serve, { ...file, size: 3 }, exe), /larger/);
  await assert.rejects(updater.download(serve, { ...file, size: 99 }, exe), /cut short/);
  assert.deepEqual(fs.readdirSync(path.dirname(exe)), ['My Trader.exe']);
  updater.swap(exe, await updater.download(serve, file, exe));
  assert.deepEqual(fs.readFileSync(exe), body);
  assert.deepEqual(fs.readdirSync(path.dirname(exe)), ['My Trader.exe']);
});

test('a failed swap puts the old exe back', (t) => {
  const exe = path.join(tempDir(t), 'a.exe');
  fs.writeFileSync(exe, 'old exe');
  assert.throws(() => updater.swap(exe, `${exe}.missing`));
  assert.equal(fs.readFileSync(exe, 'utf8'), 'old exe');
});

test('cleanup removes only other unpacked versions', (t) => {
  const root = path.join(tempDir(t), 'poe2trader');
  const mine = path.join(root, 'A'.repeat(16));
  for (const d of [mine, path.join(root, 'B'.repeat(16)), path.join(root, 'C'.repeat(16) + '.trash'), path.join(root, 'nsx12.tmp'), path.join(root, 'keep me')]) fs.mkdirSync(d, { recursive: true });
  updater.removeOldVersions(mine);
  assert.deepEqual(fs.readdirSync(root).sort(), ['A'.repeat(16), 'keep me', 'nsx12.tmp']);
  updater.removeOldVersions(path.join(root, 'keep me')); // not an unpacked version: touches nothing
  assert.equal(fs.readdirSync(root).length, 3);
});
