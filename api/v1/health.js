const { health } = require('../../lib/middletier');

module.exports = (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json(health());
};
