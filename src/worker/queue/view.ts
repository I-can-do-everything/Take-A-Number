import { estimateCopy, type Ticket, type WaitEstimate, waitEstimate } from '../../core/queue';
import type { QueueSnapshot } from './protocol';

/**
 * The staff screens and the socket send the same shape, so the console has one
 * parser and the scope is applied in one place. An agent's socket carries only
 * the lines they work; a manager's carries the location.
 */
export function scopeSet(services: string[] | null): Set<string> | null {
  return services === null ? null : new Set(services);
}

function estimateFor(snapshot: QueueSnapshot, serviceId: string, waitingBefore: number) {
  const openCounters = snapshot.counters.filter(
    (counter) => counter.open && counter.serviceIds.includes(serviceId),
  ).length;

  return waitEstimate({ durations: snapshot.durations, waitingBefore, openCounters });
}

function peopleAhead(
  snapshot: QueueSnapshot,
  ticket: { serviceId: string; issuedAt: number; numberInt: number },
): number {
  return snapshot.tickets.filter(
    (other) =>
      other.serviceId === ticket.serviceId &&
      other.state === 'waiting' &&
      (other.issuedAt < ticket.issuedAt ||
        (other.issuedAt === ticket.issuedAt && other.numberInt < ticket.numberInt)),
  ).length;
}

export function staffView(snapshot: QueueSnapshot, inScope: Set<string> | null) {
  const visible = (serviceId: string) => inScope === null || inScope.has(serviceId);
  const tickets = snapshot.tickets.filter((ticket) => visible(ticket.serviceId));

  const services = snapshot.services
    .filter((service) => visible(service.id))
    .map((service) => {
      const waiting = tickets.filter(
        (ticket) => ticket.serviceId === service.id && ticket.state === 'waiting',
      ).length;
      const openCounters = snapshot.counters.filter(
        (counter) => counter.open && counter.serviceIds.includes(service.id),
      ).length;

      return {
        id: service.id,
        name: service.name,
        prefix: service.prefix,
        active: service.active,
        paused: service.paused,
        issuedToday: service.issuedToday,
        waiting,
        openCounters,
        wait: estimateFor(snapshot, service.id, waiting),
      };
    });

  const waiting = tickets
    .filter((ticket) => ticket.state === 'waiting')
    .sort((a, b) => a.issuedAt - b.issuedAt || a.numberInt - b.numberInt)
    .map((ticket) => ({
      id: ticket.id,
      number: ticket.number,
      serviceId: ticket.serviceId,
      firstName: ticket.firstName,
      issuedAt: ticket.issuedAt,
      late: ticket.late,
      position: peopleAhead(snapshot, ticket) + 1,
    }));

  const counters = snapshot.counters.flatMap((counter) => {
    const serviceIds = counter.serviceIds.filter((id) => visible(id));
    // A counter that serves nothing in scope is not part of this person's screen.
    if (inScope !== null && serviceIds.length === 0) return [];

    const held =
      tickets.find(
        (ticket) =>
          ticket.counterId === counter.id &&
          (ticket.state === 'called' || ticket.state === 'serving'),
      ) ?? null;
    const service = held ? snapshot.services.find((row) => row.id === held.serviceId) : undefined;

    return [
      {
        id: counter.id,
        name: counter.name,
        open: counter.open,
        serviceIds,
        ticket: held
          ? {
              id: held.id,
              number: held.number,
              serviceId: held.serviceId,
              state: held.state,
              firstName: held.firstName,
              issuedAt: held.issuedAt,
              calledAt: held.calledAt,
              servedAt: held.servedAt,
              recalls: held.recalls,
              noShowSeconds: service?.noShowSeconds ?? 0,
            }
          : null,
      },
    ];
  });

  return {
    seq: snapshot.seq,
    now: snapshot.now,
    day: snapshot.day,
    locationOpen: snapshot.locationOpen,
    services,
    counters,
    waiting,
  };
}

export type QueueView = ReturnType<typeof staffView>;

/**
 * What a wall shows, and the whole of it: the number at each open counter, the
 * next six numbers, and whether the line is moving. No name, no wait, no id, so
 * the public screen has nothing private to leak.
 */
export function boardView(snapshot: QueueSnapshot) {
  const counters = snapshot.counters
    .filter((counter) => counter.open)
    .map((counter) => {
      const held = snapshot.tickets.find(
        (ticket) =>
          ticket.counterId === counter.id &&
          (ticket.state === 'called' || ticket.state === 'serving'),
      );
      return { name: counter.name, number: held?.number ?? null };
    });

  const next = snapshot.tickets
    .filter((ticket) => ticket.state === 'waiting')
    .sort((a, b) => a.issuedAt - b.issuedAt || a.numberInt - b.numberInt)
    .slice(0, 6)
    .map((ticket) => ticket.number);

  return {
    seq: snapshot.seq,
    now: snapshot.now,
    locationOpen: snapshot.locationOpen,
    paused: snapshot.services.some((service) => service.paused),
    counters,
    next,
  };
}

export type BoardView = ReturnType<typeof boardView>;

/**
 * The customer's shape. It holds their own ticket and, about everybody else,
 * numbers only: no first name, no device, no wait. Only what a screen draws
 * travels, so a socket message stays small and a leak has nowhere to hide. The
 * view is built from the ticket the token names, never from a request body.
 */
export function customerView(snapshot: QueueSnapshot, ticket: Ticket) {
  const service = snapshot.services.find((row) => row.id === ticket.serviceId);
  const counter = snapshot.counters.find((row) => row.id === ticket.counterId);
  const waiting = ticket.state === 'waiting';
  const ahead = waiting ? peopleAhead(snapshot, ticket) : null;

  const estimate: WaitEstimate =
    ahead === null ? { kind: 'unknown' } : estimateFor(snapshot, ticket.serviceId, ahead);

  const nowServing = snapshot.counters.flatMap((row) => {
    const held = snapshot.tickets.find(
      (other) =>
        other.counterId === row.id && (other.state === 'called' || other.state === 'serving'),
    );
    return held ? [{ counterName: row.name, number: held.number }] : [];
  });

  return {
    seq: snapshot.seq,
    now: snapshot.now,
    ticket: {
      id: ticket.id,
      number: ticket.number,
      state: ticket.state,
      serviceName: service?.name ?? '',
      counterName: counter?.name ?? null,
      servedAt: ticket.servedAt,
      late: ticket.late,
    },
    ahead,
    waitCopy: estimateCopy(estimate),
    paused: service?.paused ?? false,
    nowServing: nowServing.slice(0, 3),
    canLeave: waiting,
    canMarkLate: waiting && !ticket.late,
  };
}

export type CustomerView = ReturnType<typeof customerView>;
