// Vercel Function for every /api/* request (routed here by vercel.json).
// The NestJS API is compiled to apps/api/dist by scripts/vercel-build.cjs.
module.exports = require('../apps/api/dist/serverless.js').default;
