import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { getJson, post } from '../api';
import {
  AdminFailure,
  AdminNotice,
  type AdminRole,
  AdminShell,
  type AdminStaffService,
  message,
  type AdminStaff as StaffMember,
} from './admin-shared';

interface StaffBody {
  staff: StaffMember[];
  liveOwners: number;
  services: AdminStaffService[];
}

const ROLES: AdminRole[] = ['owner', 'manager', 'agent'];

function Lines({
  services,
  chosen,
  onChange,
  name,
  disabled,
}: {
  services: AdminStaffService[];
  chosen: string[];
  onChange: (ids: string[]) => void;
  name: string;
  disabled: boolean;
}) {
  if (services.length === 0) {
    return <p className="hint">This business has no line yet, so there is nothing to assign.</p>;
  }

  return (
    <fieldset className="admin__checks">
      <legend>Lines this person works</legend>
      {services.map((service) => (
        <label className="admin__check" key={service.id}>
          <input
            type="checkbox"
            name={name}
            value={service.id}
            checked={chosen.includes(service.id)}
            disabled={disabled}
            onChange={(event) =>
              onChange(
                event.target.checked
                  ? [...chosen, service.id]
                  : chosen.filter((id) => id !== service.id),
              )
            }
          />
          {service.name} <span className="hint">{service.locationName}</span>
        </label>
      ))}
    </fieldset>
  );
}

function PersonRow({
  person,
  services,
  canManage,
  liveOwners,
  onSaved,
}: {
  person: StaffMember;
  services: AdminStaffService[];
  canManage: boolean;
  liveOwners: number;
  onSaved: () => void;
}) {
  const [role, setRole] = useState<AdminRole>(person.role);
  const [serviceIds, setServiceIds] = useState(person.serviceIds);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const id = `staff-${person.id}`;
  const lastOwner = person.role === 'owner' && liveOwners <= 1 && !person.disabled;

  async function saveRole(next: AdminRole): Promise<void> {
    setRole(next);
    setBusy(true);
    setNotice(null);
    setFailure(null);
    try {
      await post(`/api/admin/staff/${person.id}/role`, { role: next });
      setNotice('Saved.');
      onSaved();
    } catch (error) {
      setRole(person.role);
      setFailure(message(error));
    } finally {
      setBusy(false);
    }
  }

  async function saveServices(): Promise<void> {
    setBusy(true);
    setNotice(null);
    setFailure(null);
    try {
      await post(`/api/admin/staff/${person.id}/services`, { serviceIds });
      setNotice('Saved.');
      onSaved();
    } catch (error) {
      setFailure(message(error));
    } finally {
      setBusy(false);
    }
  }

  async function remove(): Promise<void> {
    setBusy(true);
    setNotice(null);
    setFailure(null);
    try {
      await post(`/api/admin/staff/${person.id}/remove`);
      setNotice('Removed. Their sessions stopped working immediately.');
      onSaved();
    } catch (error) {
      setFailure(message(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="admin__card" aria-labelledby={`${id}-title`}>
      <div className="admin__card-head">
        <h2 className="admin__card-title" id={`${id}-title`}>
          {person.name}
        </h2>
        <p className="admin__code">
          {person.disabled ? 'Removed' : person.role} · {serviceIds.length} lines
        </p>
      </div>

      <div className="admin__grid">
        <div className="field">
          <label htmlFor={`${id}-role`}>Role</label>
          <select
            id={`${id}-role`}
            value={role}
            disabled={!canManage || busy || person.disabled}
            onChange={(event) => void saveRole(event.target.value as AdminRole)}
          >
            {ROLES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
          {lastOwner ? <span className="hint">The last owner cannot step down.</span> : null}
        </div>
      </div>

      <Lines
        name={`${id}-lines`}
        services={services}
        chosen={serviceIds}
        onChange={setServiceIds}
        disabled={busy || person.disabled}
      />

      <div className="admin__actions">
        <button
          type="button"
          className="button"
          disabled={busy || person.disabled}
          onClick={() => void saveServices()}
        >
          Save lines
        </button>
        {canManage && !person.disabled ? (
          <button
            type="button"
            className="button button--quiet"
            disabled={busy || lastOwner}
            onClick={() => void remove()}
          >
            Remove
          </button>
        ) : null}
      </div>

      {notice ? <AdminNotice text={notice} /> : null}
      {failure ? <AdminFailure text={failure} /> : null}
    </section>
  );
}

function Invite({ services, onInvited }: { services: AdminStaffService[]; onInvited: () => void }) {
  const [role, setRole] = useState<AdminRole>('agent');
  const [serviceIds, setServiceIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  async function invite(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setLink(null);
    setFailure(null);
    try {
      const reply = await post<{ link: string }>('/api/staff/invite', {
        role,
        services: serviceIds,
      });
      setLink(`${window.location.origin}${reply.link}`);
      onInvited();
    } catch (error) {
      setFailure(message(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="admin__card" aria-labelledby="invite-title">
      <h2 className="admin__card-title" id="invite-title">
        Invite someone
      </h2>

      <form onSubmit={(event) => void invite(event)}>
        <div className="field">
          <label htmlFor="invite-role">Role</label>
          <select
            id="invite-role"
            value={role}
            onChange={(event) => setRole(event.target.value as AdminRole)}
          >
            <option value="agent">agent</option>
            <option value="manager">manager</option>
          </select>
        </div>

        <Lines
          name="invite-lines"
          services={services}
          chosen={serviceIds}
          onChange={setServiceIds}
          disabled={busy}
        />

        <div className="admin__actions">
          <button type="submit" className="button" disabled={busy}>
            Make an invite link
          </button>
        </div>
      </form>

      {link ? (
        <AdminNotice
          text={`Send this link to them. It works once and expires in seven days: ${link}`}
        />
      ) : null}
      {failure ? <AdminFailure text={failure} /> : null}
    </section>
  );
}

export function AdminStaff() {
  const [body, setBody] = useState<StaffBody | null>(null);
  const [me, setMe] = useState<{ role: AdminRole } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [staff, who] = await Promise.all([
        getJson<StaffBody>('/api/admin/staff'),
        getJson<{ role: AdminRole }>('/api/me'),
      ]);
      setBody(staff);
      setMe(who);
      setFailure(null);
    } catch (error) {
      setFailure(message(error));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const canManage = me?.role === 'owner';

  return (
    <AdminShell
      title="Staff"
      lede="A manager configures the business. An agent works only the lines assigned here. Removing someone ends their sessions at once."
    >
      {failure ? <AdminFailure text={failure} /> : null}

      {body ? (
        <>
          {body.staff.length === 0 ? <p className="admin__empty">Nobody is listed yet.</p> : null}

          {body.staff.map((person) => (
            <PersonRow
              key={person.id}
              person={person}
              services={body.services}
              canManage={canManage}
              liveOwners={body.liveOwners}
              onSaved={load}
            />
          ))}

          {canManage ? <Invite services={body.services} onInvited={load} /> : null}
          {canManage ? null : (
            <p className="hint">
              Only an owner can change a role, invite someone or remove someone.
            </p>
          )}
        </>
      ) : null}
    </AdminShell>
  );
}
