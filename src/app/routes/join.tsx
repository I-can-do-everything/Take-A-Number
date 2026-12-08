import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { type ReactNode, useEffect, useState } from 'react';
import { t } from '../../i18n';
import { ApiError, getJson, post } from '../api';

interface ServiceRow {
  id: string;
  name: string;
  slug: string;
  paused: boolean;
  waiting: number;
  waitCopy: string;
}

interface JoinInfo {
  location: { name: string; joinCode: string };
  locationOpen: boolean;
  /** The next opening window, as "9:00 on Monday", when the door is shut. */
  closedUntil: string | null;
  services: ServiceRow[];
}

interface JoinReply {
  ticket: { number: string };
}

/** The device id is what stops the same phone taking two places in one line. */
function deviceId(): string {
  const key = 'tan-device';
  const held = localStorage.getItem(key);
  if (held && held.length >= 16) return held;

  const fresh = crypto.randomUUID();
  localStorage.setItem(key, fresh);
  return fresh;
}

export function Join() {
  const { joinCode } = useParams({ from: '/$joinCode' });
  return <JoinScreen joinCode={joinCode} mode="phone" />;
}

export function JoinAtService() {
  const { joinCode, serviceSlug } = useParams({ from: '/$joinCode/$serviceSlug' });
  return <JoinScreen joinCode={joinCode} serviceSlug={serviceSlug} mode="phone" />;
}

/** A tablet in a doorway: the same screen without the name field. */
export function Kiosk() {
  const { joinCode } = useParams({ from: '/kiosk/$joinCode' });
  return <JoinScreen joinCode={joinCode} mode="kiosk" />;
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="shell">
      <section className="join">{children}</section>
    </div>
  );
}

/**
 * Joining is one screen with one decision: which line, and what to call you.
 * A single-service location skips the choice entirely, because the reason a
 * person is standing at a door is to get a number, not to fill in a form.
 */
function JoinScreen({
  joinCode,
  serviceSlug,
  mode,
}: {
  joinCode: string;
  serviceSlug?: string;
  mode: 'phone' | 'kiosk';
}) {
  const navigate = useNavigate();
  const kiosk = mode === 'kiosk';
  const [info, setInfo] = useState<JoinInfo | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [firstName, setFirstName] = useState('');
  const [already, setAlready] = useState(false);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [taken, setTaken] = useState<string | null>(null);

  useEffect(() => {
    let live = true;

    getJson<JoinInfo>(`/api/join/${encodeURIComponent(joinCode)}`)
      .then((body) => {
        if (!live) return;
        setInfo(body);

        const bySlug = serviceSlug
          ? body.services.find((row) => row.slug === serviceSlug)
          : undefined;
        const only = body.services.length === 1 ? body.services[0] : undefined;
        setChosen(bySlug?.id ?? only?.id ?? null);
      })
      .catch((error: unknown) => {
        if (!live) return;
        setMissing(true);
        setFailure(error instanceof ApiError ? error.message : t('join.missingError'));
      });

    // A kiosk never holds a ticket, so it never shows one either.
    if (!kiosk) {
      getJson<{ location: { joinCode: string } }>('/api/ticket')
        .then((body) => {
          if (live) setAlready(body.location.joinCode === joinCode);
        })
        .catch(() => undefined);
    }

    return () => {
      live = false;
    };
  }, [joinCode, serviceSlug, kiosk]);

  // A kiosk hands the screen back on its own, so the next person is not
  // looking at somebody else's number.
  useEffect(() => {
    if (taken === null) return;
    const timer = window.setTimeout(() => setTaken(null), 20_000);
    return () => window.clearTimeout(timer);
  }, [taken]);

  const service = info?.services.find((row) => row.id === chosen) ?? null;

  async function join(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!service || service.paused) {
      setFailure(t('join.choose'));
      return;
    }

    setBusy(true);
    setFailure(null);
    try {
      const reply = await post<JoinReply>(`/api/join/${encodeURIComponent(joinCode)}`, {
        serviceId: service.id,
        firstName: firstName.trim() === '' ? undefined : firstName.trim(),
        deviceId: deviceId(),
        source: kiosk ? 'kiosk' : 'qr',
      });

      if (kiosk) setTaken(reply.ticket.number);
      else await navigate({ to: '/ticket' });
    } catch (error) {
      setFailure(error instanceof ApiError ? error.message : t('join.failed'));
    } finally {
      setBusy(false);
    }
  }

  if (taken !== null) {
    return (
      <Frame>
        <p className="label">{info?.location.name ?? ''}</p>
        <h1 className="ticket-number" dir="ltr">
          {taken}
        </h1>
        <p className="join__title">{t('kiosk.after')}</p>
        <div className="actions">
          <button type="button" className="button" onClick={() => setTaken(null)}>
            {t('kiosk.reset')}
          </button>
        </div>
      </Frame>
    );
  }

  if (already) {
    return (
      <Frame>
        <p className="label">{info?.location.name ?? t('join.eyebrow')}</p>
        <h1 className="join__title">{t('join.alreadyTitle')}</h1>
        <p className="join__lede">{t('join.alreadyLede')}</p>
        <Link to="/ticket" className="button button--primary">
          {t('join.showNumber')}
        </Link>
      </Frame>
    );
  }

  if (missing) {
    return (
      <Frame>
        <p className="label">{t('join.eyebrow')}</p>
        <h1 className="join__title">{t('join.missingTitle')}</h1>
        <p className="join__lede">{failure ?? t('join.missingLede')}</p>
        <Link to="/" className="link-quiet">
          {t('join.back')}
        </Link>
      </Frame>
    );
  }

  if (!info) {
    return (
      <Frame>
        <p className="label">{t('join.eyebrow')}</p>
        <p className="join__lede">{t('join.loading')}</p>
      </Frame>
    );
  }

  if (!info.locationOpen) {
    return (
      <Frame>
        <p className="label">{info.location.name}</p>
        <h1 className="join__title">{t('join.closedTitle')}</h1>
        <p className="join__lede">
          {info.closedUntil === null
            ? t('join.closedLede')
            : t('join.closedAt', { when: info.closedUntil })}
        </p>
      </Frame>
    );
  }

  return (
    <Frame>
      <p className="label">{info.location.name}</p>
      <h1 className="join__title">{kiosk ? t('kiosk.title') : t('join.title')}</h1>
      <p className="join__lede">{kiosk ? t('kiosk.lede') : t('join.lede')}</p>

      <form onSubmit={(event) => void join(event)}>
        {info.services.length > 1 ? (
          <fieldset className="join__services">
            <legend className="label">{t('join.line')}</legend>
            {info.services.map((row) => (
              <label
                key={row.id}
                className={`join__service${row.paused ? ' join__service--paused' : ''}`}
              >
                <span className="join__choice">
                  <input
                    type="radio"
                    name="service"
                    value={row.id}
                    checked={chosen === row.id}
                    disabled={row.paused}
                    onChange={() => setChosen(row.id)}
                  />
                  {row.name}
                </span>
                <span className="join__wait">{row.paused ? t('join.paused') : row.waitCopy}</span>
              </label>
            ))}
          </fieldset>
        ) : (
          <p className="join__single">
            <span>{info.services[0]?.name ?? t('join.line')}</span>
            <span className="join__wait">
              {info.services[0]?.paused ? t('join.paused') : (info.services[0]?.waitCopy ?? '')}
            </span>
          </p>
        )}

        {kiosk ? null : (
          <div className="field">
            <label htmlFor="first-name">{t('join.firstName')}</label>
            <input
              id="first-name"
              name="firstName"
              value={firstName}
              maxLength={40}
              autoComplete="given-name"
              onChange={(event) => setFirstName(event.target.value)}
            />
            <p className="hint">{t('join.onlyDesk')}</p>
          </div>
        )}

        {service?.paused ? <p className="notice notice--stop">{t('join.pausedNote')}</p> : null}

        {failure ? (
          <p className="notice notice--stop" role="alert">
            {failure}
          </p>
        ) : null}

        <div className="actions">
          <button
            type="submit"
            className="button button--primary"
            disabled={busy || !service || service.paused}
          >
            {busy ? t('join.joining') : kiosk ? t('kiosk.submit') : t('join.submit')}
          </button>
        </div>
      </form>
    </Frame>
  );
}
