import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import type { CustomerView } from '../../worker/queue/view';
import { ApiError, getJson, post } from '../api';

interface TicketBody {
  view: CustomerView;
  location: { name: string; joinCode: string };
}

function since(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total} ${total === 1 ? 'second' : 'seconds'}`;
  const minutes = Math.floor(total / 60);
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

function clock(at: number | null): string {
  if (at === null) return '';
  try {
    return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(at);
  } catch {
    return '';
  }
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
  const previous = useRef<string | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(timer);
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
        else setFailure(error instanceof ApiError ? error.message : 'That did not work.');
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
      setFailure(error instanceof ApiError ? error.message : 'That did not work. Try again.');
    } finally {
      setBusy(false);
    }
  }

  if (ended) {
    return (
      <div className="shell">
        <section className="join">
          <p className="label">Ticket</p>
          <h1 className="join__title">This ticket has ended</h1>
          <p className="join__lede">The number is no longer in the line.</p>
          {place ? (
            <Link
              to="/$joinCode"
              params={{ joinCode: place.joinCode }}
              className="button button--primary"
            >
              Join again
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
          <p className="label">Ticket</p>
          <h1 className="join__title">{failure ?? 'Loading your ticket'}</h1>
          {failure ? (
            <p className="join__lede">
              <Link to="/" className="link-quiet">
                Back to the start
              </Link>
            </p>
          ) : null}
        </section>
      </div>
    );
  }

  const ticket = view.ticket;
  const offline = !connected && now - receivedAt > 3_000;

  return (
    <div className="shell">
      <section className={`ticket ticket--${ticket.state}`}>
        <div className="ticket__head">
          <p className="label">{ticket.serviceName}</p>
          <p className="label">{place?.name ?? ''}</p>
        </div>

        <p className="ticket-number">
          <span className="visually-hidden">Your number is </span>
          {ticket.number}
        </p>

        {ticket.state === 'waiting' ? (
          <div className="ticket__state">
            <p className="ticket__line" aria-live="polite">
              {view.ahead === null
                ? 'In line'
                : view.ahead === 0
                  ? 'You are next'
                  : `${view.ahead} ahead of you`}
            </p>
            <p className="ticket__wait">{view.waitCopy}</p>
          </div>
        ) : null}

        {ticket.state === 'called' ? (
          <div className="ticket__state" role="alert">
            <p className="ticket__line">It is your turn</p>
            <p className="ticket__wait">Go to {ticket.counterName ?? 'the counter'}.</p>
          </div>
        ) : null}

        {ticket.state === 'serving' ? (
          <div className="ticket__state">
            <p className="ticket__line" aria-live="polite">
              You are being served at {ticket.counterName ?? 'the counter'}.
            </p>
          </div>
        ) : null}

        {ticket.state === 'served' ? (
          <div className="ticket__state">
            <p className="ticket__line">Done. Thank you.</p>
            <p className="ticket__wait">Served at {clock(ticket.finishedAt ?? ticket.servedAt)}</p>
          </div>
        ) : null}

        {ticket.state === 'no_show' ? (
          <div className="ticket__state">
            <p className="ticket__line">You missed your turn.</p>
            <Link to="/$joinCode" params={{ joinCode: place?.joinCode ?? '' }} className="button">
              Join again
            </Link>
          </div>
        ) : null}

        {ticket.state === 'left' ? (
          <div className="ticket__state">
            <p className="ticket__line">You left the line.</p>
            <Link to="/$joinCode" params={{ joinCode: place?.joinCode ?? '' }} className="button">
              Join again
            </Link>
          </div>
        ) : null}

        {ticket.state === 'transferred' ? (
          <div className="ticket__state">
            <p className="ticket__line">You have been moved to another line.</p>
            <p className="ticket__wait">Ask the desk for your new number.</p>
          </div>
        ) : null}

        {ticket.late && ticket.state === 'waiting' ? (
          <p className="notice ticket__note">You told the desk you are running late.</p>
        ) : null}

        {view.paused ? <p className="notice ticket__note">This line is paused.</p> : null}

        {offline ? (
          <p className="notice ticket__note" role="status">
            Last updated {since(now - receivedAt)} ago. Reconnecting.
          </p>
        ) : null}

        {failure ? (
          <p className="notice notice--stop ticket__note" role="alert">
            {failure}
          </p>
        ) : null}

        <div className="ticket__actions">
          {ticket.state === 'waiting' && view.canMarkLate ? (
            <button
              type="button"
              className="button button--quiet"
              onClick={() => void act('/api/ticket/late')}
              disabled={busy}
            >
              Tell the desk I am running late
            </button>
          ) : null}

          {ticket.state === 'waiting' && ticket.late ? (
            <button
              type="button"
              className="button button--quiet"
              onClick={() => void act('/api/ticket/undo-late')}
              disabled={busy}
            >
              Undo
            </button>
          ) : null}

          {view.canLeave ? (
            <button
              type="button"
              className="button button--quiet"
              onClick={() => void act('/api/ticket/leave')}
              disabled={busy}
            >
              Leave the line
            </button>
          ) : null}
        </div>

        {view.nowServing.length > 0 ? (
          <div className="ticket__board">
            <p className="label">Now serving</p>
            <ul className="ticket__serving">
              {view.nowServing.map((row) => (
                <li key={`${row.counterName}-${row.number}`}>
                  <span className="mono">{row.number}</span>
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
