'use strict';
// Finds and installs newer versions of the portable exe. Updates come only from
// the tagged GitHub Releases of the one official repository. A check is a plain
// GET of a public page: no cookies, no account, nothing about the user. Any
// failure leaves the running app as it is.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const REPO = 'IceWarden/poe2trader';
const ASSET = 'PoE2-Trader.exe';
const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const DOWNLOAD_PREFIX = `https://github.com/${REPO}/releases/download/`;
const RELEASES_PAGE = `https://github.com/${REPO}/releases/latest`;
// GitHub redirects release downloads to these file hosts.
const FILE_HOSTS = ['https://release-assets.githubusercontent.com/', 'https://objects.githubusercontent.com/'];
const MAX_BYTES = 400 * 1024 * 1024;
const UNPACKED = /^[0-9A-F]{16}$/; // folder name build/launcher.nsi gives an unpacked version
const CHECK_TIMEOUT_MS = 10000;
const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000;

// Applied to every request of the updater's session, redirects included.
function isUpdateUrl(url) {
  return url === API_URL || [DOWNLOAD_PREFIX, ...FILE_HOSTS].some((prefix) => url.startsWith(prefix));
}

function parseVersion(text) {
  const m = /^v?(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(String(text));
  return m ? m.slice(1).map(Number) : null;
}

function isNewer(candidate, current) {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

// Returns { state: 'current' } | { state: 'available', version, file } | { state: 'error', error }.
// file is null when the release has no exe we can verify; the user then gets a link only.
async function checkForUpdate(fetchImpl, currentVersion) {
  try {
    const res = await fetchImpl(API_URL, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (!res.ok) return { state: 'error', error: `GitHub returned HTTP ${res.status}` };
    const release = await res.json();
    const parts = parseVersion(release.tag_name);
    if (!parts) return { state: 'error', error: 'the latest release has no usable version number' };
    if (!isNewer(release.tag_name, currentVersion)) return { state: 'current' };

    const asset = (release.assets || []).find((a) => a.name === ASSET);
    const digest = /^sha256:([0-9a-f]{64})$/.exec((asset && asset.digest) || '');
    const usable = digest && asset.size > 0 && asset.size <= MAX_BYTES;
    return {
      state: 'available',
      version: parts.join('.'),
      // The address is built here, not taken from the response.
      file: usable ? { url: `${DOWNLOAD_PREFIX}${release.tag_name}/${ASSET}`, sha256: digest[1], size: asset.size } : null,
    };
  } catch (err) {
    return { state: 'error', error: err.message };
  }
}

// Downloads to "<exe>.new" and checks size and SHA-256 before returning its path.
async function download(fetchImpl, file, exePath, onProgress = () => {}) {
  const target = `${exePath}.new`;
  fs.rmSync(target, { force: true });
  const out = await fs.promises.open(target, 'wx');
  try {
    const res = await fetchImpl(file.url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`GitHub returned HTTP ${res.status}`);
    const hash = crypto.createHash('sha256');
    let received = 0;
    for await (const chunk of res.body) {
      received += chunk.length;
      if (received > file.size) throw new Error('the download is larger than the release says');
      hash.update(chunk);
      await out.writeFile(chunk);
      onProgress(received / file.size);
    }
    if (received !== file.size) throw new Error('the download was cut short');
    if (hash.digest('hex') !== file.sha256) throw new Error('the download does not match the checksum of the release');
    await out.close();
    return target;
  } catch (err) {
    await out.close().catch(() => {});
    fs.rmSync(target, { force: true });
    throw err;
  }
}

// The exe itself has already exited by now (see build/launcher.nsi), so it can be replaced.
function swap(exePath, newPath) {
  const old = `${exePath}.old`;
  fs.rmSync(old, { force: true });
  fs.renameSync(exePath, old);
  try {
    fs.renameSync(newPath, exePath);
  } catch (err) {
    fs.renameSync(old, exePath);
    throw err;
  }
  removeQuietly(old);
}

function removeQuietly(target) {
  try { fs.rmSync(target, { recursive: true, force: true }); return true; } catch { return false; }
}

// Deletes what earlier versions unpacked beside appDir (%LOCALAPPDATA%\poe2trader\<hash>).
function removeOldVersions(appDir, now = Date.now()) {
  const parent = path.dirname(appDir);
  if (path.basename(parent) !== 'poe2trader' || !UNPACKED.test(path.basename(appDir))) return;
  for (const name of fs.readdirSync(parent)) {
    const full = path.join(parent, name);
    if (full === appDir) continue;
    if (UNPACKED.test(name)) {
      // Renaming fails while that version still runs, so it is never half deleted.
      try { fs.renameSync(full, `${full}.trash`); removeQuietly(`${full}.trash`); } catch { /* next time */ }
    } else if (/\.trash$/.test(name) || (/^ns\w+\.tmp$/i.test(name) && now - fs.statSync(full).mtimeMs > 24 * 3600 * 1000)) {
      removeQuietly(full); // an interrupted delete or unpack
    }
  }
}

module.exports = { REPO, ASSET, API_URL, RELEASES_PAGE, isUpdateUrl, isNewer, checkForUpdate, download, swap, removeQuietly, removeOldVersions };
