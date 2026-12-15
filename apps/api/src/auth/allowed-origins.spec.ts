import {
  allowedOrigins,
  isAllowedMutatingOrigin,
} from './allowed-origins';

describe('allowedOrigins', () => {
  it('accepts localhost and loopback variants of the configured web origin', () => {
    const origins = allowedOrigins('http://localhost:5800');
    expect(origins).toEqual(expect.arrayContaining([
      'http://localhost:5800',
      'http://127.0.0.1:5800',
      'http://[::1]:5800',
    ]));
  });
});

describe('isAllowedMutatingOrigin', () => {
  it('accepts 127.0.0.1 when WEB_ORIGIN is localhost', () => {
    expect(isAllowedMutatingOrigin(
      'http://127.0.0.1:5800',
      '127.0.0.1:5800',
      'http://localhost:5800',
    )).toBe(true);
  });

  it('rejects a non-local origin', () => {
    expect(isAllowedMutatingOrigin(
      'https://example.com',
      'localhost:5800',
      'http://localhost:5800',
    )).toBe(false);
  });

  it('accepts a page served from the same address as the API (hosted deployment)', () => {
    expect(isAllowedMutatingOrigin(
      'https://christo-cafe.vercel.app',
      'christo-cafe.vercel.app',
      'http://localhost:5800',
    )).toBe(true);
  });

  it('rejects another site even when it targets the hosted address', () => {
    expect(isAllowedMutatingOrigin(
      'https://evil.example',
      'christo-cafe.vercel.app',
      'http://localhost:5800',
    )).toBe(false);
  });

  it('allows same-computer requests that omit Origin', () => {
    expect(isAllowedMutatingOrigin(undefined, '127.0.0.1:3100', 'http://localhost:5800')).toBe(true);
  });
});
