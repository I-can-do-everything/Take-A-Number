import { Link } from '@tanstack/react-router';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { t } from '../../i18n';
import type { CustomerView } from '../../worker/queue/view';
import { ApiError, getJson, post } from '../api';
import { enableNotifications, type NotifyState, notifyState } from '../push';

interface TicketBody {
  view: CustomerView;
  location: { name: string; joinCode: string };
}

function since(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) {
    return t(total === 1 ? 'time.second' : 'time.seconds', { count: total });
  }
  const minutes = Math.floor(total / 60);
  return t(minutes === 1 ? 'time.minute' : 'time.minutes', { count: minutes });
}

function clock(at: number | null): string {
  if (at === null) return '';
  return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(at);
}

/**
 * The chime is two tones from the browser's own audio engine, so the app ships
 * no sound file. A browser that blocks audio until a tap simply stays silent;
 * the screen has already changed by then.
 */
function chime(): void {
  try {
    const context = new AudioContext();
    for (const [index, frequency] of [880, 1174.66].entries()) {
      const start = context.currentTime + index * 0.22;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.2, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.18);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.2);
    }
    window.setTimeout(() => void context.close(), 1_200);
  } catch {
    // Sound is a courtesy, not the delivery.
  }
}

function Ended({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="ticket__state">
      <p className="ticket__line">{title}</p>
      {children}
    </div>
  );
}

function JoinAgain({ joinCode }: { joinCode: string }) {
  return (
    <Link to="/$joinCode" params={{ joinCode }} className="button">
      {t('ticket.joinAgain')}
    </Link>
  );
}

/**
 * The ticket is server-authoritative like the console: the socket sends the
 * whole ticket, including how the visit ended, so a reload lands in the same
 * state. When the socket drops the last state stays on screen with the time it
 * arrived, because an empty screen would read as "my place is gone".
 */
export function Ticket() {
  const [view, setView] = useState<CustomerView | null>(null);
  const [place, setPlace] = useState<{ name: string; joinCode: string } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [ended, setEnded] = useState(false);
  const [connected, setConnected] = useState(false);
  const [receivedAt, setReceivedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [notify, setNotify] = useState<NotifyState>('unknown');
  const previous = useRef<string | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    void notifyState().then(setNotify);
  }, []);

  useEffect(() => {
    let closed = false;
    let socket: WebSocket | null = null;
    let retry: number | undefined;
    let attempt = 0;

    getJson<TicketBody>('/api/ticket')
      .then((body) => {
        if (closed) return;
        setView(body.view);
        setPlace(body.location);
        setReceivedAt(Date.now());
      })
      .catch((error: unknown) => {
        if (closed) return;
        if (error instanceof ApiError && error.status === 410) setEnded(true);
        else setFailure(error instanceof ApiError ? error.message : t('ticket.loadFailed'));
      });

    const connect = () => {
      const url = new URL('/api/ticket/socket', window.location.href);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(url);

      socket.onopen = () => {
        if (closed) return;
        attempt = 0;
        setConnected(true);
      };

      socket.onmessage = (event: MessageEvent) => {
        try {
          const parsed: unknown = JSON.parse(String(event.data));
          if (typeof parsed !== 'object' || parsed === null) return;

          const envelope = parsed as { type?: unknown; gone?: unknown };
          if (envelope.type !== 'state') return;
          if (envelope.gone === true) {
            setEnded(true);
            return;
          }

          const next = parsed as CustomerView;
          if (next.ticket) {
            setView(next);
            setReceivedAt(Date.now());
          }
        } catch {
          // A message that is not ours is ignored rather than shown.
        }
      };

      socket.onclose = () => {
        if (closed) return;
        setConnected(false);
        attempt += 1;
        retry = window.setTimeout(connect, Math.min(10_000, 500 * 2 ** attempt));
      };

      socket.onerror = () => socket?.close();
    };

    connect();

    return () => {
      closed = true;
      window.clearTimeout(retry);
      socket?.close();
    };
  }, []);

  useEffect(() => {
    const state = view?.ticket.state ?? null;
    if (state === 'called' && previous.current !== 'called') {
      chime();
      navigator.vibrate?.([140, 80, 140]);
    }
    previous.current = state;
  }, [view]);

  async function act(path: string): Promise<void> {
    setBusy(true);
    setFailure(null);
    try {
      const result = await post<{ view: CustomerView | null }>(path);
      if (result.view) {
        setView(result.view);
        setReceivedAt(Date.now());
      }
    } catch (error) {
      setFailure(error instanceof ApiError ? error.message : t('ticket.loadFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function askForNotifications(): Promise<void> {
    try {
      setNotify(await enableNotifications());
    } catch {
      setNotify('unavailable');
    }
  }

  if (ended) {
    return (
      <div className="shell">
        <section className="join">
          <p className="label">{t('ticket.eyebrow')}</p>
          <h1 className="join__title">{t('ticket.endedTitle')}</h1>
          <p className="join__lede">{t('ticket.endedLede')}</p>
          {place ? (
            <Link
              to="/$joinCode"
              params={{ joinCode: place.joinCode }}
              className="button button--primary"
            >
              {t('ticket.joinAgain')}
            </Link>
          ) : null}
        </section>
      </div>
    );
  }

  if (!view) {
    return (
      <div className="shell">
        <section className="join">
          <p className="label">{t('ticket.eyebrow')}</p>
          <h1 className="join__title">{failure ?? t('ticket.loading')}</h1>
          {failure ? (
            <p className="join__lede">
              <Link to="/" className="link-quiet">
                {t('join.back')}
              </Link>
            </p>
          ) : null}
        </section>
      </div>
    );
  }

  const ticket = view.ticket;
  const counter = ticket.counterName ?? t('ticket.theCounter');
  const offline = !connected && now - receivedAt > 3_000;

  return (
    <div className="shell">
      <section className={`ticket ticket--${ticket.state}`}>
        <div className="ticket__head">
          <p className="label">{ticket.serviceName}</p>
          <p className="label">{place?.name ?? ''}</p>
        </div>

        <h1 className="ticket-number" dir="ltr">
          <span className="visually-hidden">{t('ticket.spoken')}</span>
          {ticket.number}
        </h1>

        {ticket.state === 'waiting' ? (
          <div className="ticket__state">
            <p className="ticket__line" aria-live="polite">
              {view.ahead === null
                ? t('ticket.inLine')
                : view.ahead === 0
                  ? t('ticket.next')
                  : t('ticket.ahead', { count: view.ahead })}
            </p>
            <p className="ticket__wait">{view.waitCopy}</p>
          </div>
        ) : null}

        {ticket.state === 'called' ? (
          <div className="ticket__state" role="alert">
            <p className="ticket__line">{t('ticket.turn')}</p>
            <p className="ticket__wait">{t('ticket.goTo', { counter })}</p>
          </div>
        ) : null}

        {ticket.state === 'serving' ? (
          <div className="ticket__state">
            <p className="ticket__line" aria-live="polite">
              {t('ticket.serving', { counter })}
            </p>
          </div>
        ) : null}

        {ticket.state === 'served' ? (
          <Ended title={t('ticket.done')}>
            <p className="ticket__wait">{t('ticket.servedAt', { time: clock(ticket.servedAt) })}</p>
          </Ended>
        ) : null}

        {ticket.state === 'no_show' ? (
          <Ended title={t('ticket.missed')}>
            <JoinAgain joinCode={place?.joinCode ?? ''} />
          </Ended>
        ) : null}

        {ticket.state === 'left' ? (
          <Ended title={t('ticket.left')}>
            <JoinAgain joinCode={place?.joinCode ?? ''} />
          </Ended>
        ) : null}

        {ticket.state === 'transferred' ? (
          <Ended title={t('ticket.transferred')}>
            <p className="ticket__wait">{t('ticket.askDesk')}</p>
          </Ended>
        ) : null}

        {ticket.late && ticket.state === 'waiting' ? (
          <p className="notice ticket__note">{t('ticket.late')}</p>
        ) : null}

        {view.paused ? <p className="notice ticket__note">{t('ticket.paused')}</p> : null}

        {offline ? (
          <p className="notice ticket__note" role="status">
            {t('ticket.offline', { ago: since(now - receivedAt) })}
          </p>
        ) : null}

        {failure ? (
          <p className="notice notice--stop ticket__note" role="alert">
            {failure}
          </p>
        ) : null}

        <div className="ticket__actions">
          {ticket.state === 'waiting' ? (
            notify === 'on' ? (
              <p className="ticket__note">{t('ticket.notifyOn')}</p>
            ) : notify === 'blocked' ? (
              <p className="ticket__note">{t('ticket.notifyBlocked')}</p>
            ) : notify === 'unavailable' ? (
              <p className="ticket__note">{t('ticket.notifyFailed')}</p>
            ) : (
              <button
                type="button"
                className="button button--quiet"
                onClick={() => void askForNotifications()}
              >
                {t('ticket.notify')}
              </button>
            )
          ) : null}

          {ticket.state === 'waiting' && view.canMarkLate ? (
            <button
              type="button"
              className="button button--quiet"
              onClick={() => void act('/api/ticket/late')}
              disabled={busy}
            >
              {t('ticket.runningLate')}
            </button>
          ) : null}

          {ticket.state === 'waiting' && ticket.late ? (
            <button
              type="button"
              className="button button--quiet"
              onClick={() => void act('/api/ticket/undo-late')}
              disabled={busy}
            >
              {t('ticket.undo')}
            </button>
          ) : null}

          {view.canLeave ? (
            <button
              type="button"
              className="button button--quiet"
              onClick={() => void act('/api/ticket/leave')}
              disabled={busy}
            >
              {t('ticket.leave')}
            </button>
          ) : null}
        </div>

        {view.nowServing.length > 0 ? (
          <div className="ticket__board">
            <p className="label">{t('ticket.nowServing')}</p>
            <ul className="ticket__serving">
              {view.nowServing.map((row) => (
                <li key={`${row.counterName}-${row.number}`}>
                  <span className="mono" dir="ltr">
                    {row.number}
                  </span>
                  <span className="ticket__counter">{row.counterName}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
    </div>
  );
}
