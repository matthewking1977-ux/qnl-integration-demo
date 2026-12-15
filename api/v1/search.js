const { search } = require('../../lib/middletier');
const { authorise, send, queryOf } = require('../../lib/gateway');

// GET /api/v1/search — requires X-API-Key; rate limited per key.
module.exports = async (req, res) => {
  if (req.method !== 'GET') {
    return send(res, 405, { status: 'method-not-allowed', message: { en: 'This is a read-only integration.', ar: 'هذا تكامل للقراءة فقط.' } }, { Allow: 'GET' });
  }
  const auth = authorise(req, res);
  if (!auth) return;
  return respond(res, await search(queryOf(req), { allowSimulate: auth.key.simulate }), auth.key.name);
};

/** Shared by the public API and the site's own server route. */
function respond(res, { status, body }, keyName) {
  const headers = { 'X-Request-Id': body.requestId };
  if (body.timing) headers['Server-Timing'] = `upstream_ms;dur=${body.timing.upstream_ms}, middletier_ms;dur=${body.timing.middletier_ms}, total_ms;dur=${body.timing.total_ms}`;
  if (status === 503) headers['Retry-After'] = '30';
  // One structured line per request: request ID, key, status, timing, trace and the query text.
  console.log(JSON.stringify({ evt: 'search', requestId: body.requestId, key: keyName, httpStatus: status, status: body.status, q: body.query ? String(body.query.q).slice(0, 200) : undefined, timing: body.timing, trace: body.trace }));
  send(res, status, body, headers);
}
module.exports.respond = respond;
