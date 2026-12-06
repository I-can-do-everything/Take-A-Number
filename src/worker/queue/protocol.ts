import { z } from 'zod';
import type { CounterState, FailureCode, ServiceState, Ticket } from '../../core/queue';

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

/** Which lines a socket or a command may touch: null means the whole location. */
export const socketScopeSchema = z.object({
  services: z.array(idSchema).max(20).nullable(),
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
]);

export type StaffCommand = z.infer<typeof staffCommandSchema>;

const staffActorSchema = z.enum(['agent', 'manager', 'owner']);

export const queueRequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('snapshot'), config: locationConfigSchema }),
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
