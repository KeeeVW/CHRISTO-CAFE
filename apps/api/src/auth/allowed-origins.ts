export const DEFAULT_WEB_ORIGIN = 'http://localhost:5800';

export function allowedOrigins(webOrigin = DEFAULT_WEB_ORIGIN): string[] {
  let parsed: URL;
  try {
    parsed = new URL(webOrigin);
  } catch {
    parsed = new URL(DEFAULT_WEB_ORIGIN);
  }
  const protocol = parsed.protocol;
  const port = parsed.port || (protocol === 'https:' ? '443' : '80');
  const omitDefault =
    (protocol === 'http:' && port === '80') ||
    (protocol === 'https:' && port === '443');
  const hosts = new Set<string>([parsed.hostname, 'localhost', '127.0.0.1', '[::1]']);
  const origins = new Set<string>();
  for (const host of hosts) {
    origins.add(omitDefault ? `${protocol}//${host}` : `${protocol}//${host}:${port}`);
  }
  origins.add(`${protocol}//${parsed.host}`);
  return [...origins];
}

export function isLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const hostname = hostHeader.trim().toLowerCase()
    .replace(/^\[/, '')
    .replace(/\]:\d+$/, '')
    .replace(/\]$/, '')
    .split(':')[0];
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
}

export function isAllowedMutatingOrigin(
  originHeader: string | undefined,
  hostHeader: string | undefined,
  webOrigin = process.env.WEB_ORIGIN ?? DEFAULT_WEB_ORIGIN,
): boolean {
  const allowed = new Set(allowedOrigins(webOrigin));
  if (originHeader) return allowed.has(originHeader) || isSameOrigin(originHeader, hostHeader);
  return isLoopbackHostHeader(hostHeader);
}

/** The page and the API share one address (the hosted deployment serves both). */
function isSameOrigin(originHeader: string, hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  try {
    return new URL(originHeader).host === hostHeader.trim().toLowerCase();
  } catch {
    return false;
  }
}
