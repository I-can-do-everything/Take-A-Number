import { issueNumber, rollDay } from './numbering';
import {
  type Actor,
  type CounterState,
  isTerminal,
  type JoinSource,
  mayConfigure,
  mayRunQueue,
  type QueueState,
  type ServiceState,
  type Ticket,
  ticketAtCounter,
  waitingList,
} from './state';

export type FailureCode = 'not_found' | 'wrong_state' | 'not_allowed' | 'guard' | 'already_in_line';

export type Outcome =
  | { ok: true; state: QueueState; ticketId: string | null }
  | { ok: false; code: FailureCode; reason: string; ticketId?: string };

export type Command =
  | {
      type: 'join';
      at: number;
      actor: Actor;
      ticketId: string;
      serviceId: string;
      deviceId: string | null;
      firstName: string | null;
      source: JoinSource;
    }
  | { type: 'callNext'; at: number; actor: Actor; counterId: string; serviceId: string }
  | { type: 'recall'; at: number; actor: Actor; ticketId: string; counterId: string }
  | { type: 'serve'; at: number; actor: Actor; ticketId: string; counterId: string }
  | { type: 'finish'; at: number; actor: Actor; ticketId: string }
  | { type: 'noShow'; at: number; actor: Actor; ticketId: string }
  | { type: 'leave'; at: number; actor: Actor; ticketId: string }
  | { type: 'remove'; at: number; actor: Actor; ticketId: string }
  | {
      type: 'transfer';
      at: number;
      actor: Actor;
      ticketId: string;
      targetServiceId: string;
      newTicketId: string;
    }
  | { type: 'markLate'; at: number; actor: Actor; ticketId: string }
  | { type: 'undoLate'; at: number; actor: Actor; ticketId: string }
  | { type: 'pause'; at: number; actor: Actor; serviceId: string }
  | { type: 'resume'; at: number; actor: Actor; serviceId: string }
  | { type: 'openCounter'; at: number; actor: Actor; counterId: string }
  | { type: 'closeCounter'; at: number; actor: Actor; counterId: string };

function fail(code: FailureCode, reason: string, ticketId?: string): Outcome {
  return ticketId === undefined
    ? { ok: false, code, reason }
    : { ok: false, code, reason, ticketId };
}

function locate(state: QueueState, ticketId: string): Ticket | null {
  return state.tickets.find((ticket) => ticket.id === ticketId) ?? null;
}

function counterOf(state: QueueState, counterId: string): CounterState | null {
  return state.counters[counterId] ?? null;
}

/** When a called ticket becomes a no-show. A recall moves this forward. */
export function noShowDeadline(ticket: Ticket, service: ServiceState): number {
  return (ticket.calledAt ?? 0) + service.noShowSeconds * 1000;
}

/** Ends a serving ticket as served and records how long it took. */
function finishServing(state: QueueState, ticket: Ticket, at: number): void {
  const servedAt = ticket.servedAt ?? at;
  ticket.state = 'served';
  ticket.ended = 'served';
  ticket.finishedAt = at;
  if (at >= servedAt) state.durations.push(Math.round((at - servedAt) / 1000));
}

function counterServes(counter: CounterState, serviceId: string): boolean {
  return counter.serviceIds.includes(serviceId);
}

export function applyCommand(state: QueueState, command: Command): Outcome {
  const next = structuredClone(state);

  switch (command.type) {
    case 'join': {
      const found = next.services[command.serviceId];
      if (!found) return fail('not_found', 'That service does not exist.');
      if (!found.active) return fail('guard', 'This line is not taking numbers.');
      if (found.paused) return fail('guard', 'This line is paused. Ask the desk.');

      const rolled = rollDay(found, next.day);
      if (rolled.capacityPerDay !== null && rolled.issuedToday >= rolled.capacityPerDay) {
        return fail('guard', 'This line is full for today. Ask the desk about tomorrow.');
      }

      const walkIn = command.actor !== 'customer' || command.source === 'walkin';
      if (!next.locationOpen && !walkIn) {
        return fail('guard', 'This location is closed.');
      }

      if (command.deviceId !== null) {
        const existing = next.tickets.find(
          (ticket) =>
            ticket.serviceId === command.serviceId &&
            ticket.deviceId === command.deviceId &&
            !isTerminal(ticket.state),
        );
        if (existing) {
          return fail('already_in_line', 'You are already in this line.', existing.id);
        }
      }

      const issued = issueNumber(rolled);
      next.services[command.serviceId] = issued.service;
      next.tickets.push({
        id: command.ticketId,
        serviceId: command.serviceId,
        source: command.source,
        number: issued.number,
        numberInt: issued.numberInt,
        state: 'waiting',
        counterId: null,
        deviceId: command.deviceId,
        firstName: command.firstName,
        issuedAt: command.at,
        calledAt: null,
        servedAt: null,
        finishedAt: null,
        recalls: 0,
        late: false,
        ended: null,
      });

      return { ok: true, state: next, ticketId: command.ticketId };
    }

    case 'callNext': {
      if (!mayRunQueue(command.actor)) {
        return fail('not_allowed', 'Your role cannot call the next person.');
      }

      const counter = counterOf(next, command.counterId);
      if (!counter) return fail('not_found', 'That counter does not exist.');
      if (!counter.open) return fail('guard', 'Open this counter before calling anyone.');
      if (!counterServes(counter, command.serviceId)) {
        return fail('guard', 'This counter does not serve that service.');
      }

      const current = ticketAtCounter(next, counter.id);
      if (current?.state === 'called') {
        return fail(
          'guard',
          `${current.number} is already called here. Serve it, transfer it or mark it a no-show.`,
          current.id,
        );
      }
      if (current?.state === 'serving') finishServing(next, current, command.at);

      const waiting = waitingList(next, command.serviceId);
      const chosen = waiting[0];
      if (!chosen) return fail('guard', 'Nobody is waiting.');

      chosen.state = 'called';
      chosen.counterId = counter.id;
      chosen.calledAt = command.at;
      chosen.recalls = 0;

      return { ok: true, state: next, ticketId: chosen.id };
    }

    case 'recall': {
      if (!mayRunQueue(command.actor)) return fail('not_allowed', 'Your role cannot recall.');
      const ticket = locate(next, command.ticketId);
      if (!ticket) return fail('not_found', 'That ticket does not exist.');
      if (ticket.state !== 'called')
        return fail('wrong_state', 'Only a called ticket can be recalled.');
      if (ticket.counterId !== command.counterId) {
        return fail('wrong_state', 'That ticket is called at another counter.');
      }
      if (ticket.recalls >= 5) return fail('guard', 'This ticket has been recalled five times.');

      ticket.recalls += 1;
      ticket.calledAt = command.at;
      return { ok: true, state: next, ticketId: ticket.id };
    }

    case 'serve': {
      if (!mayRunQueue(command.actor))
        return fail('not_allowed', 'Your role cannot start serving.');
      const ticket = locate(next, command.ticketId);
      if (!ticket) return fail('not_found', 'That ticket does not exist.');
      if (ticket.state !== 'called')
        return fail('wrong_state', 'Only a called ticket can be served.');
      if (ticket.counterId !== command.counterId) {
        return fail('wrong_state', 'That ticket is called at another counter.');
      }

      ticket.state = 'serving';
      ticket.servedAt = command.at;
      return { ok: true, state: next, ticketId: ticket.id };
    }

    case 'finish': {
      if (!mayRunQueue(command.actor))
        return fail('not_allowed', 'Your role cannot finish a ticket.');
      const ticket = locate(next, command.ticketId);
      if (!ticket) return fail('not_found', 'That ticket does not exist.');
      if (ticket.state !== 'serving') {
        return fail('wrong_state', 'Only a ticket being served can be finished.');
      }

      finishServing(next, ticket, command.at);
      return { ok: true, state: next, ticketId: ticket.id };
    }

    case 'noShow': {
      const ticket = locate(next, command.ticketId);
      if (!ticket) return fail('not_found', 'That ticket does not exist.');
      if (ticket.state !== 'called') {
        return fail('wrong_state', 'Only a called ticket can become a no-show.');
      }

      const service = next.services[ticket.serviceId];
      if (!service) return fail('not_found', 'That service does not exist.');

      // The alarm may only act once the deadline has passed; a person at the
      // desk may decide early, because they can see the room.
      if (command.actor === 'system' && command.at < noShowDeadline(ticket, service)) {
        return fail('guard', 'That ticket still has time left.');
      }
      if (command.actor !== 'system' && !mayRunQueue(command.actor)) {
        return fail('not_allowed', 'Your role cannot mark a no-show.');
      }

      ticket.state = 'no_show';
      ticket.ended = 'no_show';
      ticket.finishedAt = command.at;
      ticket.counterId = null;
      return { ok: true, state: next, ticketId: ticket.id };
    }

    case 'leave': {
      if (command.actor !== 'customer') {
        return fail('not_allowed', 'Only the customer can leave their own place.');
      }
      const ticket = locate(next, command.ticketId);
      if (!ticket) return fail('not_found', 'That ticket does not exist.');
      if (ticket.state !== 'waiting') {
        return fail('wrong_state', 'Only a waiting ticket can leave the line.');
      }

      ticket.state = 'left';
      ticket.ended = 'left';
      ticket.finishedAt = command.at;
      return { ok: true, state: next, ticketId: ticket.id };
    }

    case 'remove': {
      if (!mayRunQueue(command.actor))
        return fail('not_allowed', 'Your role cannot remove a ticket.');
      const ticket = locate(next, command.ticketId);
      if (!ticket) return fail('not_found', 'That ticket does not exist.');
      if (ticket.state !== 'waiting') {
        return fail('wrong_state', 'Only a waiting ticket can be removed.');
      }

      ticket.state = 'left';
      ticket.ended = 'removed';
      ticket.finishedAt = command.at;
      return { ok: true, state: next, ticketId: ticket.id };
    }

    case 'transfer': {
      if (!mayRunQueue(command.actor))
        return fail('not_allowed', 'Your role cannot transfer a ticket.');
      const ticket = locate(next, command.ticketId);
      if (!ticket) return fail('not_found', 'That ticket does not exist.');
      if (ticket.state !== 'waiting' && ticket.state !== 'called') {
        return fail('wrong_state', 'Only a waiting or called ticket can be transferred.');
      }

      const target = next.services[command.targetServiceId];
      if (!target) return fail('not_found', 'That service does not exist.');
      if (ticket.serviceId === target.id) {
        return fail('guard', 'That ticket is already in this line.');
      }
      if (!target.active) return fail('guard', 'That line is not taking numbers.');
      if (target.paused) return fail('guard', 'That line is paused.');

      const issued = issueNumber(rollDay(target, next.day));
      next.services[target.id] = issued.service;

      ticket.state = 'transferred';
      ticket.ended = 'transferred';
      ticket.finishedAt = command.at;
      ticket.counterId = null;

      next.tickets.push({
        id: command.newTicketId,
        serviceId: target.id,
        source: ticket.source,
        number: issued.number,
        numberInt: issued.numberInt,
        state: 'waiting',
        counterId: null,
        deviceId: ticket.deviceId,
        firstName: ticket.firstName,
        issuedAt: command.at,
        calledAt: null,
        servedAt: null,
        finishedAt: null,
        recalls: 0,
        late: false,
        ended: null,
      });

      return { ok: true, state: next, ticketId: command.newTicketId };
    }

    case 'markLate': {
      if (command.actor !== 'customer') {
        return fail('not_allowed', 'Only the customer can say they are late.');
      }
      const ticket = locate(next, command.ticketId);
      if (!ticket) return fail('not_found', 'That ticket does not exist.');
      if (ticket.state !== 'waiting')
        return fail('wrong_state', 'Only a waiting ticket can be late.');
      if (ticket.late) return fail('guard', 'This ticket is already marked late.');

      ticket.late = true;
      return { ok: true, state: next, ticketId: ticket.id };
    }

    case 'undoLate': {
      if (command.actor !== 'customer') {
        return fail('not_allowed', 'Only the customer can undo the late mark.');
      }
      const ticket = locate(next, command.ticketId);
      if (!ticket) return fail('not_found', 'That ticket does not exist.');
      if (ticket.state !== 'waiting')
        return fail('wrong_state', 'Only a waiting ticket can be late.');
      if (!ticket.late) return fail('guard', 'This ticket is not marked late.');

      ticket.late = false;
      return { ok: true, state: next, ticketId: ticket.id };
    }

    case 'pause':
    case 'resume': {
      if (!mayConfigure(command.actor)) {
        return fail('not_allowed', 'Your role cannot pause or resume a line.');
      }
      const service = next.services[command.serviceId];
      if (!service) return fail('not_found', 'That service does not exist.');

      service.paused = command.type === 'pause';
      return { ok: true, state: next, ticketId: null };
    }

    case 'openCounter': {
      if (!mayRunQueue(command.actor))
        return fail('not_allowed', 'Your role cannot open a counter.');
      const counter = counterOf(next, command.counterId);
      if (!counter) return fail('not_found', 'That counter does not exist.');

      counter.open = true;
      return { ok: true, state: next, ticketId: null };
    }

    case 'closeCounter': {
      if (!mayRunQueue(command.actor))
        return fail('not_allowed', 'Your role cannot close a counter.');
      const counter = counterOf(next, command.counterId);
      if (!counter) return fail('not_found', 'That counter does not exist.');

      const current = ticketAtCounter(next, counter.id);
      if (current) {
        return fail('guard', `Finish or transfer ${current.number} first.`, current.id);
      }

      counter.open = false;
      return { ok: true, state: next, ticketId: null };
    }
  }
}
