// CHRISTO CAFE local web server.
//
// Serves the production frontend build and forwards /api requests to the local
// API, so the browser only ever talks to one origin (http://localhost:5800).
// It has no dependencies beyond Node.js so it runs both from the source tree and
// from the standalone package.
//
// Environment:
//   CHRISTO_CAFE_WEB_ROOT  folder containing index.html
//                          (source tree: apps/web/dist; package: app/dist/public)
//   WEB_HOST / WEB_PORT    listen address (default 127.0.0.1:5800)
//   API_PORT               local API port (default 3100)
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const root = path.resolve(process.env.CHRISTO_CAFE_WEB_ROOT || path.join(__dirname, '../dist/public'));
const apiHost = '127.0.0.1';
const apiPort = Number(process.env.API_PORT || 3100);
const webPort = Number(process.env.WEB_PORT || 5800);
const webHost = process.env.WEB_HOST || '127.0.0.1';

if (!fs.existsSync(path.join(root, 'index.html'))) {
  console.error(`CHRISTO CAFE frontend build was not found at ${root}. Build the application first.`);
  process.exit(1);
}

const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff2': 'font/woff2',
};

// Everything the page needs is served from this computer; the policy also blocks
// any accidental request to an external host.
const securityHeaders = {
  'content-security-policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; '),
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'SAMEORIGIN',
};

function proxyApi(request, response) {
  const upstream = http.request({
    hostname: apiHost,
    port: apiPort,
    method: request.method,
    path: request.url,
    headers: { ...request.headers, host: `${apiHost}:${apiPort}` },
  }, (upstreamResponse) => {
    response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
    upstreamResponse.pipe(response);
  });

  upstream.setTimeout(120_000, () => upstream.destroy(new Error('API request timed out')));
  upstream.on('error', () => {
    if (!response.headersSent) {
      // The frontend treats this header as "local server unreachable" and switches
      // to its offline queue instead of showing a generic request failure.
      response.writeHead(502, {
        'content-type': 'application/json; charset=utf-8',
        'x-christo-cafe-proxy': 'api-unreachable',
      });
    }
    response.end(JSON.stringify({ statusCode: 502, message: 'The CHRISTO CAFE API is not running on this computer.' }));
  });
  request.pipe(upstream);
}

function serveFile(request, response, filePath) {
  const extension = path.extname(filePath).toLowerCase();
  const name = path.basename(filePath);
  const revalidate = extension === '.html' || extension === '.webmanifest'
    || ['sw.js', 'dev-sw.js', 'sw-custom.js'].includes(name) || name.startsWith('workbox-');
  response.writeHead(200, {
    ...securityHeaders,
    'content-type': mimeTypes[extension] ?? 'application/octet-stream',
    'cache-control': revalidate ? 'no-cache' : 'public, max-age=31536000, immutable',
  });
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  fs.createReadStream(filePath)
    .on('error', () => response.destroy())
    .pipe(response);
}

const server = http.createServer((request, response) => {
  if (request.url === '/api' || request.url?.startsWith('/api/')) {
    proxyApi(request, response);
    return;
  }

  if (!['GET', 'HEAD'].includes(request.method ?? '')) {
    response.writeHead(405, { allow: 'GET, HEAD' });
    response.end();
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
  } catch {
    response.writeHead(400);
    response.end();
    return;
  }

  const candidate = path.resolve(root, `.${pathname}`);
  if (candidate !== root && !candidate.startsWith(`${root}${path.sep}`)) {
    response.writeHead(403);
    response.end();
    return;
  }

  fs.stat(candidate, (error, stats) => {
    if (!error && stats.isFile()) {
      serveFile(request, response, candidate);
      return;
    }
    if (path.extname(pathname)) {
      response.writeHead(404, securityHeaders);
      response.end();
      return;
    }
    // Client-side routes (/pos, /sales, ...) all load the single-page app.
    serveFile(request, response, path.join(root, 'index.html'));
  });
});

server.on('error', (error) => {
  const reason = error.code === 'EADDRINUSE' ? 'the port is already in use' : error.message;
  console.error(`CHRISTO CAFE frontend could not listen on ${webHost}:${webPort}: ${reason}`);
  process.exit(1);
});

server.listen(webPort, webHost, () => {
  console.info(`CHRISTO CAFE frontend serving ${root} on http://${webHost}:${webPort} (API on ${apiHost}:${apiPort})`);
});

function stop() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3_000).unref();
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);
