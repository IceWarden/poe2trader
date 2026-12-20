'use strict';
// Which addresses the app may open or follow. Everything is checked on the
// parsed URL, never on the raw string.

const { RELEASES_PAGE } = require('./updater');

function parseHttps(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password && !u.port ? u : null;
  } catch {
    return null;
  }
}

// pathofexile.com itself or one of its subdomains, not "evilpathofexile.com".
function isSiteUrl(url) {
  const u = parseHttps(url);
  return !!u && (u.hostname === 'pathofexile.com' || u.hostname.endsWith('.pathofexile.com'));
}

// The only pages the app ever hands to the user's browser.
function mayOpenExternally(url) {
  if (url === RELEASES_PAGE) return true;
  const u = parseHttps(url);
  return !!u && u.hostname === 'www.pathofexile.com' && u.pathname.startsWith('/trade2/');
}

module.exports = { parseHttps, isSiteUrl, mayOpenExternally };
