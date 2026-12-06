export interface AuditEntry {
  businessId: string;
  actorStaffId: string | null;
  action: string;
  targetType: string;
  targetId: string;
  metadata?: Record<string, string | number | boolean>;
}

/**
 * There is no update or delete path for this table anywhere in the codebase,
 * which is what makes the log worth reading.
 */
export async function recordAudit(db: D1Database, entry: AuditEntry): Promise<void> {
  await db
    .prepare(
      `INSERT INTO audit_log (id, business_id, actor_staff_id, action, target_type, target_id, metadata, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      entry.businessId,
      entry.actorStaffId,
      entry.action,
      entry.targetType,
      entry.targetId,
      JSON.stringify(entry.metadata ?? {}),
      Date.now(),
    )
    .run();
}
