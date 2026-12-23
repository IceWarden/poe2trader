'use strict';
// Minimal client for the official PoE2 trade API, with client-side rate limiting
// driven by the X-Rate-Limit-* headers the server returns.

const BASE = 'https://www.pathofexile.com/api/trade2';
const USER_AGENT = `poe2trader/${require('../package.json').version} (standalone price checker)`;

const SEARCH_CACHE_MS = 60 * 1000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Limiter {
  // Each rule ({ max, period in seconds }) keeps its own history, so catching up
  // with the server's count for a long window never blocks a short one.
  constructor(rules) {
    this.rules = rules.map((r) => ({ ...r, stamps: [] }));
    this.blockedUntil = 0;
  }

  waitMs(now = Date.now()) {
    let wait = Math.max(0, this.blockedUntil - now);
    for (const rule of this.rules) {
      rule.stamps = rule.stamps.filter((t) => now - t < rule.period * 1000);
      if (rule.stamps.length >= rule.max) {
        const frees = rule.stamps[rule.stamps.length - rule.max] + rule.period * 1000;
        wait = Math.max(wait, frees - now + 250);
      }
    }
    return wait;
  }

  // isCurrent: asked while waiting, so a request nobody needs any more is not sent.
  async acquire(isCurrent = () => true) {
    for (let wait = this.waitMs(); wait > 0 && isCurrent(); wait = this.waitMs()) await sleep(Math.min(wait, 250));
    if (!isCurrent()) throw new Error('Replaced by a newer search.');
    const now = Date.now();
    for (const rule of this.rules) rule.stamps.push(now);
  }

  update(headers) {
    const scopes = (headers.get('x-rate-limit-rules') || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    const rules = [];
    const now = Date.now();
    for (const scope of scopes) {
      const limits = (headers.get(`x-rate-limit-${scope}`) || '').split(',');
      const states = (headers.get(`x-rate-limit-${scope}-state`) || '').split(',');
      limits.forEach((entry, i) => {
        const [max, period] = entry.split(':').map(Number);
        if (!max || !period) return;
        const known = this.rules.find((r) => r.period === period);
        const stamps = known ? known.stamps.filter((t) => now - t < period * 1000) : [];
        // If the server has counted more hits than we have (the website open in a
        // browser, or an earlier run of this app), assume the extras are recent.
        const serverHits = Number((states[i] || '').split(':')[0]) || 0;
        while (stamps.length < serverHits) stamps.unshift(now);
        rules.push({ max, period, stamps });
      });
    }
    if (rules.length) this.rules = rules;
    const retry = Number(headers.get('retry-after'));
    if (retry > 0) this.blockedUntil = Date.now() + retry * 1000;
  }
}

class TradeApi {
  // onTiming(kind, ms, signedIn) is called after every request.
  constructor(fetchImpl = fetch, { userAgent = USER_AGENT, onTiming = null } = {}) {
    this.fetchImpl = fetchImpl;
    this.userAgent = userAgent;
    this.onTiming = onTiming;
    this.signedIn = null; // null until the site has answered, see noteAccount
    this.accountEpoch = 0;
    this.recent = new Map(); // search answers, see searchCached
    this.limiters = {
      search: new Limiter([{ max: 5, period: 10 }, { max: 15, period: 60 }, { max: 30, period: 300 }]),
      fetch: new Limiter([{ max: 12, period: 4 }, { max: 16, period: 12 }]),
      data: new Limiter([{ max: 5, period: 10 }]),
    };
  }

  // How long the next search would have to wait, for showing in the UI.
  searchWaitMs() { return this.limiters.search.waitMs(); }

  // Call after signing in or out: answers to requests sent before that no longer count.
  resetAccount(signedIn = null) {
    this.accountEpoch++;
    this.signedIn = signedIn;
  }

  // The site switches from per-IP to per-account limits for signed-in requests.
  // Answers without those headers (an error page, say) tell us nothing.
  noteAccount(headers, epoch) {
    const rules = headers.get('x-rate-limit-rules');
    if (rules && epoch === this.accountEpoch) this.signedIn = /account/i.test(rules);
  }

  async request(kind, url, init = {}, isCurrent = undefined) {
    const limiter = this.limiters[kind];
    const queued = Date.now();
    await limiter.acquire(isCurrent);
    const started = Date.now();
    const epoch = this.accountEpoch;
    const res = await this.fetchImpl(url, {
      ...init,
      headers: { 'User-Agent': this.userAgent, Accept: 'application/json', ...(init.headers || {}) },
    });
    limiter.update(res.headers);
    if (kind !== 'data') {
      this.noteAccount(res.headers, epoch);
      this.lastMs = Date.now() - started;
      if (this.onTiming) this.onTiming(kind, this.lastMs, this.signedIn, started - queued);
    }
    let body = null;
    try { body = await res.json(); } catch { /* non-JSON error page */ }
    if (!res.ok || (body && body.error)) {
      const msg = body && body.error && body.error.message;
      const err = new Error(res.status === 429
        ? `Rate limited by the trade site. Try again in ${res.headers.get('retry-after') || 'a few'} seconds.`
        : msg || `Trade site returned HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return body;
  }

  async leagues() {
    const body = await this.request('data', `${BASE}/data/leagues`);
    return (body.result || []).filter((l) => l.realm === 'poe2').map((l) => l.id);
  }

  async stats() {
    return (await this.request('data', `${BASE}/data/stats`)).result;
  }

  async items() {
    return (await this.request('data', `${BASE}/data/items`)).result;
  }

  search(league, body, isCurrent) {
    return this.request('search', `${BASE}/search/poe2/${encodeURIComponent(league)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }, isCurrent);
  }

  // Going back to a range that was just searched gives the same answer at once,
  // without using up the site's search limit.
  async searchCached(league, body, isCurrent) {
    const now = Date.now();
    for (const [k, r] of this.recent) if (now - r.at > SEARCH_CACHE_MS) this.recent.delete(k);
    const cacheKey = JSON.stringify([league, body]);
    const known = this.recent.get(cacheKey);
    if (known) return known.answer;
    const answer = await this.search(league, body, isCurrent);
    this.recent.set(cacheKey, { at: Date.now(), answer });
    return answer;
  }

  async fetchListings(ids, queryId) {
    if (!ids.length) return [];
    const url = `${BASE}/fetch/${ids.slice(0, 10).join(',')}?query=${encodeURIComponent(queryId)}&realm=poe2`;
    return (await this.request('fetch', url)).result || [];
  }
}

function tradeSiteUrl(league, queryId) {
  return `https://www.pathofexile.com/trade2/search/poe2/${encodeURIComponent(league)}/${encodeURIComponent(queryId)}`;
}

// Link that opens the official trade site with a search already filled in.
function tradeSiteQueryUrl(league, body) {
  return `https://www.pathofexile.com/trade2/search/poe2/${encodeURIComponent(league)}?q=${encodeURIComponent(JSON.stringify(body))}`;
}

module.exports = { TradeApi, Limiter, tradeSiteUrl, tradeSiteQueryUrl };
