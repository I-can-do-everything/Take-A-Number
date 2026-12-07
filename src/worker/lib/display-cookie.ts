import { readCookie } from './session';

/**
 * A display token is held by one device on one wall. It lives in an HttpOnly
 * cookie scoped to the API, so a person who opens the display page in a browser
 * cannot read it out of the page, and the token never reaches a staff route.
 */
const DISPLAY_COOKIE = 'tan_display';

export function displayCookie(appOrigin: string, token: string): string {
  const secure = appOrigin.startsWith('https://') ? '; Secure' : '';
  return `${DISPLAY_COOKIE}=${token}; HttpOnly${secure}; SameSite=Strict; Path=/api; Max-Age=${365 * 24 * 3600}`;
}

export function readDisplayToken(request: Request): string | null {
  return readCookie(request, DISPLAY_COOKIE);
}
