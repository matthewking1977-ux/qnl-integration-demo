const { health } = require('../../lib/middletier');
const { authorise, send } = require('../../lib/gateway');

// GET /api/v1/health — public: overall status and version. With a valid X-API-Key:
// provider settings and circuit-breaker state too. A wrong key gets 403.
module.exports = (req, res) => {
  const auth = authorise(req, res, { optional: true });
  if (!auth) return;
  send(res, 200, health({ detailed: !!auth.key }));
};
