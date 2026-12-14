const { search } = require('../../lib/middletier');
const { authorise, limitVisitor, send, queryOf } = require('../../lib/gateway');
const { respond } = require('../v1/search');

// Server route used by the demo homepage. The browser calls this route; the route calls the
// API with the site key from a Vercel environment variable, so no key ever reaches the browser.
// Each visitor is limited to 60 requests a minute (the 10-request timing sample fits easily).
module.exports = async (req, res) => {
  if (req.method !== 'GET') return send(res, 405, { status: 'method-not-allowed' }, { Allow: 'GET' });
  if (!limitVisitor(req, res, 60)) return;
  req.headers['x-api-key'] = process.env.QNL_SITE_API_KEY || '';
  const auth = authorise(req, res);
  if (!auth) return;
  return respond(res, await search(queryOf(req), { allowSimulate: auth.key.simulate }), 'site');
};
