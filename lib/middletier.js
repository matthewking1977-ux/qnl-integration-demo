// QNL tender-stage integration demonstration: middle-tier adapter.
// Pattern: browser -> middle tier (this file, server-side) -> external library search APIs.
// The browser never calls an upstream API directly and never sees upstream URLs or keys.
//
// Demonstrates (Addendum 01, item 4): server-side intermediary calling live external
// library search APIs (read-only); request mapping; response mapping to one canonical record;
// failure handling (validation, per-provider timeout, retry with backoff, circuit breaker,
// fallback chain, overall time budget, graceful degradation); upstream latency reported
// separately from middle-tier processing time (item 26).

const crypto = require('crypto');

const BREAKER_THRESHOLD = 3;
const BREAKER_COOLDOWN_MS = 30000;
const TOTAL_BUDGET_MS = 9000; // whole request, across every provider
const USER_AGENT = 'QNL-RFQ-90-Integration-Demo/1.2 (Vistas Global tender demonstration)';

const breakers = {};
function breaker(name) {
  if (!breakers[name]) breakers[name] = { state: 'closed', failures: 0, openedAt: 0 };
  const b = breakers[name];
  if (b.state === 'open' && Date.now() - b.openedAt > BREAKER_COOLDOWN_MS) b.state = 'half-open';
  return b;
}
function recordSuccess(name) { const b = breaker(name); b.state = 'closed'; b.failures = 0; }
function recordFailure(name) {
  const b = breaker(name);
  b.failures += 1;
  if (b.state === 'half-open' || b.failures >= BREAKER_THRESHOLD) { b.state = 'open'; b.openedAt = Date.now(); }
}
function breakerSnapshot() {
  return Object.fromEntries(ORDER.map(n => {
    const b = breaker(n);
    return [n, { state: b.state, consecutiveFailures: b.failures }];
  }));
}

const LANG = { eng: 'en', ara: 'ar', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', spa: 'es', per: 'fa', urd: 'ur', tur: 'tr' };
function clean(s) { return (s == null ? '' : String(s)).replace(/\s+/g, ' ').trim(); }

const PROVIDERS = {
  openlibrary: {
    label: 'Open Library (Internet Archive)',
    timeoutMs: 4000,
    retries: 1,
    buildUrl({ q, limit }) {
      const u = new URL('https://openlibrary.org/search.json');
      u.searchParams.set('q', q);
      u.searchParams.set('limit', String(limit));
      u.searchParams.set('fields', 'key,title,author_name,first_publish_year,language,subject,ebook_access,has_fulltext');
      return u.toString();
    },
    map(raw) {
      const docs = Array.isArray(raw && raw.docs) ? raw.docs : null;
      if (!docs) throw new MappingError('Open Library response had no docs array');
      return {
        total: Number(raw.numFound || raw.num_found || docs.length),
        records: docs.map(d => ({
          id: 'ol:' + clean(d.key).replace(/^\/works\//, ''),
          title: clean(d.title) || '(untitled)',
          creators: (d.author_name || []).slice(0, 3).map(clean),
          year: d.first_publish_year || null,
          languages: (d.language || []).slice(0, 4).map(l => LANG[l] || l),
          format: 'book',
          subjects: (d.subject || []).slice(0, 4).map(clean),
          online: d.ebook_access === 'public' || d.ebook_access === 'borrowable' || d.has_fulltext === true,
          source: 'openlibrary',
          link: 'https://openlibrary.org' + clean(d.key),
        })),
      };
    },
  },
  googlebooks: {
    label: 'Google Books',
    timeoutMs: 3000,
    retries: 0,
    buildUrl({ q, limit }) {
      const u = new URL('https://www.googleapis.com/books/v1/volumes');
      u.searchParams.set('q', q);
      u.searchParams.set('maxResults', String(limit));
      u.searchParams.set('printType', 'books');
      // Optional key, held server-side only (never sent to the browser). Without it Google may rate-limit shared hosts.
      if (process.env.GOOGLE_BOOKS_API_KEY) u.searchParams.set('key', process.env.GOOGLE_BOOKS_API_KEY);
      return u.toString();
    },
    map(raw) {
      if (!raw || typeof raw.totalItems !== 'number') throw new MappingError('Google Books response had no totalItems');
      const items = Array.isArray(raw.items) ? raw.items : []; // no items = zero results, which is valid
      return {
        total: raw.totalItems,
        records: items.map(it => {
          const v = it.volumeInfo || {};
          const a = it.accessInfo || {};
          const yr = parseInt(String(v.publishedDate || '').slice(0, 4), 10);
          return {
            id: 'gb:' + clean(it.id),
            title: clean([v.title, v.subtitle].filter(Boolean).join(': ')) || '(untitled)',
            creators: (v.authors || []).slice(0, 3).map(clean),
            year: Number.isFinite(yr) ? yr : null,
            languages: v.language ? [clean(v.language)] : [],
            format: 'book',
            subjects: (v.categories || []).slice(0, 4).map(clean),
            online: a.viewability === 'ALL_PAGES' || a.viewability === 'PARTIAL',
            source: 'googlebooks',
            link: clean(v.infoLink || v.canonicalVolumeLink || ('https://books.google.com/books?id=' + it.id)).replace(/^http:/, 'https:'),
          };
        }),
      };
    },
  },
  internetarchive: {
    label: 'Internet Archive',
    timeoutMs: 4000,
    retries: 0,
    buildUrl({ q, limit }) {
      const u = new URL('https://archive.org/advancedsearch.php');
      u.searchParams.set('q', '(' + q + ') AND mediatype:texts');
      for (const f of ['identifier', 'title', 'creator', 'year', 'language', 'subject']) u.searchParams.append('fl[]', f);
      u.searchParams.set('rows', String(limit));
      u.searchParams.set('output', 'json');
      return u.toString();
    },
    map(raw) {
      const resp = raw && raw.response;
      if (!resp || !Array.isArray(resp.docs)) throw new MappingError('Internet Archive response had no docs array');
      const arr = v => (v == null ? [] : Array.isArray(v) ? v : [v]);
      return {
        total: Number(resp.numFound || resp.docs.length),
        records: resp.docs.map(d => {
          const yr = parseInt(String(arr(d.year)[0] || ''), 10);
          return {
            id: 'ia:' + clean(d.identifier),
            title: clean(arr(d.title)[0]) || '(untitled)',
            creators: arr(d.creator).slice(0, 3).map(clean),
            year: Number.isFinite(yr) ? yr : null,
            languages: arr(d.language).slice(0, 4).map(l => LANG[String(l).toLowerCase()] || (String(l).toLowerCase() === 'arabic' ? 'ar' : String(l).toLowerCase() === 'english' ? 'en' : clean(l))),
            format: 'book',
            subjects: arr(d.subject).slice(0, 4).map(clean),
            online: true,
            source: 'internetarchive',
            link: 'https://archive.org/details/' + encodeURIComponent(clean(d.identifier)),
          };
        }),
      };
    },
  },
  loc: {
    label: 'Library of Congress',
    timeoutMs: 8000,
    retries: 0,
    buildUrl({ q, limit }) {
      const u = new URL('https://www.loc.gov/books/');
      u.searchParams.set('q', q);
      u.searchParams.set('fo', 'json');
      u.searchParams.set('c', String(limit));
      return u.toString();
    },
    map(raw) {
      const items = Array.isArray(raw && raw.results) ? raw.results : null;
      if (!items) throw new MappingError('Library of Congress response had no results array');
      const total = raw.pagination && raw.pagination.of ? Number(raw.pagination.of) : items.length;
      return {
        total,
        records: items.map(r => {
          const yr = parseInt(String(r.date || '').slice(0, 4), 10);
          const langs = (r.language || []).map(l => String(l).toLowerCase());
          return {
            id: 'loc:' + clean(r.id || r.url).replace(/^(https?:)?\/\//, '').replace(/^(www\.loc\.gov\/item\/|lccn\.loc\.gov\/)/, '').replace(/\/$/, ''),
            title: clean(Array.isArray(r.title) ? r.title[0] : r.title) || '(untitled)',
            creators: (r.contributor || []).slice(0, 3).map(clean),
            year: Number.isFinite(yr) ? yr : null,
            languages: langs.map(l => (l === 'english' ? 'en' : l === 'arabic' ? 'ar' : l === 'french' ? 'fr' : l.length <= 3 ? l : null)).filter(Boolean).slice(0, 4),
            format: 'book',
            subjects: (r.subject || []).slice(0, 4).map(clean),
            online: Array.isArray(r.online_format) && r.online_format.length > 0,
            source: 'loc',
            link: clean(r.url || r.id).replace(/^\/\//, 'https://'),
          };
        }),
      };
    },
  },
};
const ORDER = ['openlibrary', 'googlebooks', 'internetarchive', 'loc'];

class MappingError extends Error {}
class UpstreamError extends Error { constructor(msg, status) { super(msg); this.status = status; } }

async function callProvider(name, query, simulate, trace, deadline) {
  const p = PROVIDERS[name];
  const b = breaker(name);
  if (b.state === 'open') {
    trace.push({ provider: name, outcome: 'skipped', reason: 'circuit open' });
    throw new UpstreamError('circuit open');
  }
  let lastErr;
  for (let attempt = 0; attempt <= p.retries; attempt++) {
    if (attempt > 0) await new Promise(r => setTimeout(r, 250 * attempt));
    const remaining = deadline - performance.now();
    if (remaining < 500) {
      trace.push({ provider: name, outcome: 'skipped', reason: 'time budget used up' });
      throw new UpstreamError('time budget used up');
    }
    const timeoutMs = Math.min(p.timeoutMs, Math.floor(remaining));
    const t0 = performance.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      let raw;
      if (simulate && name === ORDER[0]) {
        if (simulate === 'timeout') { await new Promise(r => setTimeout(r, 50)); const e = new Error('simulated timeout'); e.name = 'AbortError'; throw e; }
        if (simulate === 'error') throw new UpstreamError('simulated HTTP 503 from upstream', 503);
        if (simulate === 'bad-payload') raw = { unexpected: true };
      }
      if (!raw) {
        const res = await fetch(p.buildUrl(query), { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT }, signal: ctrl.signal });
        if (!res.ok) throw new UpstreamError('HTTP ' + res.status, res.status);
        raw = await res.json();
      }
      const upstreamMs = performance.now() - t0;
      const mapped = p.map(raw);
      trace.push({ provider: name, attempt: attempt + 1, outcome: 'ok', upstreamMs: Math.round(upstreamMs) });
      recordSuccess(name);
      return { ...mapped, upstreamMs };
    } catch (e) {
      const upstreamMs = performance.now() - t0;
      const reason = e.message === 'simulated timeout' ? 'simulated timeout'
        : e.name === 'AbortError' ? 'timeout after ' + timeoutMs + ' ms' : e.message;
      trace.push({ provider: name, attempt: attempt + 1, outcome: 'failed', reason, upstreamMs: Math.round(upstreamMs) });
      lastErr = e;
      if (e instanceof MappingError || (e.status && e.status < 500)) break;
    } finally { clearTimeout(timer); }
  }
  recordFailure(name);
  throw lastErr;
}

function validate(params) {
  const q = clean(params.q);
  const errors = [];
  if (!q) errors.push('q is required');
  if (q.length > 200) errors.push('q must be 200 characters or fewer');
  let limit = parseInt(params.limit || '10', 10);
  if (!Number.isFinite(limit) || limit < 1) limit = 10;
  limit = Math.min(limit, 20);
  const lang = params.lang === 'ar' ? 'ar' : 'en';
  const simulate = ['timeout', 'error', 'bad-payload'].includes(params.simulate) ? params.simulate : null;
  return { errors, query: { q, limit }, lang, simulate };
}

async function search(params) {
  const requestId = crypto.randomUUID();
  const started = performance.now();
  const deadline = started + TOTAL_BUDGET_MS;
  const { errors, query, lang, simulate } = validate(params);
  if (errors.length) return { status: 400, body: { requestId, status: 'invalid-request', errors } };
  const trace = [];
  let upstreamTotal = 0;
  for (const name of ORDER) {
    try {
      const r = await callProvider(name, query, simulate, trace, deadline);
      upstreamTotal = trace.reduce((s, t) => s + (t.upstreamMs || 0), 0);
      const totalMs = performance.now() - started;
      return {
        status: 200,
        body: {
          requestId,
          status: name === ORDER[0] ? 'ok' : 'degraded-fallback',
          query: { ...query, lang },
          source: { id: name, label: PROVIDERS[name].label },
          total: r.total,
          records: r.records,
          timing: { totalMs: Math.round(totalMs), upstreamMs: Math.round(upstreamTotal), middleTierMs: Math.round(totalMs - upstreamTotal) },
          trace,
          circuit: breakerSnapshot(),
        },
      };
    } catch (_) { /* try the next provider */ }
  }
  upstreamTotal = trace.reduce((s, t) => s + (t.upstreamMs || 0), 0);
  const totalMs = performance.now() - started;
  return {
    status: 200,
    body: {
      requestId,
      status: 'unavailable',
      query: { ...query, lang },
      total: 0,
      records: [],
      message: {
        en: 'Search sources are not responding right now. Try again shortly, or ask a librarian.',
        ar: 'مصادر البحث لا تستجيب حاليًا. يُرجى المحاولة بعد قليل، أو التواصل مع أمين المكتبة.',
      },
      referral: 'https://openlibrary.org/search?q=' + encodeURIComponent(query.q),
      timing: { totalMs: Math.round(totalMs), upstreamMs: Math.round(upstreamTotal), middleTierMs: Math.round(totalMs - upstreamTotal) },
      trace,
      circuit: breakerSnapshot(),
    },
  };
}

function health() {
  return {
    status: 'ok',
    service: 'qnl-integration-demo middle tier',
    version: '1.2.0',
    providers: ORDER.map(n => ({ id: n, label: PROVIDERS[n].label, timeoutMs: PROVIDERS[n].timeoutMs, retries: PROVIDERS[n].retries })),
    settings: { totalBudgetMs: TOTAL_BUDGET_MS, breakerThreshold: BREAKER_THRESHOLD, breakerCooldownMs: BREAKER_COOLDOWN_MS },
    circuit: breakerSnapshot(),
    time: new Date().toISOString(),
  };
}

module.exports = { search, health, _internals: { PROVIDERS, validate, breakers } };
