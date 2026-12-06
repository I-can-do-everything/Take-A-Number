import type { Command, CounterState, QueueState, ServiceState } from '../../src/core/queue';
import { applyCommand } from '../../src/core/queue';

export function service(overrides: Partial<ServiceState> = {}): ServiceState {
  return {
    id: 'hair',
    name: 'Haircut',
    prefix: 'A',
    active: true,
    paused: false,
    noShowSeconds: 120,
    capacityPerDay: null,
    issuedToday: 0,
    lastNumberInt: 0,
    day: '2026-12-06',
    ...overrides,
  };
}

export function consult(): ServiceState {
  return service({ id: 'consult', name: 'Consultations', prefix: 'C' });
}

/** The service the fixture builds, or a loud failure if the test drifted. */
export function serviceAt(current: QueueState, id: string): ServiceState {
  const found = current.services[id];
  if (!found) throw new Error(`missing service ${id}`);
  return found;
}

export function counterAt(current: QueueState, id: string): CounterState {
  const found = current.counters[id];
  if (!found) throw new Error(`missing counter ${id}`);
  return found;
}

export function state(overrides: Partial<QueueState> = {}): QueueState {
  return {
    locationOpen: true,
    day: '2026-12-06',
    services: {
      hair: service(),
      consult: service({ id: 'consult', name: 'Consultations', prefix: 'C' }),
    },
    counters: {
      chair1: { id: 'chair1', name: 'Chair 1', open: true, serviceIds: ['hair', 'consult'] },
      chair2: { id: 'chair2', name: 'Chair 2', open: true, serviceIds: ['hair'] },
    },
    tickets: [],
    durations: [],
    ...overrides,
  };
}

/** Applies a command that must succeed, and returns the new state. */
export function apply(current: QueueState, command: Command): QueueState {
  const outcome = applyCommand(current, command);
  if (!outcome.ok) {
    throw new Error(`expected ${command.type} to succeed, got: ${outcome.reason}`);
  }
  return outcome.state;
}

export function join(
  current: QueueState,
  options: {
    at: number;
    serviceId?: string;
    deviceId?: string | null;
    actor?: 'customer' | 'agent' | 'manager' | 'owner';
    source?: 'qr' | 'link' | 'kiosk' | 'walkin';
  },
): QueueState {
  // Numbered per state, so the first join in a test is always ticket t1.
  return apply(current, {
    type: 'join',
    at: options.at,
    actor: options.actor ?? 'customer',
    ticketId: `t${current.tickets.length + 1}`,
    serviceId: options.serviceId ?? 'hair',
    deviceId: options.deviceId ?? null,
    firstName: null,
    source: options.source ?? 'qr',
  });
}

export function ticketNumberAt(current: QueueState, index = 0): string {
  return current.tickets[index]?.number ?? '';
}
