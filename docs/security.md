# Take a Number: security and threat model

This document states what is worth protecting, who might take it, and for each realistic attack the control that stops it and the test that proves the control works. A control without a test is a claim.

## 1. What is worth protecting

- **A ticket token.** It proves "I hold ticket 47 in this queue". Anyone holding the token can leave the line, mark themselves late, or read the position. They cannot see anyone else's name and cannot change any other ticket.
- **A staff session.** Owner, manager and agent sessions can change configuration and move other people's tickets. An agent who is not an owner must not be able to add staff, read another location's analytics, or delete the business.
- **A display token.** It reads one location's public board. It must not read waiting times, names, analytics or any other location.
- **An API key.** Read or write scope over one business's queues.
- **A webhook secret.** It signs outgoing events; without it a receiver cannot tell a real event from a forged one.
- **Passkey credentials and recovery codes.** Losing either loses the account.
- **Business data across tenants.** One business's tickets, staff and analytics must be unreadable from another.

What is deliberately not protected: a customer's first name is optional and is seen by staff; positions and numbers are visible to anyone standing in the room.

## 2. Who might attack

A bored visitor with a browser; someone scripting joins to fill a queue; a competitor wanting another business's numbers; a curious customer who edits a request; a receiver of a webhook who wonders what else the sender will fetch; a former staff member with a stale session; a person who finds a printed invite link.

## 3. Threats, controls and tests

### 3.1 Forging or guessing a ticket token

A token is a signed value: `base64url(payload).base64url(HMAC-SHA256(payload, TICKET_KEY))`, where the payload is `{t, l, s, n, iat, exp}` — ticket id, location id, service id, number, issued time, expiry — and `exp` is the service's closing time plus two hours. `TICKET_KEY` is a 32-byte secret in the Worker's environment, rotated only by invalidating live tokens, which is acceptable because a ticket lives for a day.

A forged token fails the signature check. A guessed one is a 128-bit random id inside a signed envelope, so guessing is not the weak point. The signature is checked before the token is used for anything, including a socket upgrade. The token is also checked against the object's storage, so a valid signature for a ticket that was already finished does not resurrect it.

*Test:* a worker test takes a valid token, changes one character of the payload, keeps the signature, and expects 401 on every route that accepts a token. A second test signs a token for ticket 47 with the wrong key and expects 401. A third replays a correctly signed token after the ticket is served and expects 410.

### 3.2 Reading another business's data

Every D1 query is written with a `business_id` predicate taken from the session, never from the request. The role middleware resolves the session to `(business_id, staff_id, role)` and puts it on the context; route handlers read it from there and cannot be handed a business id by the client. Object ids are derived from `locationId` after that check, so a caller cannot address an object belonging to someone else. A location id in a URL is verified to belong to the session's business before any object call.

*Test:* the role matrix test seeds two complete businesses, then walks every route as every role of business A with business B's ids substituted in the path, the query and the body. Every one must return 403 or 404, never 200, and the test asserts business B's row counts and object state are unchanged afterwards.

### 3.3 A display token used for anything else

A display token is random, stored only as a hash, and scoped in the database to one location. The only route that accepts it is the board socket and the board's initial snapshot. The middleware that resolves it returns a role of `display` with a single location and no business-wide permissions, so every other route's role check fails. The socket handler sends the display payload shape, which contains only counters, numbers and the open state — a different code path from the customer and staff shapes, so a display cannot receive a staff message even by subscribing to the wrong channel.

*Test:* a worker test uses a display token against every staff and admin route and expects 403; it then connects a display socket and asserts the first message has no `first_name`, no `wait_seconds`, no `note` and contains only the keys in the display shape, checked as an exact key set rather than a spot check.

### 3.4 Scripted mass joining

Three layers. Turnstile on the join form, site key and secret in the environment, verified server-side with the visitor's address, and required. The rate limiting binding as a coarse first filter per address. A strict per-address and per-device counter in the Durable Object, because the binding is approximate and per-location: five joins per address per ten minutes, and one open ticket per device per service. Capacity per day, per service, as a hard stop. The join route also refuses when the queue is paused or the location is closed, before any write.

*Test:* a worker test issues twenty joins from one address in a minute and expects five 200s and fifteen 429s, and asserts the object's ticket count rose by exactly five. A second test joins with a missing or invalid Turnstile response and expects 400 with no ticket created. A third joins the same device twice and expects the same ticket back, not a second one.

### 3.5 A customer replaying an old socket message

Client-to-server socket messages are commands, not state. Each carries the last sequence number the client has seen; the object ignores any command whose sequence is older than the object's current one, so a replayed "leave" or a replayed "markLate" does nothing. Commands are also checked against the socket's identity: a socket authenticated as ticket 47 may only act on ticket 47, and the object never takes a ticket id from the message body.

*Test:* an integration test sends a valid `leave` for ticket 47 at sequence 12, then resends the same frame after the object has reached sequence 14, and asserts the ticket state and the sequence are unchanged. A second test signs in as ticket 47 and sends `leave` with `ticketId` set to another waiting ticket, and asserts that other ticket is untouched.

### 3.6 Push subscriptions used to send unwanted notifications

A push subscription is accepted only alongside a valid ticket token, and is stored against that ticket id. The object sends only to subscriptions belonging to tickets in its own queue, and only for the two events in the spec: nearly up, and called. The endpoint is checked against an allow-list of push services — `fcm.googleapis.com`, `updates.push.services.mozilla.com`, `*.notify.windows.com`, `web.push.apple.com` — so the endpoint cannot be pointed at an arbitrary host to make Cloudflare issue requests. Subscriptions are deleted when the ticket ends and when a push fails with 404 or 410.

*Test:* an integration test posts a subscription with an endpoint on an unlisted host and expects 400. A second test finishes a ticket and asserts its subscriptions are gone. A third asserts that a ticket in queue A cannot produce a push to a subscription stored for queue B, because the subscription rows are only readable through the object that owns them.

### 3.7 Invite links leaking

An invite is a random 32-byte token, stored as a hash, single use, expiring after seven days, and bound to a business, a role and optionally a set of services. Accepting it requires signing in with a passkey first, so a leaked link alone does not create an account; it only lets the holder register. An owner can revoke an unaccepted invite. The audit log records creation, acceptance and revocation with the actor. The token carries no business id or role in readable form.

*Test:* a worker test accepts an invite twice and expects the second attempt to fail with 410. A second test sets `expires_at` in the past and expects 410. A third accepts an invite for business A while signed in as a member of business B and expects 409, with no new staff row in either business.

### 3.8 Webhook endpoints used to probe internal addresses

A webhook URL must be `https`, must have a hostname that is not an IP literal, must not resolve to a private, loopback, link-local, carrier-grade NAT or cloud metadata address. The hostname is resolved through DNS over HTTPS against `1.1.1.1` before the first delivery and cached for five minutes; every address returned must pass the check. Redirects are not followed. Timeouts are five seconds, the body is capped, and the response is read with a cap. Failures are counted, and an endpoint that fails fifty times in a row is disabled with a note in the audit log.

The honest limit: Cloudflare Workers cannot pin the connection to a resolved address, so there is a narrow window where a name resolves to a public address during the check and to a private one a moment later. Workers cannot open connections to private addresses in any case; the check is the second line, and the runtime's egress restriction is the first.

*Test:* worker tests submit webhook URLs for `http://example.com`, `https://127.0.0.1/hook`, `https://169.254.169.254/latest/meta-data`, `https://10.0.0.5/`, `https://[::1]/` and a hostname whose DoH answer is `192.168.1.1`, and expect 400 for each. A separate test asserts redirects are not followed by serving a 302 to a private address and expecting the delivery to be recorded as failed with no second request.

### 3.9 Stored text that carries HTML

Every string a person types — a first name, a service name, a note, a location name, an API key name — is validated with a schema that caps length and strips control characters, and is stored as-is. It is rendered through React, which escapes by default; `dangerouslySetInnerHTML` appears nowhere, and a lint rule rejects it. The Content-Security-Policy has no `unsafe-inline` for scripts, so an injected `<script>` cannot run even if it reached the document. CSV export quotes and prefixes any field beginning with `=`, `+`, `-` or `@`, so a name cannot become a formula.

*Test:* an end-to-end test sets a staff name to `<img src=x onerror=alert(1)>` and a note to the same, then asserts the console shows that text literally, that no dialog appeared, and that the page has no `onerror` handler and no injected element. A separate test asserts the CSV cell is quoted and prefixed.

### 3.10 A lost passkey

Every staff account can hold several passkeys, and a warning appears when only one is registered. Nine recovery codes are generated at setup and when an owner asks for more, each shown once, stored as SHA-256 hashes, and each usable once. Using one signs the person in for fifteen minutes through a restricted session that can only register a new passkey. An owner can remove a lost passkey for a staff member, which requires the owner's own passkey. Sessions are revocable per device, and revoking them is one click in admin.

*Test:* a worker test consumes a recovery code twice and expects the second to fail. A second test asserts the restricted session cannot call any route except passkey registration. A third removes a passkey and asserts that a session created with it is revoked.

### 3.11 A stale session

Sessions are rows, not self-contained tokens, and are hashed at rest. They expire after twelve hours of use or seven days idle, whichever comes first, and are deleted when a staff member is disabled or removed. Passkey verification bumps a per-staff `credential_version`, and a session records the version it was created with, so removing a credential invalidates sessions that relied on it.

*Test:* a worker test removes a staff member and asserts every route returns 401 with their cookie. A second test moves `expires_at` into the past and expects 401.

### 3.12 Cross-site request forgery

Cookies are `HttpOnly`, `Secure` and `SameSite=Lax`. Every state-changing request also checks the `Origin` header against an allow-list of the deployed origin and localhost in development, and refuses with 403 when it is missing or wrong. Socket upgrades check `Origin` too, because a WebSocket upgrade is not covered by the cookie's SameSite rule.

*Test:* a worker test sends a POST with a valid session cookie and `Origin: https://evil.example` and expects 403. A second test omits `Origin` and expects 403. A third attempts a socket upgrade with a foreign origin and expects 403 before any upgrade.

### 3.13 Injection in SQL

Drizzle parameterizes every value. The raw SQL inside the Durable Object uses bound parameters throughout; no query is built by concatenating a person's text. The one place a pattern is built is a search box for the audit log, and there the value is escaped for `LIKE` and length-capped.

*Test:* worker tests submit `' OR 1=1 --`, `"; DROP TABLE ticket; --` and a `LIKE` wildcard payload as a location name, a note and an audit search, and assert 200 or 400 with the table still present and the row count correct.

### 3.14 Denial of wallet

The free plan has hard daily caps, and hitting them takes the site down until midnight UTC. The controls aim at staying inside them. The join route is rate limited at three layers. The demo business is generated inside its own object by an alarm, bounded to twenty simulated tickets a day, and resets. The analytics roll-up runs as SQL. Every route that writes has a limit. Sockets reconnect with backoff capped at thirty seconds, so a flapping connection cannot spin. There is no route that fans out to an outside service without an allow-list.

*Test:* a load test opens one thousand sockets and records the object request count for a scripted sequence of calls. A CI check fails if the demo generator's daily budget exceeds its configured cap, measured in a test that runs a simulated day.

## 4. Headers on every response

- `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' wss://<host>; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'`
- `Strict-Transport-Security: max-age=31536000; includeSubDomains`
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`
- `Cross-Origin-Opener-Policy: same-origin`

A test asserts all six on an HTML response, on an API response and on a 404.

## 5. Sessions and secrets

Cookies: `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, and `__Host-` prefixed where the name allows it. Never readable from JavaScript.

Secrets in the Worker environment: `TICKET_KEY`, `SESSION_PEPPER`, `TURNSTILE_SECRET`, `VAPID_PRIVATE_KEY`, `VAPID_PUBLIC_KEY`, `WEBHOOK_SIGNING_FALLBACK`. A test builds the client bundle and fails if any of the secret names appears in it, or if a string matching a 32-byte base64 value appears in a script chunk.

No secret is logged. Logs record a request id, a route, a status code, a duration and a business id, and nothing else: no names, no notes, no tokens, no addresses.

## 6. Privacy statement

The product has a privacy section that states, in full:

- The business sees the first name a customer chooses to give, which is optional, and the number. Nothing else about the customer.
- Cloudflare sees the request, as any host does. Turnstile sees the interaction that proves the visitor is a person.
- A push subscription goes to the browser's own push service (Google, Mozilla, Microsoft or Apple, depending on the browser) so that a notification can be delivered. The subscription lives as long as the ticket and is deleted when it ends.
- No analytics, advertising or tracking script is loaded, by anyone, on any page.
- The business can export its own tickets and delete its own business.

A Playwright test records every network request during a full customer visit and fails if any host that is not the site itself, the Turnstile frame or the push service appears.

## 7. Red team, run before release

Each attempt is reproduced, written down with the request that triggered it, and either fixed at the root with a regression test or recorded here as accepted risk with the reason.

1. Read another business's tickets, staff list and analytics by changing ids in paths, queries and bodies.
2. Authenticate a socket with a token for a different queue, a finished ticket, a forged signature, or no token.
3. Forge a ticket token with the wrong key, an extended expiry and a changed number.
4. Use a display token on every staff and admin route and on a staff socket.
5. Point a webhook at loopback, at cloud metadata, at a private range, at a redirect and at a slow server.
6. Join three hundred times from one address and from many addresses behind one device id.
7. Replay socket commands, out of order and after the fact.
8. Inject SQL, HTML and CSV formulas through every text field.
9. Search the client bundle and every response for a secret.
10. Exhaust the demo generator and count object requests against the daily cap.

## 8. Accepted risks

- A customer who clears their browser storage can join the same queue again as a new device, within the address rate limit. Stopping that needs a phone number or an account, and the plan rules both out.
- A person with a valid ticket token on a shared phone can control that ticket. This is the design: the token is the ticket.
- The workers.dev domain is not the owner's preferred domain, and anyone can reach it. Nothing on it is private without a session.
