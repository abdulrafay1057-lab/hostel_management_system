// Vercel's Express project entry. The app performs transaction, index,
// counter, housing, and identity readiness checks before serving requests.
require('express');
module.exports = require('./backend/server').app;
