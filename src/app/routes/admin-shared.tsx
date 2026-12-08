import { Link } from '@tanstack/react-router';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, getJson } from '../api';

export interface AdminLocation {
  id: string;
  name: string;
  address: string | null;
  timeZone: string;
  joinCode: string;
  /** Whether `/{joinCode}/board` is open to anyone. */
  publicBoard: boolean;
}

export interface AdminLocationSummary extends AdminLocation {
  services: number;
  counters: number;
  /** Whether the door is open right now, from the weekly pattern. */
  openNow: boolean;
}

export interface AdminService {
  id: string;
  name: string;
  slug: string;
  prefix: string;
  active: boolean;
  noShowSeconds: number;
  capacityPerDay: number | null;
  serviceSecondsOverride: number | null;
}

export interface AdminCounter {
  id: string;
  name: string;
  open: boolean;
  serviceIds: string[];
}

export interface AdminDetail {
  location: AdminLocation;
  services: AdminService[];
  counters: AdminCounter[];
}

export type AdminRole = 'owner' | 'manager' | 'agent';

export interface AdminStaff {
  id: string;
  name: string;
  role: AdminRole;
  disabled: boolean;
  serviceIds: string[];
}

export interface AdminStaffService {
  id: string;
  name: string;
  locationName: string;
}

export interface AdminDisplay {
  id: string;
  name: string;
  pairedAt: number;
  lastSeenAt: number | null;
}

export interface AdminAuditEntry {
  id: string;
  actorId: string | null;
  actorName: string;
  action: string;
  targetType: string;
  targetId: string;
  metadata: string;
  createdAt: number;
}

export interface AdminHours {
  timeZone: string;
  days: { weekday: number; opensAt: number; closesAt: number }[];
  exceptions: {
    date: string;
    closed: boolean;
    opensAt: number | null;
    closesAt: number | null;
  }[];
  openNow: boolean;
  closedUntil: string | null;
}

export function message(error: unknown): string {
  return error instanceof ApiError ? error.message : 'That did not work. Try again.';
}

export function AdminNav() {
  return (
    <nav className="admin__nav" aria-label="Admin">
      <Link to="/admin/overview" activeProps={{ 'aria-current': 'page' }}>
        Overview
      </Link>
      <Link to="/admin/analytics" activeProps={{ 'aria-current': 'page' }}>
        Analytics
      </Link>
      <Link to="/admin/locations" activeProps={{ 'aria-current': 'page' }}>
        Locations
      </Link>
      <Link to="/admin/services" activeProps={{ 'aria-current': 'page' }}>
        Services
      </Link>
      <Link to="/admin/counters" activeProps={{ 'aria-current': 'page' }}>
        Counters
      </Link>
      <Link to="/admin/hours" activeProps={{ 'aria-current': 'page' }}>
        Hours
      </Link>
      <Link to="/admin/staff" activeProps={{ 'aria-current': 'page' }}>
        Staff
      </Link>
      <Link to="/admin/displays" activeProps={{ 'aria-current': 'page' }}>
        Displays
      </Link>
      <Link to="/admin/api-keys" activeProps={{ 'aria-current': 'page' }}>
        API keys
      </Link>
      <Link to="/admin/webhooks" activeProps={{ 'aria-current': 'page' }}>
        Webhooks
      </Link>
      <Link to="/admin/audit" activeProps={{ 'aria-current': 'page' }}>
        Audit log
      </Link>
    </nav>
  );
}

export function AdminShell({
  title,
  lede,
  children,
}: {
  title: string;
  lede?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="shell admin">
      <header className="admin__head">
        <div>
          <p className="label">Admin</p>
          <h1 className="admin__title">{title}</h1>
        </div>
        <AdminNav />
      </header>
      {lede === undefined ? null : <p className="admin__lede">{lede}</p>}
      {children}
    </div>
  );
}

/** The location list every admin page starts from, and a way to reread it. */
export function useAdminLocations() {
  const [locations, setLocations] = useState<AdminLocationSummary[]>([]);
  const [failure, setFailure] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const body = await getJson<{ locations: AdminLocationSummary[] }>('/api/admin/locations');
      setLocations(body.locations);
      setFailure(null);
    } catch (error) {
      setFailure(message(error));
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { locations, failure, reload };
}

/** The page works on one location at a time, starting with the first. */
export function useSelectedLocation(locations: AdminLocationSummary[]) {
  const [locationId, setLocationId] = useState<string | null>(null);

  useEffect(() => {
    if (locationId === null && locations.length > 0) {
      setLocationId(locations[0]?.id ?? null);
    }
  }, [locations, locationId]);

  return [locationId, setLocationId] as const;
}

/** One location's full configuration, reread after each save. */
export function useAdminDetail(locationId: string | null) {
  const [detail, setDetail] = useState<AdminDetail | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (locationId === null) {
      setDetail(null);
      return;
    }

    try {
      const body = await getJson<AdminDetail>(`/api/admin/locations/${locationId}`);
      setDetail(body);
      setFailure(null);
    } catch (error) {
      setFailure(message(error));
    }
  }, [locationId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { detail, failure, reload };
}

/** A location picker appears only when there is a choice to make. */
export function LocationSelect({
  locations,
  value,
  onChange,
}: {
  locations: AdminLocationSummary[];
  value: string | null;
  onChange: (id: string) => void;
}) {
  if (locations.length < 2) return null;

  return (
    <div className="field admin__picker">
      <label htmlFor="admin-location">Location</label>
      <select
        id="admin-location"
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value)}
      >
        {locations.map((row) => (
          <option key={row.id} value={row.id}>
            {row.name}
          </option>
        ))}
      </select>
    </div>
  );
}

export function AdminNotice({ text }: { text: string }) {
  return (
    <p className="notice notice--signal admin__notice" role="status">
      {text}
    </p>
  );
}

export function AdminFailure({ text }: { text: string }) {
  return (
    <p className="notice notice--stop admin__notice" role="alert">
      {text}
    </p>
  );
}
