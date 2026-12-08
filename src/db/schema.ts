import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

const id = () => text('id').primaryKey();
const businessId = () => text('business_id').notNull();
const createdAt = () => integer('created_at').notNull();

export const business = sqliteTable(
  'business',
  {
    id: id(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    timeZone: text('time_zone').notNull(),
    locale: text('locale').notNull().default('en'),
    createdAt: createdAt(),
    deletedAt: integer('deleted_at'),
  },
  (table) => [uniqueIndex('business_slug').on(table.slug)],
);

export const location = sqliteTable(
  'location',
  {
    id: id(),
    businessId: businessId(),
    name: text('name').notNull(),
    address: text('address'),
    timeZone: text('time_zone').notNull(),
    joinCode: text('join_code').notNull(),
    publicBoard: integer('public_board').notNull().default(0),
    createdAt: createdAt(),
    archivedAt: integer('archived_at'),
  },
  (table) => [
    uniqueIndex('location_join_code').on(table.joinCode),
    index('location_business').on(table.businessId, table.archivedAt),
  ],
);

export const service = sqliteTable(
  'service',
  {
    id: id(),
    businessId: businessId(),
    locationId: text('location_id').notNull(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    prefix: text('prefix').notNull(),
    active: integer('active').notNull().default(1),
    noShowSeconds: integer('no_show_seconds').notNull().default(120),
    capacityPerDay: integer('capacity_per_day'),
    serviceSecondsOverride: integer('service_seconds_override'),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('service_location_slug').on(table.locationId, table.slug),
    index('service_location_active').on(table.locationId, table.active),
  ],
);

export const counter = sqliteTable(
  'counter',
  {
    id: id(),
    businessId: businessId(),
    locationId: text('location_id').notNull(),
    name: text('name').notNull(),
    open: integer('open').notNull().default(0),
    position: integer('position').notNull(),
    createdAt: createdAt(),
  },
  (table) => [index('counter_location').on(table.locationId, table.position)],
);

export const counterService = sqliteTable(
  'counter_service',
  {
    counterId: text('counter_id').notNull(),
    serviceId: text('service_id').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.counterId, table.serviceId] }),
    index('counter_service_service').on(table.serviceId),
  ],
);

export const openingHours = sqliteTable(
  'opening_hours',
  {
    id: id(),
    businessId: businessId(),
    locationId: text('location_id').notNull(),
    weekday: integer('weekday').notNull(),
    opensAt: integer('opens_at').notNull(),
    closesAt: integer('closes_at').notNull(),
  },
  (table) => [index('opening_hours_location').on(table.locationId, table.weekday)],
);

export const hoursException = sqliteTable(
  'hours_exception',
  {
    id: id(),
    businessId: businessId(),
    locationId: text('location_id').notNull(),
    date: text('date').notNull(),
    closed: integer('closed').notNull().default(0),
    opensAt: integer('opens_at'),
    closesAt: integer('closes_at'),
  },
  (table) => [uniqueIndex('hours_exception_location_date').on(table.locationId, table.date)],
);

export const staff = sqliteTable(
  'staff',
  {
    id: id(),
    businessId: businessId(),
    name: text('name').notNull(),
    role: text('role', { enum: ['owner', 'manager', 'agent'] }).notNull(),
    credentialVersion: integer('credential_version').notNull().default(0),
    disabledAt: integer('disabled_at'),
    createdAt: createdAt(),
  },
  (table) => [index('staff_business').on(table.businessId, table.role)],
);

export const staffService = sqliteTable(
  'staff_service',
  {
    staffId: text('staff_id').notNull(),
    serviceId: text('service_id').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.staffId, table.serviceId] }),
    index('staff_service_service').on(table.serviceId),
  ],
);

export const passkey = sqliteTable(
  'passkey',
  {
    id: id(),
    businessId: businessId(),
    staffId: text('staff_id').notNull(),
    credentialId: text('credential_id').notNull(),
    publicKey: text('public_key').notNull(),
    counter: integer('counter').notNull(),
    transports: text('transports'),
    backedUp: integer('backed_up').notNull().default(0),
    createdAt: createdAt(),
    lastUsedAt: integer('last_used_at'),
  },
  (table) => [
    uniqueIndex('passkey_credential').on(table.credentialId),
    index('passkey_staff').on(table.staffId),
  ],
);

export const recoveryCode = sqliteTable(
  'recovery_code',
  {
    id: id(),
    businessId: businessId(),
    staffId: text('staff_id').notNull(),
    codeHash: text('code_hash').notNull(),
    usedAt: integer('used_at'),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('recovery_code_hash').on(table.codeHash),
    index('recovery_code_staff').on(table.staffId),
  ],
);

export const session = sqliteTable(
  'session',
  {
    id: id(),
    businessId: businessId(),
    staffId: text('staff_id').notNull(),
    tokenHash: text('token_hash').notNull(),
    credentialVersion: integer('credential_version').notNull(),
    createdAt: createdAt(),
    expiresAt: integer('expires_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull(),
    revokedAt: integer('revoked_at'),
    // A session opened with a recovery code: fifteen minutes, passkey
    // registration only, nothing else.
    restricted: integer('restricted').notNull().default(0),
  },
  (table) => [
    uniqueIndex('session_token').on(table.tokenHash),
    index('session_staff').on(table.staffId, table.revokedAt),
  ],
);

export const invite = sqliteTable(
  'invite',
  {
    id: id(),
    businessId: businessId(),
    role: text('role', { enum: ['owner', 'manager', 'agent'] }).notNull(),
    locationId: text('location_id'),
    services: text('services').notNull().default('[]'),
    tokenHash: text('token_hash').notNull(),
    expiresAt: integer('expires_at').notNull(),
    createdBy: text('created_by').notNull(),
    acceptedAt: integer('accepted_at'),
    acceptedBy: text('accepted_by'),
  },
  (table) => [
    uniqueIndex('invite_token').on(table.tokenHash),
    index('invite_business').on(table.businessId, table.acceptedAt),
  ],
);

export const display = sqliteTable(
  'display',
  {
    id: id(),
    businessId: businessId(),
    locationId: text('location_id').notNull(),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull(),
    pairedAt: createdAt(),
    lastSeenAt: integer('last_seen_at'),
    revokedAt: integer('revoked_at'),
  },
  (table) => [
    uniqueIndex('display_token').on(table.tokenHash),
    index('display_location').on(table.locationId, table.revokedAt),
  ],
);

export const displayPairingCode = sqliteTable(
  'display_pairing_code',
  {
    id: id(),
    businessId: businessId(),
    locationId: text('location_id').notNull(),
    codeHash: text('code_hash').notNull(),
    expiresAt: integer('expires_at').notNull(),
    usedAt: integer('used_at'),
  },
  (table) => [uniqueIndex('pairing_code_hash').on(table.codeHash)],
);

export const apiKey = sqliteTable(
  'api_key',
  {
    id: id(),
    businessId: businessId(),
    name: text('name').notNull(),
    prefix: text('prefix').notNull(),
    keyHash: text('key_hash').notNull(),
    scope: text('scope', { enum: ['read', 'write'] }).notNull(),
    createdAt: createdAt(),
    lastUsedAt: integer('last_used_at'),
    revokedAt: integer('revoked_at'),
  },
  (table) => [
    uniqueIndex('api_key_hash').on(table.keyHash),
    index('api_key_business').on(table.businessId, table.revokedAt),
  ],
);

export const webhookEndpoint = sqliteTable(
  'webhook_endpoint',
  {
    id: id(),
    businessId: businessId(),
    url: text('url').notNull(),
    secret: text('secret').notNull(),
    events: text('events').notNull().default('[]'),
    active: integer('active').notNull().default(1),
    failures: integer('failures').notNull().default(0),
    createdAt: createdAt(),
  },
  (table) => [index('webhook_business').on(table.businessId, table.active)],
);

export const webhookDelivery = sqliteTable(
  'webhook_delivery',
  {
    id: id(),
    businessId: businessId(),
    endpointId: text('endpoint_id').notNull(),
    event: text('event').notNull(),
    payload: text('payload').notNull(),
    attempt: integer('attempt').notNull().default(1),
    status: text('status', { enum: ['pending', 'delivered', 'failed'] }).notNull(),
    responseStatus: integer('response_status'),
    nextAttemptAt: integer('next_attempt_at'),
    createdAt: createdAt(),
  },
  (table) => [
    index('delivery_status').on(table.status, table.nextAttemptAt),
    index('delivery_endpoint').on(table.endpointId, table.createdAt),
  ],
);

export const auditLog = sqliteTable(
  'audit_log',
  {
    id: id(),
    businessId: businessId(),
    actorStaffId: text('actor_staff_id'),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    metadata: text('metadata').notNull().default('{}'),
    createdAt: createdAt(),
  },
  (table) => [index('audit_business').on(table.businessId, table.createdAt)],
);

export const ticket = sqliteTable(
  'ticket',
  {
    id: id(),
    businessId: businessId(),
    locationId: text('location_id').notNull(),
    serviceId: text('service_id').notNull(),
    number: text('number').notNull(),
    numberInt: integer('number_int').notNull(),
    counterId: text('counter_id'),
    state: text('state', { enum: ['served', 'no_show', 'left', 'transferred'] }).notNull(),
    source: text('source', { enum: ['qr', 'link', 'kiosk', 'walkin'] }).notNull(),
    firstName: text('first_name'),
    issuedAt: integer('issued_at').notNull(),
    calledAt: integer('called_at'),
    servedAt: integer('served_at'),
    finishedAt: integer('finished_at').notNull(),
    waitSeconds: integer('wait_seconds'),
    serviceSeconds: integer('service_seconds'),
    transferToTicketId: text('transfer_to_ticket_id'),
    late: integer('late').notNull().default(0),
  },
  (table) => [
    index('ticket_business_finished').on(table.businessId, table.finishedAt),
    index('ticket_location_finished').on(table.locationId, table.finishedAt),
    index('ticket_service_finished').on(table.serviceId, table.finishedAt),
  ],
);

export const analyticsDaily = sqliteTable(
  'analytics_daily',
  {
    businessId: businessId(),
    locationId: text('location_id').notNull(),
    serviceId: text('service_id').notNull(),
    day: text('day').notNull(),
    // A ticket belongs to the day it finished, so this counts the tickets that
    // ended that day, not the tickets handed out that day. The name comes from
    // the plan and stays, so the roll-up and the analytics screen agree.
    issued: integer('issued').notNull().default(0),
    served: integer('served').notNull().default(0),
    noShows: integer('no_shows').notNull().default(0),
    leaves: integer('leaves').notNull().default(0),
    transfers: integer('transfers').notNull().default(0),
    waitP50: integer('wait_p50'),
    waitP90: integer('wait_p90'),
    serviceP50: integer('service_p50'),
    peakHour: integer('peak_hour'),
  },
  (table) => [primaryKey({ columns: [table.serviceId, table.day] })],
);

export const pushSubscription = sqliteTable(
  'push_subscription',
  {
    id: id(),
    ticketId: text('ticket_id').notNull(),
    locationId: text('location_id').notNull(),
    endpoint: text('endpoint').notNull(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    createdAt: createdAt(),
    nearSentAt: integer('near_sent_at'),
    calledSentAt: integer('called_sent_at'),
    failedAt: integer('failed_at'),
  },
  (table) => [
    uniqueIndex('push_endpoint').on(table.endpoint),
    index('push_ticket').on(table.ticketId),
    index('push_location').on(table.locationId),
  ],
);
