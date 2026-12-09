import { reportServerReachable, reportServerUnreachable } from './connectivity';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Status used for "the local CHRISTO CAFE server could not be reached". */
export const SERVER_UNREACHABLE = 0;

export const SERVER_UNREACHABLE_MESSAGE =
  'Cannot reach the CHRISTO CAFE server on this computer. Start the application with the CHRISTO CAFE shortcut and try again. An internet connection is not required.';

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      ...options,
      credentials: 'include',
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
    });
  } catch {
    reportServerUnreachable();
    throw new ApiError(SERVER_UNREACHABLE_MESSAGE, SERVER_UNREACHABLE);
  }

  // The local web server answers for the API when the API process is not running.
  if (response.headers.get('x-christo-cafe-proxy') === 'api-unreachable') {
    reportServerUnreachable();
    throw new ApiError(SERVER_UNREACHABLE_MESSAGE, SERVER_UNREACHABLE);
  }
  reportServerReachable();

  if (response.status === 204) return undefined as T;
  const contentType = response.headers.get('content-type') ?? '';
  const payload: unknown = contentType.includes('application/json')
    ? await response.json()
    : await response.text();
  if (!response.ok) {
    throw new ApiError(errorMessage(payload, response.status), response.status);
  }
  return payload as T;
}

function errorMessage(payload: unknown, status: number): string {
  if (typeof payload === 'object' && payload !== null && 'message' in payload) {
    const { message } = payload as { message: unknown };
    if (Array.isArray(message)) return message.map(String).join('. ');
    if (typeof message === 'string' && message) return message;
  }
  return `Request failed (${status})`;
}
