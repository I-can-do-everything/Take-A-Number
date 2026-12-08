# Take a Number: product spec

Take a Number is a virtual waiting line for a place where people queue. A customer scans a code at the door, gets a number on their phone and watches their place move while they wait somewhere else. Staff call the next person from a console. A screen on the wall shows who is being served.

This document is the source of truth for what is built. It gives the screens, their states and their copy, the queue rules as an exact state machine, and the data model. Where a rule here disagrees with the code, the code is wrong.

## 1. The three-screen demo

The demo is the product's front door, so it is described first. Everything else in this document exists to make these three screens true.

A visitor opens the landing page and presses "Open the demo". The page shows three panes side by side: a phone-shaped customer view, a laptop-shaped console and a wide wall display. All three talk to one demo business, the Barrow Street Barber Shop, with two services and two counters, and a queue that already has four people in it.

- The phone pane holds ticket B-006, fifth in line. It reads "Barber chair, number B-006", "Two ahead of you", "About 10 to 15 minutes".
- The console pane shows the waiting list: B-007, B-008, B-009 and the demo customer's B-006, with two counters, chair 1 serving B-004 and chair 2 serving B-005. One primary button reads "Call next".
- The display pane shows "Now serving" with B-004 at chair 1 and B-005 at chair 2, and "Next" with B-006, B-007, B-008.

The visitor presses "Call next" on the console. Within a fraction of a second, all three panes change. The console shows B-006 at chair 1 with the buttons "Serve", "Recall", "No-show" and "Add a note". The phone pane turns into a called ticket: the number fills the screen, the words "It is your turn" appear, and it says "Go to chair 1". The display shows B-006 at chair 1 and B-007 first in the next list. The visitor can press "Serve" and watch the ticket close, or leave the demo and come back later to find it reset.

The demo resets itself every ten minutes and on every visit to the landing page. It cannot be used to store anything, and it never sends notifications.

## 2. Who uses it

| Role | How they are identified | What they can do |
|---|---|---|
| Owner | Passkey on a staff account with the owner role | Everything, including deleting the business, managing API keys and webhooks, and promoting other staff |
| Manager | Passkey on a staff account with the manager role | Configure locations, services, hours and staff; pair displays; see analytics; work any queue at their business |
| Agent | Passkey on a staff account with the agent role | Work the console for the services they are assigned to, and nothing else |
| Display | A display token held by one paired device | Read one location's public board. Nothing else, and nothing private |
| Customer | A signed ticket token held on their device | Read and change their own ticket only |

A person holds one role per business. The same person can be an agent at one business and an owner at another; the two are separate staff records and nothing joins them.

## 3. Screens

Each screen below gives its one job, its one primary action, its states and its copy. Copy is written in sentence case, without exclamation marks.

### 3.1 Landing page

**One job:** explain the product in one screen and let a visitor try it.

**Primary action:** "Open the demo".

Sections, in order: a headline and one paragraph; the live three-pane demo; three short paragraphs on what a queue does without a screen like this; a section on what it costs and what it cannot do; the footer.

Headline: "A waiting line that does not need a room". Paragraph: "Customers take a number on their phone and wait somewhere comfortable. Staff call the next person from one screen. A display on the wall shows who is up."

States: the demo panes load live; while they connect, each pane shows its last layout with the numbers dimmed and the words "Connecting". If the demo is unavailable, the panes are replaced by one line: "The demo is resting. Reload the page to start it again."

Any number on this page comes from the recorded load test and the recorded measurements in `docs/performance.md`. No figure is typed by hand.

### 3.2 Owner setup

**One job:** get a working queue in under two minutes.

**Primary action:** "Create the line", on the last step.

Three steps on one page, not a wizard:

1. Business name and time zone. Copy under the field: "Your queue numbers reset at midnight in this time zone."
2. The first location. Name, and the join code is generated and shown: "barrow-street". Copy: "This is the code customers type to join."
3. The first service. Name and prefix, defaulting to the location name and the letter A. Copy: "Numbers look like A-014. The prefix keeps two services apart."

States: signed out, the page is a single card explaining that the first person to set up becomes the owner and gets recovery codes; the primary action is "Set up this business". Validation errors sit under the field, in one sentence. On success the owner sees a recovery-codes screen and must confirm they have saved them before continuing.

Recovery copy: "Save these nine codes. Each one signs you in once if you lose your passkey. They are shown only now."

### 3.3 Customer: joining by code

**One job:** get a number with as little typing as possible.

**Primary action:** "Join the line".

The customer lands on `/{joinCode}`. If the location has more than one service, a list of services appears with the wait range beside each one; otherwise the single service is chosen for them. One optional field: "First name (optional)", copy "Only the desk sees this." A Turnstile check runs invisibly. The button is disabled while the check has not passed, with the text "Checking".

States:

- Open: as above, with the current wait range and how many people are ahead.
- Paused: the button is replaced by "This line is paused. Ask the desk." with a secondary "Notify me when it opens", which asks for notification permission.
- Closed: "This location is closed. It opens at 9:00 on Monday." No button.
- Full: "This line is full for today. Ask the desk about tomorrow."
- Already in line on this device: the customer is taken straight to their ticket with one line at the top: "You are already in this line."
- Turnstile failed: "The check did not pass. Try again." with a retry button.
- Rate limited: "You have joined this line recently. Try again in a few minutes."

### 3.4 Customer: joining by link and at a kiosk

A link is the same page with the service preselected, `/{joinCode}/{serviceSlug}`. Nothing else changes.

A kiosk is the same page opened on a tablet that holds a kiosk token. It hides the optional name field, because a kiosk cannot be trusted with a name, and it does not offer notifications. After joining, a kiosk shows the number with the words "You are in line. Watch the screen." and returns to the join page after twenty seconds. A kiosk never holds a ticket token.

### 3.5 Customer: the ticket

**One job:** answer "how long, and is it my turn yet".

**Primary action:** "Leave the line", kept deliberately quiet.

The number is the largest thing on the screen, in tabular figures, sized to be readable at arm's length. Below it: the service name, then one of the states below.

- Waiting: "Two ahead of you" and, when there is enough data, "About 10 to 15 minutes". When there is not: "Not enough data yet". Below that, "Now serving" with up to three numbers.
- Late: "You told the desk you are running late." with "Undo" until they are called.
- Called: the whole screen changes colour, the number stays large, the words "It is your turn" appear, followed by "Go to chair 2." A short chime plays and the phone vibrates once, if the device allows it. The primary action becomes "I am here".
- Serving: "You are being served at chair 2."
- Served: "Done. Thank you." with the time they were served and a link to the business.
- Missed: "You missed your turn." with "Join again" as the primary action.
- Left: "You left the line." with "Join again".
- Offline: the last known state stays on screen with "Last updated 2 minutes ago" and "Reconnecting".
- Transferred: "You have been moved to Consultations. Your new number is C-004." and the ticket becomes the new one.

Notifications are requested only after the customer taps "Notify me when I am nearly up". The copy on the prompt-side button: "Tell me when I am nearly up". After permission: "We will tell you when you are third in line, and when it is your turn."

### 3.6 Staff: signing in

**One job:** get into the console without a password.

**Primary action:** "Sign in with a passkey".

One card, one button. Copy: "Use the passkey on this device, or the one stored in your password manager." Secondary: "Use a recovery code". The recovery path takes one code from the nine, signs the person in and asks them to register a new passkey immediately, because the code is spent.

States: no passkey on this device yet ("This device has no passkey for this business. Sign in another way, then add one."), failed check ("That did not work. Try again, or use a recovery code."), rate limited ("Too many attempts. Try again in fifteen minutes.").

### 3.7 Staff: the console

**One job:** move the line, one person at a time.

**Primary action:** "Call next".

The layout is two columns. The left holds the current ticket large: number, first name if given, the state, how long they have been waiting, and the actions "Serve", "Recall", "No-show", "Transfer" and "Add a note". The right holds the waiting list, newest at the bottom, each row showing number, first name, wait so far and a "Late" mark where it applies, with "Remove" on hover or focus. A counter selector sits at the top: "You are at chair 1."

States:

- Idle (nothing called): the left column shows the next number and "Press C to call the next person."
- Called: as above, with the elapsed time since the call counting up and the no-show deadline shown as "No-show in 90 seconds".
- Serving: the elapsed service time counts up; the primary action becomes "Finish".
- Empty queue: "Nobody is waiting." with the count of people served today.
- Paused: a band across the top reads "This line is paused" with "Resume".
- Offline: a band reads "Reconnecting. Actions are paused." and the buttons are disabled rather than queuing writes.
- Action refused: the optimistic change rolls back and a single line appears under the buttons, for example "Someone else called B-006 first. The list has been updated."

Keyboard: `C` calls next, `S` serves, `R` recalls, `N` marks no-show, `T` transfers, `L` focuses the note field, `Escape` closes a dialog. A shortcut does nothing while a dialog is open or focus is in a text field.

Adding a walk-in: a dialog with a first name and a button "Add to the line", which prints or shows a number. The copy after: "Added as B-013. Give them this number."

### 3.8 Wall display

**One job:** let a person five meters away know whether their number is up.

**Primary action:** none. It is read-only.

Two regions: "Now serving" as a grid of counters, one number per counter, each with the counter name; and "Next" with the next six numbers in order. Nothing else appears: no names, no waiting times, no navigation. The business name and the location name sit in a corner at small size, with the clock.

A number being called is announced by a chime and, if the location has it turned on, a spoken phrase: "Number B zero zero six, chair one." Speech uses the browser's own speech engine; no audio file is shipped.

States: connected; reconnecting (the last board stays, with a small "Reconnecting" in the corner); closed ("Closed. Opens at 9:00 on Monday"); paused ("This line is paused"); no counters open ("Ask the desk"). The display never shows an error page and never shows a stack trace. On a new deployment it reloads itself once, within a minute, by comparing a version header on a poll it already makes.

Pairing: an owner or manager opens "Displays" in admin, presses "Pair a display", and a six-character code appears for two minutes. On the display, a hidden gesture (five taps in the top-left corner) opens a small pairing field. The code is exchanged once for a display token stored on the device. The token can read one location's public board and nothing else.

### 3.9 Admin

The admin area holds, in order: overview, locations, services, hours, counters, staff, displays, API keys, webhooks and the audit log. Each is a page with one job.

- Overview: today's numbers for each location, and the setup checklist while the business is incomplete.
- Locations: name, address, time zone, join code (regenerable; regenerating invalidates the printed poster), and whether the location is open.
- Services: name, prefix, active, average service time override, capacity per day, no-show timeout.
- Hours: a weekly pattern, plus exceptions with a date and either closed or different hours.
- Counters: name, which services it can serve, open or closed.
- Staff: name, role, assigned services, "Invite someone", "Remove". Removing yourself as the last owner is refused with "A business needs an owner. Make someone else an owner first."
- Displays: paired devices, last seen, "Pair a display", "Unpair".
- API keys: name, scope (read or write), created, last used, "Revoke". The key is shown once, with copy: "Copy this now. It is not shown again."
- Webhooks: URL, events, secret shown once, recent deliveries with status and response time, "Send a test".
- Audit log: append-only, filterable by person and action, exported as CSV.

### 3.10 Analytics

**One job:** show a manager how the week went and where the line is slow.

**Primary action:** "Export CSV".

Four views, each with a chart and a table of the same numbers: wait time distribution, tickets served per hour as a heat map of day against hour, no-show and leave rates over time, and service time per counter. Every chart carries a legend and a table view behind a "Show table" control. No dual axis. Colours follow the validated palette, and nothing is encoded by colour alone.

Empty state: "No finished tickets yet. Numbers appear here after the first day of service."

Copy for the wait view: "Half of all customers waited less than 9 minutes."

### 3.11 Public board

A page at `/{joinCode}/board` that anyone can open, showing the same content as the wall display with no token. It is off by default and a manager turns it on per location. It carries no names and no waiting times.

## 4. The queue rules

The rules live in `src/core/queue` as pure TypeScript with no platform imports, so they can be tested exhaustively. The Durable Object is a thin shell around them.

### 4.1 States

A ticket is in exactly one of seven states: `waiting`, `called`, `serving`, `served`, `no_show`, `left`, `transferred`.

The last four are terminal. The plan named six; `transferred` is added because a transfer is neither a no-show nor a leave, and counting it as either would make the analytics wrong. A transfer always creates a new ticket in the target service, so no ticket ever changes its service.

`served`, `no_show`, `left` and `transferred` are the states that move to D1.

### 4.2 Transitions

Every transition names who may trigger it and what each of the three views shows afterwards.

| # | From | Command | To | Who | Guard | Console after | Customer after | Display after |
|---|---|---|---|---|---|---|---|---|
| 1 | — | `join` | `waiting` | customer, kiosk, agent (walk-in) | service active, location open or walk-in, not paused, capacity not reached, no open ticket for this device in this service | new row at the bottom of the waiting list | ticket screen, state waiting, position and range | unchanged until the number is called |
| 2 | `waiting` | `callNext` | `called` | agent, manager | a counter is selected and open for this service; queue not empty | the ticket replaces the current one; the previous `serving` ticket is finished first | called screen, "Go to chair 2" | the number appears under Now serving at that counter |
| 3 | `called` | `recall` | `called` | agent, manager | caller is at that counter; recall count under 5 | deadline resets, "Recalled 2 times" | the called screen plays its alert again | the number blinks once and the chime repeats |
| 4 | `called` | `serve` | `serving` | agent, manager | caller is at that counter | "Finish" replaces "Serve", service clock starts | "You are being served at chair 2" | unchanged |
| 5 | `serving` | `finish` | `served` | agent, manager | — | the current ticket clears; next ticket is suggested | "Done. Thank you." | number leaves the board |
| 6 | `called` | `noShow` | `no_show` | agent, manager, or the no-show alarm | deadline passed, or the agent decides early | ticket clears, "Marked as no-show" | "You missed your turn." with "Join again" | number leaves the board |
| 7 | `waiting` | `leave` | `left` | customer | ticket is `waiting` | the row disappears | "You left the line." | unchanged |
| 8 | `waiting` | `remove` | `left` | agent, manager | — | the row disappears, "Removed B-008" | "You left the line." | unchanged |
| 9 | `waiting`, `called` | `transfer` | `transferred` | agent, manager | target service exists, is active and is not paused | the ticket clears; the new number is shown in a confirmation | "You have been moved to Consultations. Your new number is C-004." | number leaves the board; it appears in `Next` only if the target shares the board |
| 10 | `waiting` | `markLate` | `waiting` | customer | once per ticket | a "Late" mark appears on the row | "You told the desk you are running late." with "Undo" | unchanged |
| 11 | `waiting` | `undoLate` | `waiting` | customer | was marked late | the mark clears | back to the waiting screen | unchanged |
| 12 | — | `pause` | — | manager, owner | — | a paused band appears, joins are refused | the join page says the line is paused | "This line is paused" |
| 13 | — | `resume` | — | manager, owner | — | the band clears | the join page works again | the board returns |
| 14 | — | `openCounter` / `closeCounter` | — | manager, owner, agent at its own counter | closing is refused while a ticket is `called` or `serving` at that counter | the counter selector updates | unchanged | the counter column disappears |
| 15 | — | `walkIn` | `waiting` | agent, manager | the same guards as `join` except that a closed location is allowed; the line must be one the person works | the row appears at the bottom of the waiting list and the dialog reads "Added as B-013. Give them this number." | not applicable: no device holds this ticket | unchanged until the number is called |

A command that fails its guard changes nothing and returns a reason the console can show. Every applied command increments the object's sequence number and broadcasts one message to every socket.

### 4.3 Numbering

Numbers are per service, per day, in the location's time zone, with the service's prefix: `A-001` through `A-999`, then `A-1000`. The counter resets at local midnight. The prefix separates two services that share a wall display, so a person can tell at a glance which line a number belongs to.

Numbers are never reused within a day, including numbers belonging to tickets that were left or transferred away. A gap in the sequence is correct and is not repaired.

### 4.4 Ordering

The waiting list is first in, first out by issue time. A transfer joins the back of the target queue. A walk-in joins the back. A customer who says they are running late keeps their place; the mark tells the agent to look before skipping them, and skipping is the agent's decision, made by calling a different ticket, which is not a state transition.

### 4.5 Counter assignment

Each call names a counter. The console calls next at the counter the agent selected; the agent at a counter with several services sees the queue of the service they pick. Counters marked as able to serve several services take the oldest waiting ticket across those services.

A counter must be open to receive a ticket. Closing a counter that has a ticket in `called` or `serving` is refused with "Finish or transfer B-006 first."

### 4.6 The no-show timeout

A called ticket becomes `no_show` when its deadline passes. The deadline is the service's `no_show_seconds`, default 120, permitted range 60 to 600. A recall restarts the deadline.

The deadline is enforced by a Durable Object alarm, not by a client, so it fires whether or not any device is connected.

### 4.7 The wait estimate

The estimate is a range, not a number. For a service with at least ten finished tickets in the last fourteen days at that location:

- `median` is the median of those service durations in seconds.
- `p25` and `p75` are the quartiles of the same set.
- `peopleAhead` is the count of waiting tickets issued before this one, divided by the number of open counters that can serve this service, rounded up, minimum 1.
- Low = `ceil(peopleAhead * p25 / 60)`, high = `ceil(peopleAhead * p75 / 60)`.

The interface shows "About 10 to 15 minutes". When low and high round to the same value it shows "About 12 minutes". When low rounds to 0 it shows "Less than a minute". With fewer than ten finished tickets the interface shows "Not enough data yet" and never a guess.

The estimate is recomputed on every broadcast, so it moves as counters open and close.

### 4.8 The awkward cases

**A customer is called while offline.** The object does not know or care whether a socket is connected. The ticket becomes `called` and a push notification is sent, which is the delivery path when the socket is down. On reconnect the client asks for everything after its last sequence number and receives the current state, so it lands in the called state. If the deadline passes while they are away, they come back to "You missed your turn." with "Join again".

**A counter closes with people assigned.** Refused, as in 4.5, while a ticket is `called` or `serving` there. The console offers the two ways out: finish it, or transfer it.

**A queue is paused.** Pausing stops new joins and stops the demo generator. It does not stop serving people already in line, because pausing a line with people in it and refusing to serve them is worse than either. Call next keeps working.

**A ticket is transferred.** The old ticket ends as `transferred` and a new ticket is created in the target service, at the back, with the target prefix. The customer's device holds one token; the response to the transfer command carries the new token and the client replaces the old one. The analytics count a transfer separately from a leave.

**The same person joins twice.** The join route refuses a second open ticket for the same device and service, where the device is identified by a random id kept in local storage plus the ticket token already held. The second attempt returns the existing ticket rather than an error, because a customer who reloads must not lose their place. Joining a different service is allowed. Clearing storage and joining again is possible, and is why the join route is rate limited per address as well as per device.

**The business closes with people still waiting.** When a location passes its closing time with an exception, the object marks every remaining `waiting` and `called` ticket `left` with reason `closed`, sends a push to each, and puts the board into the closed state. People still in the room are told by staff; the system does not silently drop them at the moment the clock passes, but one minute after, giving the console a chance to serve them.

## 5. Data model

Two stores. D1 holds configuration and history and is the source of truth for everything that is not a live queue. One Durable Object per location holds the live queue in its own SQLite database and is the source of truth for it.

The plan says one object per queue. It is one object per location instead, holding a queue per service, because a counter can serve several services, a transfer moves a ticket between two of them, and the wall display and the display token are scoped to a location. One object makes all three atomic and keeps a location's board to one socket instead of one per service. Ordering within a queue is unaffected: one object is still single-threaded, so two agents cannot call the same ticket.

### 5.1 D1

Every table carries `business_id` except `business` itself, so a tenant filter is possible on every query.

**business** — `id` (text, ulid, pk), `name`, `slug`, `time_zone`, `locale` (default `en`), `created_at`, `deleted_at` (null unless soft-deleted). Index: `slug` unique.

**location** — `id` pk, `business_id`, `name`, `address`, `time_zone`, `join_code` (text, unique), `public_board` (integer, default 0), `created_at`, `archived_at`. Index: `join_code` unique, `(business_id, archived_at)`.

**service** — `id` pk, `business_id`, `location_id`, `name`, `slug`, `prefix` (1–2 characters), `active` (default 1), `no_show_seconds` (default 120), `capacity_per_day` (null for unlimited), `service_seconds_override` (null), `created_at`. Index: `(location_id, active)`, unique `(location_id, slug)`.

**counter** — `id` pk, `business_id`, `location_id`, `name`, `open` (default 0), `position` (integer), `created_at`. Index: `(location_id, position)`.

**counter_service** — `counter_id`, `service_id`. Primary key on both. Index: `service_id`.

**opening_hours** — `id` pk, `business_id`, `location_id`, `weekday` (0–6), `opens_at` (minute of day), `closes_at` (minute of day). Index: `(location_id, weekday)`.

**hours_exception** — `id` pk, `business_id`, `location_id`, `date` (YYYY-MM-DD), `closed` (integer), `opens_at`, `closes_at`. Index: unique `(location_id, date)`.

**staff** — `id` pk, `business_id`, `name`, `role` (`owner`, `manager`, `agent`), `disabled_at`, `created_at`. Index: `(business_id, role)`.

**staff_service** — `staff_id`, `service_id`. Primary key on both. Index: `service_id`.

**passkey** — `id` pk, `business_id`, `staff_id`, `credential_id` (base64url, unique), `public_key` (blob), `counter` (integer), `transports` (text), `backed_up` (integer), `created_at`, `last_used_at`. Index: unique `credential_id`, `staff_id`.

**recovery_code** — `id` pk, `business_id`, `staff_id`, `code_hash` (sha-256, unique), `used_at`, `created_at`. Index: `staff_id`.

**session** — `id` pk, `business_id`, `staff_id`, `token_hash` (sha-256, unique), `created_at`, `expires_at`, `last_seen_at`, `revoked_at`. Index: unique `token_hash`, `(staff_id, revoked_at)`.

**invite** — `id` pk, `business_id`, `role`, `location_id` (null), `services` (json array), `token_hash` (unique), `expires_at`, `created_by`, `accepted_at`, `accepted_by`. Index: unique `token_hash`, `(business_id, accepted_at)`.

**display** — `id` pk, `business_id`, `location_id`, `name`, `token_hash` (unique), `paired_at`, `last_seen_at`, `revoked_at`. Index: `(location_id, revoked_at)`.

**display_pairing_code** — `id` pk, `business_id`, `location_id`, `code_hash`, `expires_at`, `used_at`. Index: `code_hash`.

**api_key** — `id` pk, `business_id`, `name`, `prefix` (first 8 characters, for display), `key_hash` (unique), `scope` (`read` or `write`), `created_at`, `last_used_at`, `revoked_at`. Index: `(business_id, revoked_at)`.

**webhook_endpoint** — `id` pk, `business_id`, `url`, `secret` (encrypted at rest is not available, so this is a random 32-byte value stored as text and never returned), `events` (json array), `active`, `created_at`, `failures` (integer). Index: `(business_id, active)`.

**webhook_delivery** — `id` pk, `business_id`, `endpoint_id`, `event`, `payload` (json), `attempt`, `status` (pending, delivered, failed), `response_status`, `next_attempt_at`, `created_at`. Index: `(status, next_attempt_at)`, `(endpoint_id, created_at)`.

**audit_log** — `id` pk, `business_id`, `actor_staff_id`, `action` (text), `target_type`, `target_id`, `metadata` (json), `created_at`. Index: `(business_id, created_at)`. No update or delete path exists in code.

**ticket** — the finished archive. `id` pk (the same id the object used), `business_id`, `location_id`, `service_id`, `number` (text), `number_int` (integer), `counter_id`, `state` (`served`, `no_show`, `left`, `transferred`), `source` (`qr`, `link`, `kiosk`, `walkin`), `first_name` (null), `issued_at`, `called_at`, `served_at`, `finished_at`, `wait_seconds`, `service_seconds`, `transfer_to_ticket_id`, `late` (integer). Indexes: `(business_id, finished_at)`, `(location_id, finished_at)`, `(service_id, finished_at)`, unique `(service_id, number_int, date(issued_at))`.

**analytics_daily** — `business_id`, `location_id`, `service_id`, `day` (YYYY-MM-DD), `issued`, `served`, `no_shows`, `leaves`, `transfers`, `wait_p50`, `wait_p90`, `service_p50`, `peak_hour`. Primary key `(service_id, day)`. A ticket belongs to the day it finished, so `day` is the finish day and `issued` counts the tickets that ended that day, not the tickets handed out that day. The name `issued` comes from the plan and is kept, because the nightly roll-up and the analytics screen have to count the same rows.

**push_subscription** — `id` pk, `ticket_id`, `endpoint` (text), `p256dh`, `auth`, `created_at`, `failed_at`. Index: `ticket_id`, unique `endpoint`.

Retention: `ticket` rows are kept for two years, then deleted by the nightly job. `audit_log` is kept for one year. `webhook_delivery` is kept for thirty days. `session` rows are deleted a day after they expire.

### 5.2 Inside the Durable Object

One object per location, addressed by `idFromName(locationId)`. Its SQLite database holds:

**ticket** — `id` (text pk), `service_id`, `number`, `number_int`, `first_name`, `state`, `counter_id`, `created_at`, `called_at`, `served_at`, `finished_at`, `token_hash`, `late`, `recalls`, `note`, `source`, `transfer_from`. Index: `(service_id, state, number_int)`.

**service_state** — `service_id` (pk), `day` (YYYY-MM-DD in the location's time zone), `last_number` (integer), `paused` (integer), `issued_today` (integer).

**location_state** — single row: `paused`, `closed`, `seq`, `version`.

**counter_state** — `counter_id` (pk), `service_id`, `ticket_id`. Counters themselves live in D1; this table only records which ticket each counter is holding.

**push_queue** — `ticket_id`, `kind` (`nearly`, `called`), `scheduled_for`, `sent_at`.

**outbox** — `ticket_id` (pk), `payload` (json), `created_at`. Rows are written when a ticket reaches a terminal state.

The object never holds configuration. It receives the current service list, counters and hours from the Worker with the request that created it, and caches them for five minutes in `storage.kv`-equivalent rows, because hours change rarely and a stale read of a name is harmless. Anything that must be exact, such as whether a service is active, is read from D1 by the Worker before the command reaches the object.

### 5.3 How a finished ticket reaches D1

A terminal transition writes the ticket to the `outbox` table in the same transaction that changes its state. An alarm, set for thirty seconds after the first outbox row appears, does three things:

1. Reads up to 100 outbox rows.
2. Writes them to D1 with `INSERT ... ON CONFLICT (id) DO NOTHING`, one batch, so a retried batch cannot duplicate.
3. Deletes exactly those rows from the outbox, and deletes the corresponding live rows.

If the D1 write fails, the rows stay in the outbox and the alarm retries with a backoff that caps at ten minutes. The live rows are not deleted until their archive write succeeds, so a D1 outage delays analytics but never loses a ticket.

The nightly job then rolls `ticket` into `analytics_daily` for the previous day, selecting on `finished_at`, so yesterday is closed and complete before it is counted, in SQL that D1 executes, because a cron trigger on the free plan has ten milliseconds of CPU.

## 6. Two decisions about language

The owner chose English only for now. Strings still live in `src/i18n` behind a message function, and every layout is written with logical properties, so a second language is a translation file and not a rewrite.

Because there is no second language to check, right-to-left support is proved with a pseudo-locale used only in tests: the same English strings, marked as right-to-left, with every string lengthened by a third to catch overflow. It is never shipped and never selectable. A real translation is a later decision for the owner, who has to be able to read it.

## 7. What this product does not do

- It does not send SMS. SMS costs money, and the free plan in the plan's budget has no room for it.
- It does not hold a customer account. A customer holds one token for one ticket.
- It does not make appointments. A ticket is a place in a line today, not a time tomorrow.
- It does not run on a paid plan. Where a limit forces a design change, the limit wins.
- It does not guarantee delivery of a notification. Push is best effort; the board and the console are the source of truth.

## 8. Honest limits to state in the interface and the README

The wait range is a guess from recent service times, not a promise, and it says so. A queue with fewer than ten recent services says "Not enough data yet" rather than inventing a number. A notification may not arrive if the phone has been asleep for a long time; the ticket screen shows the state whenever the phone is opened. The demo is simulated and is labelled as such wherever it appears.
