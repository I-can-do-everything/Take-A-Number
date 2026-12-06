import { describe, expect, it } from 'vitest';
import { dayKey, formatNumber, issueNumber, rollDay } from '../../src/core/queue';
import { apply, join, service, state } from './fixtures';

describe('number format', () => {
  it('pads to three digits and keeps growing past 999', () => {
    expect(formatNumber('A', 1)).toBe('A-001');
    expect(formatNumber('A', 14)).toBe('A-014');
    expect(formatNumber('A', 999)).toBe('A-999');
    expect(formatNumber('A', 1000)).toBe('A-1000');
    expect(formatNumber('B', 1204)).toBe('B-1204');
  });
});

describe('the local day', () => {
  it('uses the location time zone, not UTC', () => {
    const lateEvening = Date.UTC(2026, 11, 6, 20, 0);
    expect(dayKey(lateEvening, 'UTC')).toBe('2026-12-06');
    expect(dayKey(lateEvening, 'Asia/Karachi')).toBe('2026-12-07');
    expect(dayKey(lateEvening, 'America/New_York')).toBe('2026-12-06');
  });
});

describe('daily counters', () => {
  it('resets the day count but never the last number', () => {
    const before = service({ issuedToday: 40, lastNumberInt: 40, day: '2026-12-06' });
    const after = rollDay(before, '2026-12-07');

    expect(after.issuedToday).toBe(0);
    expect(after.lastNumberInt).toBe(40);
    expect(after.day).toBe('2026-12-07');
  });

  it('leaves a service on the same day untouched', () => {
    const before = service({ issuedToday: 3 });
    expect(rollDay(before, before.day)).toBe(before);
  });
});

describe('issuing', () => {
  it('increments the number and the day count together', () => {
    const issued = issueNumber(service({ lastNumberInt: 6, issuedToday: 6 }));
    expect(issued.number).toBe('A-007');
    expect(issued.numberInt).toBe(7);
    expect(issued.service.lastNumberInt).toBe(7);
    expect(issued.service.issuedToday).toBe(7);
  });

  it('never reuses a number, even when the ticket leaves', () => {
    let current = state();
    current = join(current, { at: 1000 });
    expect(current.tickets[0]?.number).toBe('A-001');

    current = apply(current, { type: 'leave', at: 2000, actor: 'customer', ticketId: 't1' });
    current = join(current, { at: 3000 });

    expect(current.tickets[1]?.number).toBe('A-002');
    expect(current.tickets[1]?.numberInt).toBe(2);
  });

  it('keeps a separate sequence for each service', () => {
    let current = state();
    current = join(current, { at: 1000 });
    current = join(current, { at: 1100, serviceId: 'consult' });
    current = join(current, { at: 1200 });

    expect(current.tickets.map((ticket) => ticket.number)).toEqual(['A-001', 'C-001', 'A-002']);
  });
});
