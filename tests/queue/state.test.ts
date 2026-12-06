import { describe, expect, it } from 'vitest';
import {
  findTicket,
  isLive,
  isTerminal,
  openCountersFor,
  openTickets,
  positionOf,
  TICKET_STATES,
  ticketAtCounter,
  waitingList,
} from '../../src/core/queue';
import { apply, join, state } from './fixtures';

describe('the seven states', () => {
  it('holds exactly seven, four of them terminal', () => {
    expect(TICKET_STATES).toHaveLength(7);
    expect(TICKET_STATES.filter(isTerminal)).toEqual(['served', 'no_show', 'left', 'transferred']);
    expect(TICKET_STATES.filter(isLive)).toEqual(['waiting', 'called', 'serving']);
  });
});

describe('reading the queue', () => {
  it("counts a ticket's place from one", () => {
    let current = state();
    current = join(current, { at: 1000 });
    current = join(current, { at: 2000 });
    current = join(current, { at: 3000 });

    const third = waitingList(current, 'hair')[2];
    expect(third && positionOf(current, third)).toBe(3);

    current = apply(current, {
      type: 'callNext',
      at: 4000,
      actor: 'agent',
      counterId: 'chair1',
      serviceId: 'hair',
    });
    expect(third && positionOf(current, third)).toBe(2);
  });

  it('counts only the open counters that serve the service', () => {
    let current = state();
    expect(openCountersFor(current, 'hair')).toBe(2);
    expect(openCountersFor(current, 'consult')).toBe(1);

    current = apply(current, { type: 'closeCounter', at: 1, actor: 'agent', counterId: 'chair2' });
    expect(openCountersFor(current, 'hair')).toBe(1);
  });

  it('lists open tickets and reports who holds a counter', () => {
    let current = join(state(), { at: 1000 });
    current = apply(current, {
      type: 'callNext',
      at: 2000,
      actor: 'agent',
      counterId: 'chair1',
      serviceId: 'hair',
    });

    expect(openTickets(current)).toHaveLength(1);
    expect(openTickets(current, 'consult')).toHaveLength(0);
    expect(ticketAtCounter(current, 'chair1')?.number).toBe('A-001');
    expect(ticketAtCounter(current, 'chair2')).toBeNull();
    expect(findTicket(current, 't1')?.state).toBe('called');
    expect(findTicket(current, 'nope')).toBeNull();
  });
});
