/**
 * The queue rules are pure data and pure functions of that data. Nothing here
 * reads a clock, a database or a socket: the caller passes the moment, and the
 * Durable Object is a thin shell around these rules.
 */

export const TICKET_STATES = [
  'waiting',
  'called',
  'serving',
  'served',
  'no_show',
  'left',
  'transferred',
] as const;

export type TicketState = (typeof TICKET_STATES)[number];

export type TerminalState = 'served' | 'no_show' | 'left' | 'transferred';

const TERMINAL: ReadonlySet<TicketState> = new Set<TicketState>([
  'served',
  'no_show',
  'left',
  'transferred',
]);

/** The four states that leave the queue and, eventually, reach D1. */
export function isTerminal(state: TicketState): state is TerminalState {
  return TERMINAL.has(state);
}

/** The three states a ticket can still be in while it matters to the console. */
export function isLive(state: TicketState): boolean {
  return !isTerminal(state);
}

export type Actor = 'customer' | 'agent' | 'manager' | 'owner' | 'system';

/** Agent and manager are the only two that run a queue. An owner may too. */
export function mayRunQueue(actor: Actor): boolean {
  return actor === 'agent' || actor === 'manager' || actor === 'owner';
}

export function mayConfigure(actor: Actor): boolean {
  return actor === 'manager' || actor === 'owner';
}

export interface ServiceState {
  id: string;
  name: string;
  prefix: string;
  active: boolean;
  paused: boolean;
  /** How long a called ticket has before it becomes a no-show. 60 to 600. */
  noShowSeconds: number;
  /** Null means no daily cap. */
  capacityPerDay: number | null;
  issuedToday: number;
  lastNumberInt: number;
  /** The local day the two counters above belong to, as YYYY-MM-DD. */
  day: string;
}

export interface CounterState {
  id: string;
  name: string;
  open: boolean;
  serviceIds: string[];
}

/** Where a ticket came from, which the finished archive records. */
export type JoinSource = 'qr' | 'link' | 'kiosk' | 'walkin';

export interface Ticket {
  id: string;
  serviceId: string;
  /** Where the ticket came from, which the finished archive records. */
  source: JoinSource;
  number: string;
  numberInt: number;
  state: TicketState;
  counterId: string | null;
  deviceId: string | null;
  firstName: string | null;
  issuedAt: number;
  /** Restarts on every recall, which restarts the no-show deadline. */
  calledAt: number | null;
  servedAt: number | null;
  finishedAt: number | null;
  recalls: number;
  late: boolean;
  /** What ended a ticket that was not served, for the record. */
  ended: 'served' | 'no_show' | 'left' | 'removed' | 'transferred' | 'closed' | null;
}

export interface QueueState {
  /** Whether the location is inside its opening hours right now. */
  locationOpen: boolean;
  /** The local day the counters and the numbering belong to. */
  day: string;
  services: Record<string, ServiceState>;
  counters: Record<string, CounterState>;
  tickets: Ticket[];
  /** Finished service durations in seconds, for the wait estimate. */
  durations: number[];
}

export function openTickets(state: QueueState, serviceId?: string): Ticket[] {
  return state.tickets.filter(
    (ticket) => isLive(ticket.state) && (serviceId === undefined || ticket.serviceId === serviceId),
  );
}

/** First in, first out by issue time, then by the number as a tie-break. */
export function waitingList(state: QueueState, serviceId: string): Ticket[] {
  return openTickets(state, serviceId)
    .filter((ticket) => ticket.state === 'waiting')
    .sort((a, b) => a.issuedAt - b.issuedAt || a.numberInt - b.numberInt);
}

export function ticketAtCounter(state: QueueState, counterId: string): Ticket | null {
  const found = state.tickets.find(
    (ticket) =>
      ticket.counterId === counterId && (ticket.state === 'called' || ticket.state === 'serving'),
  );
  return found ?? null;
}

export function openCountersFor(state: QueueState, serviceId: string): number {
  return Object.values(state.counters).filter(
    (counter) => counter.open && counter.serviceIds.includes(serviceId),
  ).length;
}

/** How many people are ahead of this ticket, counting itself as one. */
export function positionOf(state: QueueState, ticket: Ticket): number {
  const ahead = waitingList(state, ticket.serviceId).filter(
    (other) =>
      other.issuedAt < ticket.issuedAt ||
      (other.issuedAt === ticket.issuedAt && other.numberInt < ticket.numberInt),
  );
  return ahead.length + 1;
}

export function findTicket(state: QueueState, ticketId: string): Ticket | null {
  const found = state.tickets.find((ticket) => ticket.id === ticketId);
  return found ?? null;
}
