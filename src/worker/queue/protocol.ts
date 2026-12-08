import { z } from 'zod';
import type { CounterState, FailureCode, ServiceState, Ticket } from '../../core/queue';
import type { CustomerView } from './view';

/**
 * The Worker is the only thing that holds a stub for the object, and the object
 * is the only thing that trusts the Worker. Both directions are still checked:
 * a binding wired to the wrong class, or a stub handed somewhere it should not
 * be, must not be able to write a service with a prefix of "HAIRCUT".
 */
const idSchema = z.string().min(1).max(64);

export const serviceConfigSchema = z.object({
  id: idSchema,
  name: z.string().min(1).max(80),
  prefix: z.string().regex(/^[A-Z]{1,2}$/),
  active: z.boolean(),
  noShowSeconds: z.number().int().min(60).max(600),
  capacityPerDay: z.number().int().min(1).max(100_000).nullable(),
});

export const counterConfigSchema = z.object({
  id: idSchema,
  name: z.string().min(1).max(80),
  open: z.boolean(),
  serviceIds: z.array(idSchema).max(20),
});

export const locationConfigSchema = z.object({
  locationId: idSchema,
  timeZone: z.string().min(1).max(60),
  /** Whether the location is inside its opening hours right now. */
  locationOpen: z.boolean(),
  services: z.array(serviceConfigSchema).max(50),
  counters: z.array(counterConfigSchema).max(100),
});

export type LocationConfig = z.infer<typeof locationConfigSchema>;

/**
 * Which lines a socket may touch: null means the whole location. A customer
 * socket names the one ticket it was opened for and never a service, so the
 * object decides what it sees from the ticket itself.
 */
export const socketScopeSchema = z.object({
  services: z.array(idSchema).max(20).nullable(),
  ticket: idSchema.optional(),
  /** A paired wall display gets the board shape and never the staff one. */
  board: z.literal(true).optional(),
});

export type SocketScope = z.infer<typeof socketScopeSchema>;

/** The commands a person at the desk can send, all of which the engine guards. */
export const staffCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('serve'), ticketId: idSchema, counterId: idSchema }),
  z.object({ type: z.literal('recall'), ticketId: idSchema, counterId: idSchema }),
  z.object({ type: z.literal('noShow'), ticketId: idSchema }),
  z.object({ type: z.literal('finish'), ticketId: idSchema }),
  z.object({ type: z.literal('remove'), ticketId: idSchema }),
  z.object({ type: z.literal('transfer'), ticketId: idSchema, targetServiceId: idSchema }),
  z.object({ type: z.literal('pause'), serviceId: idSchema }),
  z.object({ type: z.literal('resume'), serviceId: idSchema }),
  z.object({ type: z.literal('openCounter'), counterId: idSchema }),
  z.object({ type: z.literal('closeCounter'), counterId: idSchema }),
  z.object({
    type: z.literal('walkIn'),
    serviceId: idSchema,
    firstName: z.string().min(1).max(40),
  }),
]);

export type StaffCommand = z.infer<typeof staffCommandSchema>;

/** The three things a customer may do to their own ticket, and nothing else. */
export const customerCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('markLate') }),
  z.object({ type: z.literal('undoLate') }),
  z.object({ type: z.literal('leave') }),
]);

export type CustomerCommand = z.infer<typeof customerCommandSchema>;

const staffActorSchema = z.enum(['agent', 'manager', 'owner']);

export const queueRequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('snapshot'), config: locationConfigSchema }),
  /** Tickets that ended and have not reached D1 yet, oldest first. */
  z.object({
    type: z.literal('finished'),
    config: locationConfigSchema,
    limit: z.number().int().min(1).max(500),
  }),
  /** The Worker has written these rows, so they never need sending again. */
  z.object({
    type: z.literal('archived'),
    config: locationConfigSchema,
    ids: z.array(idSchema).max(500),
  }),
  z.object({
    type: z.literal('join'),
    config: locationConfigSchema,
    serviceId: idSchema,
    deviceId: z.string().min(16).max(64).nullable(),
    firstName: z.string().min(1).max(40).nullable(),
    source: z.enum(['qr', 'link', 'kiosk', 'walkin']),
  }),
  z.object({
    type: z.literal('callNext'),
    config: locationConfigSchema,
    actor: staffActorSchema,
    counterId: idSchema,
    serviceId: idSchema,
  }),
  z.object({
    type: z.literal('command'),
    config: locationConfigSchema,
    actor: staffActorSchema,
    scope: z.array(idSchema).max(20).nullable(),
    command: staffCommandSchema,
  }),
  z.object({ type: z.literal('ticket'), config: locationConfigSchema, ticketId: idSchema }),
  z.object({
    type: z.literal('customerCommand'),
    config: locationConfigSchema,
    ticketId: idSchema,
    command: customerCommandSchema,
  }),
]);

export type QueueRequest = z.infer<typeof queueRequestSchema>;

/** What the object answers with: live state only, plus its version and clock. */
export interface QueueSnapshot {
  seq: number;
  now: number;
  day: string;
  locationOpen: boolean;
  services: ServiceState[];
  counters: CounterState[];
  tickets: Ticket[];
  durations: number[];
}

export type TicketReply = {
  ok: boolean;
  reason?: string;
  view: CustomerView | null;
};

export type CommandReply =
  | { ok: true; seq: number; now: number; ticketId: string | null; view: QueueSnapshot }
  | {
      ok: false;
      seq: number;
      now: number;
      code: FailureCode;
      reason: string;
      ticketId?: string;
      view: QueueSnapshot;
    };
