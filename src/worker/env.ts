/**
 * Bindings the Worker expects. The names here must match wrangler.jsonc, because
 * a binding that exists in one and not the other fails at runtime, not at build.
 */
export interface Env {
  DB: D1Database;
  APP_ORIGIN: string;
  TICKET_KEY: string;
  SESSION_PEPPER: string;
  TURNSTILE_SITE_KEY: string;
  TURNSTILE_SECRET: string;
  /** Web Push keys. The public one ships to the browser, the private one never does. */
  VAPID_PUBLIC_KEY: string;
  VAPID_PRIVATE_KEY: string;
  VAPID_SUBJECT: string;
  SIGN_IN_LIMIT: RateLimit;
  INVITE_LIMIT: RateLimit;
  JOIN_LIMIT: RateLimit;
  WRITE_LIMIT: RateLimit;
  /** One object per location: the live queue and its sequence number. */
  LOCATION: DurableObjectNamespace;
  /** Injected by Cloudflare per deployment; absent in local dev and tests. */
  CF_VERSION_METADATA?: { id: string };
}

export type Role = 'owner' | 'manager' | 'agent';

/** Who is making the request, resolved from the session cookie. */
export interface Principal {
  staffId: string;
  businessId: string;
  role: Role;
  sessionId: string;
  /** True for a session opened with a recovery code: passkey registration only. */
  restricted: boolean;
}

export interface AppBindings {
  Bindings: Env;
  Variables: {
    principal?: Principal;
    /** Set by the bearer-key check on the versioned API, and nowhere else. */
    api?: { businessId: string; keyId: string; scope: 'read' | 'write' };
    requestId: string;
  };
}
