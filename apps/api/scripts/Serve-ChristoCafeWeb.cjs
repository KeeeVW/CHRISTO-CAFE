const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const root = path.resolve(__dirname, '../dist/public');
const apiPort = Number(process.env.API_PORT ?? 3100);
const webPort = Number(process.env.WEB_PORT ?? 5800);
const webHost = process.env.WEB_HOST ?? '127.0.0.1';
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

function proxyApi(request, response) {
  const upstream = http.request({
    hostname: '127.0.0.1',
    port: apiPort,
    method: request.method,
    path: request.url,
    headers: { ...request.headers, host: `127.0.0.1:${apiPort}` },
  }, (upstreamResponse) => {
    response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
    upstreamResponse.pipe(response);
  });

  upstream.on('error', () => {
    if (!response.headersSent) response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('CHRISTO CAFE API is unavailable.');
  });
  request.pipe(upstream);
}

function serveFile(request, response, filePath) {
  const extension = path.extname(filePath).toLowerCase();
  response.setHeader('content-type', mimeTypes[extension] ?? 'application/octet-stream');
  response.setHeader(
    'cache-control',
    extension === '.html' || ['sw.js', 'dev-sw.js'].includes(path.basename(filePath))
      ? 'no-cache'
      : 'public, max-age=31536000, immutable',
  );
  if (request.method === 'HEAD') {
    response.writeHead(200);
    response.end();
    return;
  }
  fs.createReadStream(filePath)
    .on('error', () => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    })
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
      response.writeHead(404);
      response.end();
      return;
    }

    serveFile(request, response, path.join(root, 'index.html'));
  });
});

server.listen(webPort, webHost);
server.on('error', (error) => {
  console.error(`CHRISTO CAFE frontend failed to listen on ${webHost}:${webPort}: ${error.message}`);
  process.exitCode = 1;
});

function stop() {
  server.close(() => process.exit(0));
}

process.on('SIGINT', stop);
process.on('SIGTERM', stop);
