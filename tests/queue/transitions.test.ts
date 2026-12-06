import { describe, expect, it } from 'vitest';
import {
  applyCommand,
  type Command,
  estimateCopy,
  noShowDeadline,
  type QueueState,
  ticketAtCounter,
  waitEstimate,
  waitingList,
} from '../../src/core/queue';
import { apply, consult, counterAt, join, service, serviceAt, state } from './fixtures';

function refuse(current: QueueState, command: Command): { code: string; reason: string } {
  const outcome = applyCommand(current, command);
  if (outcome.ok) throw new Error(`expected ${command.type} to be refused`);
  return { code: outcome.code, reason: outcome.reason };
}

describe('join', () => {
  it('adds the ticket at the back in the waiting state', () => {
    const current = join(state(), { at: 1000 });
    const ticket = current.tickets[0];

    expect(ticket?.state).toBe('waiting');
    expect(ticket?.number).toBe('A-001');
    expect(ticket?.issuedAt).toBe(1000);
    expect(current.services.hair?.issuedToday).toBe(1);
  });

  it('refuses a paused line', () => {
    const paused = apply(state(), { type: 'pause', at: 1, actor: 'manager', serviceId: 'hair' });
    expect(
      refuse(paused, {
        type: 'join',
        at: 2,
        actor: 'customer',
        ticketId: 'z',
        serviceId: 'hair',
        deviceId: null,
        firstName: null,
        source: 'qr',
      }),
    ).toEqual({ code: 'guard', reason: 'This line is paused. Ask the desk.' });
  });

  it('refuses a closed location to a customer but not to a walk-in', () => {
    const closed = state({ locationOpen: false });
    const command: Command = {
      type: 'join',
      at: 2,
      actor: 'customer',
      ticketId: 'z',
      serviceId: 'hair',
      deviceId: null,
      firstName: null,
      source: 'qr',
    };

    expect(refuse(closed, command)).toEqual({ code: 'guard', reason: 'This location is closed.' });

    const walkIn = applyCommand(closed, {
      ...command,
      actor: 'agent',
      ticketId: 'walk',
      source: 'walkin',
    });
    expect(walkIn.ok).toBe(true);
  });

  it('refuses a full day', () => {
    const full = state({
      services: {
        hair: { ...service(), capacityPerDay: 2, issuedToday: 2 },
        consult: consult(),
      },
    });

    expect(
      refuse(full, {
        type: 'join',
        at: 2,
        actor: 'customer',
        ticketId: 'z',
        serviceId: 'hair',
        deviceId: null,
        firstName: null,
        source: 'qr',
      }).reason,
    ).toBe('This line is full for today. Ask the desk about tomorrow.');
  });

  it('returns the ticket a device already holds instead of a second one', () => {
    const current = join(state(), { at: 1000, deviceId: 'phone-1' });
    const outcome = applyCommand(current, {
      type: 'join',
      at: 2000,
      actor: 'customer',
      ticketId: 'second',
      serviceId: 'hair',
      deviceId: 'phone-1',
      firstName: null,
      source: 'qr',
    });

    expect(outcome).toEqual({
      ok: false,
      code: 'already_in_line',
      reason: 'You are already in this line.',
      ticketId: 't1',
    });

    // The same device may join a different service.
    const other = applyCommand(current, {
      type: 'join',
      at: 2000,
      actor: 'customer',
      ticketId: 'second',
      serviceId: 'consult',
      deviceId: 'phone-1',
      firstName: null,
      source: 'qr',
    });
    expect(other.ok).toBe(true);
  });

  it('refuses an inactive service', () => {
    const inactive = state({
      services: {
        hair: { ...service(), active: false },
        consult: consult(),
      },
    });

    expect(
      refuse(inactive, {
        type: 'join',
        at: 1,
        actor: 'customer',
        ticketId: 'z',
        serviceId: 'hair',
        deviceId: null,
        firstName: null,
        source: 'qr',
      }).reason,
    ).toBe('This line is not taking numbers.');
  });
});

describe('callNext', () => {
  it('calls the oldest waiting ticket to the counter', () => {
    let current = join(state(), { at: 1000 });
    current = join(current, { at: 2000 });

    current = apply(current, {
      type: 'callNext',
      at: 3000,
      actor: 'agent',
      counterId: 'chair1',
      serviceId: 'hair',
    });

    const called = current.tickets.find((ticket) => ticket.state === 'called');
    expect(called?.number).toBe('A-001');
    expect(called?.counterId).toBe('chair1');
    expect(called?.calledAt).toBe(3000);
    expect(waitingList(current, 'hair')).toHaveLength(1);
  });

  it('ignores insertion order and follows the issue time', () => {
    let current = join(state(), { at: 5000 });
    current = join(current, { at: 1000 });

    current = apply(current, {
      type: 'callNext',
      at: 6000,
      actor: 'agent',
      counterId: 'chair1',
      serviceId: 'hair',
    });

    expect(current.tickets.find((ticket) => ticket.state === 'called')?.issuedAt).toBe(1000);
  });

  it('finishes the ticket being served before calling another', () => {
    let current = join(state(), { at: 1000 });
    current = join(current, { at: 2000 });
    current = apply(current, {
      type: 'callNext',
      at: 3000,
      actor: 'agent',
      counterId: 'chair1',
      serviceId: 'hair',
    });
    current = apply(current, {
      type: 'serve',
      at: 4000,
      actor: 'agent',
      ticketId: 't1',
      counterId: 'chair1',
    });
    current = apply(current, {
      type: 'callNext',
      at: 10_000,
      actor: 'agent',
      counterId: 'chair1',
      serviceId: 'hair',
    });

    const first = current.tickets.find((ticket) => ticket.number === 'A-001');
    expect(first?.state).toBe('served');
    expect(first?.finishedAt).toBe(10_000);
    expect(current.durations).toEqual([6]);
    expect(ticketAtCounter(current, 'chair1')?.number).toBe('A-002');
  });

  it('refuses to skip a ticket that is already called at the counter', () => {
    let current = join(state(), { at: 1000 });
    current = join(current, { at: 2000 });
    current = apply(current, {
      type: 'callNext',
      at: 3000,
      actor: 'agent',
      counterId: 'chair1',
      serviceId: 'hair',
    });

    expect(
      refuse(current, {
        type: 'callNext',
        at: 4000,
        actor: 'agent',
        counterId: 'chair1',
        serviceId: 'hair',
      }).reason,
    ).toBe('A-001 is already called here. Serve it, transfer it or mark it a no-show.');
  });

  it('refuses an empty queue, a closed counter and the wrong service', () => {
    const empty = state();
    const base = {
      type: 'callNext' as const,
      at: 1000,
      actor: 'agent' as const,
      counterId: 'chair1',
      serviceId: 'hair',
    };

    expect(refuse(empty, base).reason).toBe('Nobody is waiting.');

    const withTicket = join(empty, { at: 500 });
    const closed = {
      ...withTicket,
      counters: {
        ...withTicket.counters,
        chair1: { ...counterAt(withTicket, 'chair1'), open: false },
      },
    };
    expect(refuse(closed, base).reason).toBe('Open this counter before calling anyone.');

    const noService = {
      ...withTicket,
      counters: {
        ...withTicket.counters,
        chair1: { ...counterAt(withTicket, 'chair1'), serviceIds: ['consult'] },
      },
    };
    expect(refuse(noService, base).reason).toBe('This counter does not serve that service.');
  });

  it('refuses a customer', () => {
    const current = join(state(), { at: 1000 });
    expect(
      refuse(current, {
        type: 'callNext',
        at: 2000,
        actor: 'customer',
        counterId: 'chair1',
        serviceId: 'hair',
      }).code,
    ).toBe('not_allowed');
  });
});

describe('recall', () => {
  it('resets the deadline and counts the recall', () => {
    let current = join(state(), { at: 1000 });
    current = apply(current, {
      type: 'callNext',
      at: 2000,
      actor: 'agent',
      counterId: 'chair1',
      serviceId: 'hair',
    });
    current = apply(current, {
      type: 'recall',
      at: 60_000,
      actor: 'agent',
      ticketId: 't1',
      counterId: 'chair1',
    });

    const ticket = current.tickets[0];
    expect(ticket?.recalls).toBe(1);
    expect(ticket?.calledAt).toBe(60_000);
    expect(ticket && noShowDeadline(ticket, serviceAt(current, 'hair'))).toBe(180_000);
  });

  it('refuses a sixth recall', () => {
    let current = join(state(), { at: 1000 });
    current = apply(current, {
      type: 'callNext',
      at: 2000,
      actor: 'agent',
      counterId: 'chair1',
      serviceId: 'hair',
    });
    for (let i = 0; i < 5; i += 1) {
      current = apply(current, {
        type: 'recall',
        at: 3000 + i,
        actor: 'agent',
        ticketId: 't1',
        counterId: 'chair1',
      });
    }

    expect(
      refuse(current, {
        type: 'recall',
        at: 9000,
        actor: 'agent',
        ticketId: 't1',
        counterId: 'chair1',
      }).reason,
    ).toBe('This ticket has been recalled five times.');
  });

  it('refuses a recall at another counter', () => {
    let current = join(state(), { at: 1000 });
    current = apply(current, {
      type: 'callNext',
      at: 2000,
      actor: 'agent',
      counterId: 'chair1',
      serviceId: 'hair',
    });

    expect(
      refuse(current, {
        type: 'recall',
        at: 3000,
        actor: 'agent',
        ticketId: 't1',
        counterId: 'chair2',
      }).code,
    ).toBe('wrong_state');
  });
});

describe('serve and finish', () => {
  it('starts and ends the service clock', () => {
    let current = join(state(), { at: 1000 });
    current = apply(current, {
      type: 'callNext',
      at: 2000,
      actor: 'agent',
      counterId: 'chair1',
      serviceId: 'hair',
    });
    current = apply(current, {
      type: 'serve',
      at: 5000,
      actor: 'agent',
      ticketId: 't1',
      counterId: 'chair1',
    });

    expect(current.tickets[0]?.state).toBe('serving');
    expect(current.tickets[0]?.servedAt).toBe(5000);

    current = apply(current, { type: 'finish', at: 905_000, actor: 'agent', ticketId: 't1' });

    expect(current.tickets[0]?.state).toBe('served');
    expect(current.tickets[0]?.ended).toBe('served');
    expect(current.durations).toEqual([900]);
    expect(current.tickets[0]?.counterId).toBe('chair1');
  });

  it('refuses to finish a ticket that is only waiting', () => {
    const current = join(state(), { at: 1000 });
    expect(refuse(current, { type: 'finish', at: 2000, actor: 'agent', ticketId: 't1' }).code).toBe(
      'wrong_state',
    );
  });

  it('refuses to serve a ticket called at another counter', () => {
    let current = join(state(), { at: 1000 });
    current = apply(current, {
      type: 'callNext',
      at: 2000,
      actor: 'agent',
      counterId: 'chair1',
      serviceId: 'hair',
    });

    expect(
      refuse(current, {
        type: 'serve',
        at: 3000,
        actor: 'agent',
        ticketId: 't1',
        counterId: 'chair2',
      }).reason,
    ).toBe('That ticket is called at another counter.');
  });
});

describe('no-show', () => {
  function called(): QueueState {
    const joined = join(state(), { at: 1000 });
    return apply(joined, {
      type: 'callNext',
      at: 2000,
      actor: 'agent',
      counterId: 'chair1',
      serviceId: 'hair',
    });
  }

  it('lets the desk decide early', () => {
    const current = apply(called(), {
      type: 'noShow',
      at: 3000,
      actor: 'agent',
      ticketId: 't1',
    });

    expect(current.tickets[0]?.state).toBe('no_show');
    expect(current.tickets[0]?.ended).toBe('no_show');
    expect(current.tickets[0]?.counterId).toBeNull();
  });

  it('holds the alarm to the deadline', () => {
    const current = called();
    const calledTicket = current.tickets[0];
    if (!calledTicket) throw new Error('expected a called ticket');
    const deadline = noShowDeadline(calledTicket, serviceAt(current, 'hair'));
    expect(deadline).toBe(122_000);

    expect(
      refuse(current, { type: 'noShow', at: deadline - 1, actor: 'system', ticketId: 't1' }).reason,
    ).toBe('That ticket still has time left.');

    const late = apply(current, { type: 'noShow', at: deadline, actor: 'system', ticketId: 't1' });
    expect(late.tickets[0]?.state).toBe('no_show');
  });

  it('refuses a ticket that is not called', () => {
    const current = join(state(), { at: 1000 });
    expect(refuse(current, { type: 'noShow', at: 2000, actor: 'agent', ticketId: 't1' }).code).toBe(
      'wrong_state',
    );
  });
});

describe('leaving and removing', () => {
  it('lets the customer leave a waiting ticket', () => {
    const current = apply(join(state(), { at: 1000 }), {
      type: 'leave',
      at: 2000,
      actor: 'customer',
      ticketId: 't1',
    });

    expect(current.tickets[0]?.state).toBe('left');
    expect(current.tickets[0]?.ended).toBe('left');
  });

  it("does not let staff leave on a customer's behalf, or the customer be removed", () => {
    const current = join(state(), { at: 1000 });

    expect(refuse(current, { type: 'leave', at: 2000, actor: 'agent', ticketId: 't1' }).code).toBe(
      'not_allowed',
    );
    expect(
      refuse(current, { type: 'remove', at: 2000, actor: 'customer', ticketId: 't1' }).code,
    ).toBe('not_allowed');
  });

  it('removes a waiting ticket as a leave, marked as removed', () => {
    const current = apply(join(state(), { at: 1000 }), {
      type: 'remove',
      at: 2000,
      actor: 'manager',
      ticketId: 't1',
    });

    expect(current.tickets[0]?.state).toBe('left');
    expect(current.tickets[0]?.ended).toBe('removed');
  });
});

describe('transfer', () => {
  it('ends the old ticket and adds a new number at the back of the target', () => {
    let current = join(state(), { at: 1000 });
    current = join(current, { at: 1500, serviceId: 'consult' });

    current = apply(current, {
      type: 'transfer',
      at: 2000,
      actor: 'agent',
      ticketId: 't1',
      targetServiceId: 'consult',
      newTicketId: 'moved',
    });

    const old = current.tickets.find((ticket) => ticket.number === 'A-001');
    const moved = current.tickets.find((ticket) => ticket.number === 'C-002');

    expect(old?.state).toBe('transferred');
    expect(old?.ended).toBe('transferred');
    expect(moved?.id).toBe('moved');
    expect(moved?.state).toBe('waiting');
    expect(waitingList(current, 'consult').map((ticket) => ticket.number)).toEqual([
      'C-001',
      'C-002',
    ]);
  });

  it('frees the counter when a called ticket is transferred', () => {
    let current = join(state(), { at: 1000 });
    current = apply(current, {
      type: 'callNext',
      at: 2000,
      actor: 'agent',
      counterId: 'chair1',
      serviceId: 'hair',
    });

    current = apply(current, {
      type: 'transfer',
      at: 3000,
      actor: 'manager',
      ticketId: 't1',
      targetServiceId: 'consult',
      newTicketId: 'moved',
    });

    expect(ticketAtCounter(current, 'chair1')).toBeNull();
  });

  it('refuses a paused target, the same service, and a ticket already served', () => {
    let current = join(state(), { at: 1000 });
    current = apply(current, { type: 'pause', at: 1100, actor: 'manager', serviceId: 'consult' });

    const base = {
      type: 'transfer' as const,
      at: 2000,
      actor: 'agent' as const,
      ticketId: 't1',
      targetServiceId: 'consult',
      newTicketId: 'moved',
    };

    expect(refuse(current, base).reason).toBe('That line is paused.');
    expect(refuse(current, { ...base, targetServiceId: 'hair' }).reason).toBe(
      'That ticket is already in this line.',
    );

    current = apply(current, { type: 'resume', at: 1200, actor: 'manager', serviceId: 'consult' });
    current = apply(current, { type: 'leave', at: 1300, actor: 'customer', ticketId: 't1' });
    expect(refuse(current, base).code).toBe('wrong_state');
  });
});

describe('the late mark', () => {
  it('is set and cleared once each by the customer', () => {
    let current = apply(join(state(), { at: 1000 }), {
      type: 'markLate',
      at: 2000,
      actor: 'customer',
      ticketId: 't1',
    });
    expect(current.tickets[0]?.late).toBe(true);

    expect(
      refuse(current, { type: 'markLate', at: 2100, actor: 'customer', ticketId: 't1' }).reason,
    ).toBe('This ticket is already marked late.');

    current = apply(current, { type: 'undoLate', at: 2200, actor: 'customer', ticketId: 't1' });
    expect(current.tickets[0]?.late).toBe(false);
  });

  it('keeps the place in line', () => {
    let current = join(state(), { at: 1000 });
    current = join(current, { at: 2000 });
    current = apply(current, { type: 'markLate', at: 2500, actor: 'customer', ticketId: 't1' });

    expect(waitingList(current, 'hair')[0]?.id).toBe('t1');
  });

  it('is refused to staff', () => {
    const current = join(state(), { at: 1000 });
    expect(
      refuse(current, { type: 'markLate', at: 2000, actor: 'agent', ticketId: 't1' }).code,
    ).toBe('not_allowed');
  });
});

describe('pause and resume', () => {
  it('stops joins but not the queue that is already there', () => {
    let current = join(state(), { at: 1000 });
    current = apply(current, { type: 'pause', at: 1100, actor: 'manager', serviceId: 'hair' });

    expect(
      refuse(current, {
        type: 'join',
        at: 1200,
        actor: 'customer',
        ticketId: 'z',
        serviceId: 'hair',
        deviceId: null,
        firstName: null,
        source: 'qr',
      }).reason,
    ).toBe('This line is paused. Ask the desk.');

    current = apply(current, {
      type: 'callNext',
      at: 1300,
      actor: 'agent',
      counterId: 'chair1',
      serviceId: 'hair',
    });
    expect(current.tickets[0]?.state).toBe('called');
  });

  it('is refused to an agent', () => {
    expect(
      refuse(state(), { type: 'pause', at: 1000, actor: 'agent', serviceId: 'hair' }).code,
    ).toBe('not_allowed');
  });
});

describe('counters', () => {
  it('refuses to close with a ticket called or serving there', () => {
    let current = join(state(), { at: 1000 });
    current = apply(current, {
      type: 'callNext',
      at: 2000,
      actor: 'agent',
      counterId: 'chair1',
      serviceId: 'hair',
    });

    expect(
      refuse(current, { type: 'closeCounter', at: 3000, actor: 'agent', counterId: 'chair1' })
        .reason,
    ).toBe('Finish or transfer A-001 first.');
  });

  it('closes once the ticket is finished, and refuses calls while closed', () => {
    let current = join(state(), { at: 1000 });
    current = apply(current, {
      type: 'callNext',
      at: 2000,
      actor: 'agent',
      counterId: 'chair1',
      serviceId: 'hair',
    });
    current = apply(current, {
      type: 'noShow',
      at: 3000,
      actor: 'agent',
      ticketId: 't1',
    });
    current = apply(current, {
      type: 'closeCounter',
      at: 4000,
      actor: 'agent',
      counterId: 'chair1',
    });
    expect(current.counters.chair1?.open).toBe(false);

    current = join(current, { at: 5000 });
    expect(
      refuse(current, {
        type: 'callNext',
        at: 6000,
        actor: 'agent',
        counterId: 'chair1',
        serviceId: 'hair',
      }).reason,
    ).toBe('Open this counter before calling anyone.');
  });
});

describe('terminal tickets', () => {
  const commands: Command[] = [
    { type: 'serve', at: 10, actor: 'agent', ticketId: 't1', counterId: 'chair1' },
    { type: 'finish', at: 10, actor: 'agent', ticketId: 't1' },
    { type: 'recall', at: 10, actor: 'agent', ticketId: 't1', counterId: 'chair1' },
    { type: 'noShow', at: 10, actor: 'agent', ticketId: 't1' },
    { type: 'leave', at: 10, actor: 'customer', ticketId: 't1' },
    { type: 'remove', at: 10, actor: 'agent', ticketId: 't1' },
    { type: 'markLate', at: 10, actor: 'customer', ticketId: 't1' },
    { type: 'undoLate', at: 10, actor: 'customer', ticketId: 't1' },
    {
      type: 'transfer',
      at: 10,
      actor: 'agent',
      ticketId: 't1',
      targetServiceId: 'consult',
      newTicketId: 'moved',
    },
  ];

  it('refuses every command once the ticket is served', () => {
    let current = join(state(), { at: 1000 });
    current = apply(current, {
      type: 'callNext',
      at: 2000,
      actor: 'agent',
      counterId: 'chair1',
      serviceId: 'hair',
    });
    current = apply(current, {
      type: 'serve',
      at: 3000,
      actor: 'agent',
      ticketId: 't1',
      counterId: 'chair1',
    });
    current = apply(current, { type: 'finish', at: 4000, actor: 'agent', ticketId: 't1' });

    expect(current.tickets[0]?.state).toBe('served');
    for (const command of commands) {
      const outcome = applyCommand(current, command);
      expect(outcome.ok, command.type).toBe(false);
    }
    expect(current.tickets).toHaveLength(1);
  });
});

describe('a worked morning', () => {
  it('issues, calls, serves and reports a wait range that moves', () => {
    let current = state();

    current = join(current, { at: 1000, deviceId: 'd1' });
    current = join(current, { at: 2000, deviceId: 'd2' });
    current = join(current, { at: 3000, deviceId: 'd3' });

    const waiting = waitingList(current, 'hair');
    const last = waiting[2];
    expect(waiting.map((ticket) => ticket.number)).toEqual(['A-001', 'A-002', 'A-003']);

    const before = waitEstimate({
      durations: current.durations,
      waitingBefore: 2,
      openCounters: 2,
    });
    expect(estimateCopy(before)).toBe('Not enough data yet');

    // Ten finished services of ten minutes each, so the engine has history.
    current = { ...current, durations: Array.from({ length: 10 }, () => 600) };
    const after = waitEstimate({
      durations: current.durations,
      waitingBefore: 2,
      openCounters: 2,
    });
    expect(estimateCopy(after)).toBe('About 10 minutes');
    expect(last?.state).toBe('waiting');
  });
});
