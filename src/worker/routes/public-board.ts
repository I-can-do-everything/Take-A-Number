import { Hono } from 'hono';
import type { AppBindings } from '../env';
import { askObject } from '../queue/client';
import { loadLocationConfig } from '../queue/config';
import type { QueueSnapshot } from '../queue/protocol';
import { boardView } from '../queue/view';

/**
 * The public board is the wall display with no token and no pairing: a page
 * anyone at the door can open. It is off until a manager turns it on, and it
 * reads the same view the display does, so it can carry a number and nothing
 * about the person holding it.
 */
export const publicBoardRoutes = new Hono<AppBindings>();

publicBoardRoutes.get('/board/:joinCode', async (c) => {
  const joinCode = c.req.param('joinCode');
  if (joinCode.length === 0 || joinCode.length > 80) {
    return c.json({ error: 'This board is not open to the public.' }, 404);
  }

  const row = await c.env.DB.prepare(
    `SELECT id
       FROM location
      WHERE join_code = ? AND public_board = 1 AND archived_at IS NULL`,
  )
    .bind(joinCode)
    .first<{ id: string }>();

  if (!row) return c.json({ error: 'This board is not open to the public.' }, 404);

  const location = await loadLocationConfig(c.env.DB, row.id);
  if (!location) return c.json({ error: 'This board is not open to the public.' }, 404);

  const snapshot = await askObject<QueueSnapshot>(c.env, location.config.locationId, {
    type: 'snapshot',
    config: location.config,
  });

  const business = await c.env.DB.prepare('SELECT name FROM business WHERE id = ?')
    .bind(location.businessId)
    .first<{ name: string }>();

  c.header('Cache-Control', 'no-store');
  return c.json({
    business: { name: business?.name ?? '' },
    location: { name: location.name, joinCode: location.joinCode },
    board: boardView(snapshot),
  });
});
