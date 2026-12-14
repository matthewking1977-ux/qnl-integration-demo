const { search } = require('../../lib/middletier');

module.exports = async (req, res) => {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ status: 'method-not-allowed', message: 'This is a read-only integration.' });
  }
  const { status, body } = await search(req.query || {});
  res.setHeader('X-Request-Id', body.requestId);
  if (body.timing) {
    res.setHeader('Server-Timing', `upstream;dur=${body.timing.upstreamMs}, middletier;dur=${body.timing.middleTierMs}, total;dur=${body.timing.totalMs}`);
  }
  const cacheable = body.status === 'ok' && !(req.query && req.query.simulate);
  res.setHeader('Cache-Control', cacheable ? 'public, s-maxage=60, stale-while-revalidate=120' : 'no-store');
  console.log(JSON.stringify({ evt: 'search', requestId: body.requestId, status: body.status, timing: body.timing, trace: body.trace }));
  res.status(status).json(body);
};
