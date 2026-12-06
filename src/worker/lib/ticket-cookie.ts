import { readCookie } from './session';

/**
 * The ticket token lives in an HttpOnly cookie rather than in local storage:
 * the page never needs to read it, and a script injected into the page cannot
 * steal someone's place in line. The path keeps it off every route but the API
 * that answers for this ticket.
 */
const TICKET_COOKIE = 'tan_ticket';

export function ticketCookie(appOrigin: string, token: string): string {
  const secure = appOrigin.startsWith('https://') ? '; Secure' : '';
  return `${TICKET_COOKIE}=${token}; HttpOnly${secure}; SameSite=Strict; Path=/api; Max-Age=${12 * 3600}`;
}

export function readTicketToken(request: Request): string | null {
  return readCookie(request, TICKET_COOKIE);
}
