/**
 * The lookups every admin route starts with. Each one takes the business id from
 * the session, never from the request, so a location or counter belonging to
 * someone else reads as missing rather than as forbidden.
 */
export interface LocationRow {
  id: string;
  name: string;
  address: string | null;
  time_zone: string;
  join_code: string;
  public_board: number;
}

export async function locationInBusiness(
  db: D1Database,
  businessId: string,
  locationId: string,
): Promise<LocationRow | null> {
  return db
    .prepare(
      `SELECT id, name, address, time_zone, join_code, public_board
         FROM location
        WHERE id = ? AND business_id = ? AND archived_at IS NULL`,
    )
    .bind(locationId, businessId)
    .first<LocationRow>();
}

export async function serviceInBusiness(
  db: D1Database,
  businessId: string,
  serviceId: string,
): Promise<{ id: string; location_id: string } | null> {
  return db
    .prepare(
      `SELECT s.id, s.location_id
         FROM service s
         JOIN location l ON l.id = s.location_id
        WHERE s.id = ? AND s.business_id = ? AND l.archived_at IS NULL`,
    )
    .bind(serviceId, businessId)
    .first<{ id: string; location_id: string }>();
}

export async function counterInBusiness(
  db: D1Database,
  businessId: string,
  counterId: string,
): Promise<{ id: string; location_id: string } | null> {
  return db
    .prepare(
      `SELECT c.id, c.location_id
         FROM counter c
         JOIN location l ON l.id = c.location_id
        WHERE c.id = ? AND c.business_id = ? AND l.archived_at IS NULL`,
    )
    .bind(counterId, businessId)
    .first<{ id: string; location_id: string }>();
}

/** A counter may only serve lines at its own location. */
export async function serviceIdsAt(
  db: D1Database,
  locationId: string,
  requested: string[],
): Promise<string[] | null> {
  const { results } = await db
    .prepare('SELECT id FROM service WHERE location_id = ?')
    .bind(locationId)
    .all<{ id: string }>();
  const known = new Set(results.map((row) => row.id));
  return requested.every((id) => known.has(id)) ? requested : null;
}

/** The services of one business, which is what a staff assignment may name. */
export async function serviceIdsInBusiness(
  db: D1Database,
  businessId: string,
  requested: string[],
): Promise<string[] | null> {
  const { results } = await db
    .prepare(
      `SELECT s.id
         FROM service s
         JOIN location l ON l.id = s.location_id
        WHERE s.business_id = ? AND l.archived_at IS NULL`,
    )
    .bind(businessId)
    .all<{ id: string }>();
  const known = new Set(results.map((row) => row.id));
  return requested.every((id) => known.has(id)) ? requested : null;
}
