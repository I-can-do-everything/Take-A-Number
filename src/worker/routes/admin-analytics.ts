import { Hono } from 'hono';
import { z } from 'zod';
import { buildReport, reportCsv, waitCopy } from '../analytics/report';
import type { AppBindings } from '../env';
import { requireRole } from '../middleware/auth';
import { locationInBusiness } from './admin-support';

const analyticsQuery = z.object({
  locationId: z.string().min(1).max(64),
  days: z.coerce.number().int().min(1).max(90).default(7),
});

export const adminAnalyticsRoutes = new Hono<AppBindings>();

adminAnalyticsRoutes.get('/admin/analytics', requireRole('owner', 'manager'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const parsed = analyticsQuery.safeParse({
    locationId: c.req.query('locationId'),
    days: c.req.query('days') ?? undefined,
  });
  if (!parsed.success) return c.json({ error: 'Pick a location.' }, 400);

  const location = await locationInBusiness(c.env.DB, principal.businessId, parsed.data.locationId);
  if (!location) return c.json({ error: 'No such location.' }, 404);

  const report = await buildReport(c.env.DB, {
    businessId: principal.businessId,
    locationId: location.id,
    timeZone: location.time_zone,
    days: parsed.data.days,
  });

  return c.json({ report, waitCopy: waitCopy(report) });
});

/** The same numbers as a file, because a chart in a browser is not a report. */
adminAnalyticsRoutes.get('/admin/analytics.csv', requireRole('owner', 'manager'), async (c) => {
  const principal = c.get('principal');
  if (!principal) return c.json({ error: 'Sign in to continue.' }, 401);

  const parsed = analyticsQuery.safeParse({
    locationId: c.req.query('locationId'),
    days: c.req.query('days') ?? undefined,
  });
  if (!parsed.success) return c.json({ error: 'Pick a location.' }, 400);

  const location = await locationInBusiness(c.env.DB, principal.businessId, parsed.data.locationId);
  if (!location) return c.json({ error: 'No such location.' }, 404);

  const report = await buildReport(c.env.DB, {
    businessId: principal.businessId,
    locationId: location.id,
    timeZone: location.time_zone,
    days: parsed.data.days,
  });

  c.header('Content-Type', 'text/csv; charset=utf-8');
  c.header(
    'Content-Disposition',
    `attachment; filename="analytics-${location.join_code}-${report.window.to}.csv"`,
  );
  c.header('Cache-Control', 'no-store');
  return c.body(reportCsv(report));
});
