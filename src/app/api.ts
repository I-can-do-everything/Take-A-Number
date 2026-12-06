/**
 * The server writes its messages for people, so the client shows them as-is.
 * The status is kept because a finished ticket and a bad token are both
 * refusals a screen has to tell apart.
 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number = 0,
  ) {
    super(message);
  }
}

function readError(payload: unknown): string | null {
  if (typeof payload === 'object' && payload !== null && 'error' in payload) {
    const value = (payload as { error?: unknown }).error;
    if (typeof value === 'string') return value;
  }
  return null;
}

export async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(path, { credentials: 'same-origin' });
  const payload: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new ApiError(readError(payload) ?? 'Something went wrong. Try again.', response.status);
  }
  return payload as T;
}

export async function post<T>(path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method: 'POST', credentials: 'same-origin' };
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }

  const response = await fetch(path, init);
  const payload: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new ApiError(readError(payload) ?? 'Something went wrong. Try again.', response.status);
  }
  return payload as T;
}
