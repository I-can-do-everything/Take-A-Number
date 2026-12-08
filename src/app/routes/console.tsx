import { type FormEvent, useEffect, useRef, useState } from 'react';
import type { QueueView } from '../../worker/queue/view';
import { ApiError, getJson, post } from '../api';

interface LocationRow {
  id: string;
  name: string;
  joinCode: string;
}

interface QueueReply {
  queue?: QueueView;
}

function message(error: unknown): string {
  return error instanceof ApiError ? error.message : 'That did not work. Try again.';
}

function since(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total} ${total === 1 ? 'second' : 'seconds'}`;
  const minutes = Math.floor(total / 60);
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

function deadline(calledAt: number, noShowSeconds: number, now: number): string {
  const remaining = Math.ceil((calledAt + noShowSeconds * 1000 - now) / 1000);
  if (remaining > 0) {
    return `No-show in ${remaining} ${remaining === 1 ? 'second' : 'seconds'}`;
  }
  return 'The no-show time has passed.';
}

/**
 * The console is server-authoritative: every action is a POST that answers with
 * the whole queue, and the socket pushes the same shape to every screen. There
 * is no optimistic state to roll back, so two people at two desks cannot end up
 * with different ideas of the line.
 */
export function Console() {
  const [locations, setLocations] = useState<LocationRow[]>([]);
  const [location, setLocation] = useState<LocationRow | null>(null);
  const [view, setView] = useState<QueueView | null>(null);
  const [connected, setConnected] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [denied, setDenied] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [counterId, setCounterId] = useState<string | null>(null);
  const [serviceId, setServiceId] = useState<string | null>(null);
  const [moveTo, setMoveTo] = useState('');
  const [pairCode, setPairCode] = useState<string | null>(null);
  const [pairing, setPairing] = useState(false);
  const [role, setRole] = useState<string | null>(null);
  const [walkInName, setWalkInName] = useState('');
  const [walkInServiceId, setWalkInServiceId] = useState('');
  const [walkInError, setWalkInError] = useState<string | null>(null);
  const [addedNumber, setAddedNumber] = useState<string | null>(null);
  const walkInDialog = useRef<HTMLDialogElement>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let live = true;

    getJson<{ locations: LocationRow[] }>('/api/locations')
      .then((body) => {
        if (!live) return;
        setLocations(body.locations);
        setLocation(body.locations[0] ?? null);
        if (body.locations.length === 0) setFailure('No location is set up yet.');
      })
      .catch((error: unknown) => {
        if (live) setDenied(message(error));
      });

    return () => {
      live = false;
    };
  }, []);

  // Only a manager or an owner may pause a line, so the control is hidden from
  // an agent rather than offered and refused.
  useEffect(() => {
    let live = true;
    getJson<{ role: string }>('/api/me')
      .then((body) => {
        if (live) setRole(body.role);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!location) return;

    let closed = false;
    let socket: WebSocket | null = null;
    let retry: number | undefined;
    let attempt = 0;

    getJson<QueueView>(`/api/q/${location.id}`)
      .then((body) => {
        if (!closed) setView(body);
      })
      .catch((error: unknown) => {
        if (!closed) setFailure(message(error));
      });

    const connect = () => {
      const url = new URL(`/api/q/${location.id}/socket`, window.location.href);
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
          if (
            typeof parsed === 'object' &&
            parsed !== null &&
            (parsed as { type?: unknown }).type === 'state'
          ) {
            setView(parsed as QueueView);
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
  }, [location]);

  // The counter and line follow the view: a removed counter falls back to the
  // first open one, and an agent only ever sees counters they may use.
  useEffect(() => {
    if (!view) return;
    if (counterId === null || !view.counters.some((row) => row.id === counterId)) {
      const first = view.counters.find((row) => row.open) ?? view.counters[0];
      setCounterId(first?.id ?? null);
    }
  }, [view, counterId]);

  useEffect(() => {
    const counter = view?.counters.find((row) => row.id === counterId);
    if (!counter) return;
    if (serviceId === null || !counter.serviceIds.includes(serviceId)) {
      setServiceId(counter.serviceIds[0] ?? null);
    }
  }, [view, counterId, serviceId]);

  const counter =
    view?.counters.find((row) => row.id === counterId) ??
    view?.counters.find((row) => row.open) ??
    view?.counters[0] ??
    null;

  const serviceIds = counter?.serviceIds ?? [];
  const service =
    view?.services.find((row) => row.id === serviceId && serviceIds.includes(row.id)) ??
    view?.services.find((row) => serviceIds.includes(row.id)) ??
    null;

  const current = counter?.ticket ?? null;
  const nextRow = service
    ? (view?.waiting.find((row) => row.serviceId === service.id) ?? null)
    : null;
  const paused = (view?.services ?? []).filter((row) => row.paused);
  // Pausing needs no counter, so the first line stands in when none is chosen.
  const pauseTarget = service ?? view?.services[0] ?? null;
  const mayPause = role !== null && role !== 'agent';
  const canCall = Boolean(counter?.open && service) && !busy;
  const moves = (view?.services ?? []).filter(
    (row) => row.id !== current?.serviceId && row.active && !row.paused,
  );
  const walkInLines = (view?.services ?? []).filter((row) => row.active && !row.paused);

  async function act(request: () => Promise<QueueReply>): Promise<void> {
    setBusy(true);
    setFailure(null);
    try {
      const result = await request();
      if (result.queue) setView(result.queue);
    } catch (error) {
      setFailure(message(error));
    } finally {
      setBusy(false);
    }
  }

  const callNext = () =>
    act(() =>
      post<QueueReply>(`/api/q/${location?.id}/call-next`, {
        counterId: counter?.id,
        serviceId: service?.id,
      }),
    );

  const send = (body: Record<string, unknown>) =>
    act(() => post<QueueReply>(`/api/q/${location?.id}/command`, body));

  const serve = () => {
    if (!current || !counter) return;
    void send({ type: 'serve', ticketId: current.id, counterId: counter.id });
  };

  const recall = () => {
    if (!current || !counter) return;
    void send({ type: 'recall', ticketId: current.id, counterId: counter.id });
  };

  const noShow = () => {
    if (!current) return;
    void send({ type: 'noShow', ticketId: current.id });
  };

  const finish = () => {
    if (!current) return;
    void send({ type: 'finish', ticketId: current.id });
  };

  const remove = (ticketId: string) => {
    void send({ type: 'remove', ticketId });
  };

  const transfer = (targetServiceId: string) => {
    if (!current || targetServiceId === '') return;
    void send({ type: 'transfer', ticketId: current.id, targetServiceId });
  };

  const setLinePaused = (serviceId: string, next: boolean) => {
    void send({ type: next ? 'pause' : 'resume', serviceId });
  };

  const setOpen = (counterId: string, next: boolean) => {
    void send({ type: next ? 'openCounter' : 'closeCounter', counterId });
  };

  // A walk-in has no phone to join with, so the desk issues the number here.
  const openWalkIn = () => {
    const first = service ?? view?.services.find((row) => row.active && !row.paused) ?? null;
    setWalkInName('');
    setWalkInServiceId(first?.id ?? '');
    setWalkInError(null);
    setAddedNumber(null);
    walkInDialog.current?.showModal();
  };

  const addWalkIn = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const name = walkInName.trim();
    if (!location || name === '' || walkInServiceId === '') return;

    setBusy(true);
    setWalkInError(null);
    try {
      const reply = await post<{ queue?: QueueView; added?: { number: string } | null }>(
        `/api/q/${location.id}/command`,
        { type: 'walkIn', serviceId: walkInServiceId, firstName: name },
      );
      if (reply.queue) setView(reply.queue);
      if (reply.added) setAddedNumber(reply.added.number);
      setWalkInName('');
    } catch (error) {
      setWalkInError(message(error));
    } finally {
      setBusy(false);
    }
  };

  // Pairing lives here until the admin area exists: a manager at the console is
  // standing next to the screen that needs the code.
  const pairDisplay = async (): Promise<void> => {
    if (!location) return;

    setPairing(true);
    setFailure(null);
    try {
      const reply = await post<{ code: string }>('/api/displays', { locationId: location.id });
      setPairCode(reply.code);
    } catch (error) {
      setFailure(message(error));
    } finally {
      setPairing(false);
    }
  };

  // Shortcuts read the latest handlers through a ref, so the listener is bound
  // once and still sees the current ticket.
  const latest = useRef<Record<string, () => void>>({});
  const handlers: Record<string, () => void> = {};
  if (canCall && !current) handlers.c = () => void callNext();
  if (current?.state === 'called') {
    handlers.s = serve;
    handlers.r = recall;
    handlers.n = noShow;
  }
  if (current?.state === 'serving') handlers.s = finish;
  useEffect(() => {
    latest.current = handlers;
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      // A dialog owns the keyboard while it is open, and Escape closes it.
      if (walkInDialog.current?.open) return;

      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const handler = latest.current[event.key.toLowerCase()];
      if (!handler) return;

      event.preventDefault();
      handler();
    };

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (denied) {
    return (
      <div className="shell console">
        <header className="console__head">
          <div>
            <p className="label">Staff</p>
            <h1 className="console__title">Console</h1>
          </div>
        </header>
        <div className="notice notice--stop console__band" role="alert">
          <p>{denied}</p>
        </div>
        <p>
          <a className="link-quiet" href="/sign-in">
            Staff sign-in
          </a>
        </p>
      </div>
    );
  }

  if (!view || !location) {
    return (
      <div className="shell console">
        <header className="console__head">
          <div>
            <p className="label">Staff</p>
            <h1 className="console__title">Console</h1>
          </div>
        </header>
        <p className="console__empty">{failure ?? 'Loading the line.'}</p>
      </div>
    );
  }

  return (
    <div className="shell console">
      <header className="console__head">
        <div>
          <p className="label">{location.name}</p>
          <h1 className="console__title">Console</h1>
        </div>

        {locations.length > 1 ? (
          <div className="field console__picker">
            <label htmlFor="console-location">Location</label>
            <select
              id="console-location"
              value={location.id}
              onChange={(event) => {
                const next = locations.find((row) => row.id === event.target.value);
                if (next) setLocation(next);
              }}
            >
              {locations.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        <fieldset className="console__counters">
          <legend className="visually-hidden">Counter</legend>
          {view.counters.map((row) => (
            <button
              key={row.id}
              type="button"
              className="console__counter"
              aria-pressed={row.id === counter?.id}
              onClick={() => setCounterId(row.id)}
              disabled={!row.open}
            >
              {row.name}
            </button>
          ))}
        </fieldset>

        <div className="console__pair">
          <button
            type="button"
            className="button"
            onClick={() => void pairDisplay()}
            disabled={pairing}
          >
            Pair a display
          </button>
          <a
            className="button"
            href={`/poster/${encodeURIComponent(location.joinCode)}`}
            target="_blank"
            rel="noreferrer"
          >
            Print the poster
          </a>
          {mayPause ? (
            <a className="button button--quiet" href="/admin/locations">
              Admin
            </a>
          ) : null}
          {pairCode ? (
            <p className="console__hint">
              Code <strong>{pairCode}</strong>. Enter it on the display within two minutes.
            </p>
          ) : null}
        </div>
      </header>

      {mayPause || counter || walkInLines.length > 0 ? (
        <div className="console__manage">
          <button
            type="button"
            className="button"
            onClick={openWalkIn}
            disabled={busy || walkInLines.length === 0}
          >
            Add a walk-in
          </button>
          {mayPause && pauseTarget && !pauseTarget.paused ? (
            <button
              type="button"
              className="button button--quiet"
              onClick={() => setLinePaused(pauseTarget.id, true)}
              disabled={busy}
            >
              Pause the line
            </button>
          ) : null}
          {counter ? (
            <button
              type="button"
              className="button button--quiet"
              onClick={() => setOpen(counter.id, !counter.open)}
              disabled={busy}
            >
              {counter.open ? `Close ${counter.name}` : `Open ${counter.name}`}
            </button>
          ) : null}
        </div>
      ) : null}

      <dialog
        ref={walkInDialog}
        className="console__dialog"
        aria-labelledby="walk-in-title"
        onClose={() => {
          setWalkInName('');
          setWalkInError(null);
          setAddedNumber(null);
        }}
      >
        <form className="console__dialog-form" onSubmit={(event) => void addWalkIn(event)}>
          <h2 className="console__dialog-title" id="walk-in-title">
            Add a walk-in
          </h2>

          {addedNumber ? (
            <>
              <p className="console__dialog-number">{addedNumber}</p>
              <p>{`Added as ${addedNumber}. Give them this number.`}</p>
              <div className="console__dialog-actions">
                <button
                  type="button"
                  className="button button--primary"
                  onClick={() => walkInDialog.current?.close()}
                >
                  Close
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="field">
                <label htmlFor="walk-in-name">First name</label>
                <input
                  id="walk-in-name"
                  name="firstName"
                  value={walkInName}
                  maxLength={40}
                  autoComplete="off"
                  required
                  autoFocus
                  onChange={(event) => setWalkInName(event.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="walk-in-service">Line</label>
                <select
                  id="walk-in-service"
                  value={walkInServiceId}
                  onChange={(event) => setWalkInServiceId(event.target.value)}
                >
                  {walkInLines.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.name}
                    </option>
                  ))}
                </select>
              </div>

              {walkInError ? (
                <p className="notice notice--stop" role="alert">
                  {walkInError}
                </p>
              ) : null}

              <div className="console__dialog-actions">
                <button
                  type="submit"
                  className="button button--primary"
                  disabled={busy || walkInName.trim() === '' || walkInServiceId === ''}
                >
                  Add to the line
                </button>
                <button
                  type="button"
                  className="button"
                  onClick={() => walkInDialog.current?.close()}
                >
                  Cancel
                </button>
              </div>
            </>
          )}
        </form>
      </dialog>

      {!connected ? (
        <p className="notice console__band" role="status">
          Reconnecting. Actions are paused.
        </p>
      ) : null}

      {paused.map((row) => (
        <p key={row.id} className="notice console__band">
          {row.name} is paused.{' '}
          {mayPause ? (
            <button
              type="button"
              className="button button--quiet"
              onClick={() => setLinePaused(row.id, false)}
              disabled={busy}
            >
              Resume
            </button>
          ) : null}
        </p>
      ))}

      {view.counters.length === 0 ? (
        <p className="console__empty">No counter is set up for this location.</p>
      ) : (
        <section className="console__grid">
          <div>
            <div className="console__stage" aria-live="polite">
              {current ? (
                <>
                  <p className="label">{current.state === 'serving' ? 'Serving' : 'Called'}</p>
                  <p className="ticket-number">{current.number}</p>
                  {current.firstName ? <p className="console__name">{current.firstName}</p> : null}
                  <p className="console__timing">
                    {current.state === 'called' && current.calledAt !== null
                      ? deadline(current.calledAt, current.noShowSeconds, now)
                      : null}
                    {current.state === 'serving' && current.servedAt !== null
                      ? `Serving for ${since(now - current.servedAt)}`
                      : null}
                  </p>
                  {current.recalls > 0 ? (
                    <p className="console__hint">
                      Recalled {current.recalls} {current.recalls === 1 ? 'time' : 'times'}
                    </p>
                  ) : null}
                </>
              ) : (
                <>
                  <p className="label">Next</p>
                  {nextRow ? (
                    <p className="ticket-number">{nextRow.number}</p>
                  ) : (
                    <p className="console__empty">Nobody is waiting.</p>
                  )}
                  <p className="console__hint">
                    {nextRow
                      ? 'Press C to call the next person.'
                      : 'Numbers appear here as people join.'}
                  </p>
                </>
              )}
            </div>

            <div className="console__actions">
              {current === null ? (
                <button
                  type="button"
                  className="button button--primary"
                  onClick={() => void callNext()}
                  disabled={!canCall}
                >
                  Call next
                </button>
              ) : null}

              {current?.state === 'called' ? (
                <>
                  <button
                    type="button"
                    className="button button--primary"
                    onClick={serve}
                    disabled={busy}
                  >
                    Serve
                  </button>
                  <button type="button" className="button" onClick={recall} disabled={busy}>
                    Recall
                  </button>
                  <button type="button" className="button" onClick={noShow} disabled={busy}>
                    No-show
                  </button>
                </>
              ) : null}

              {current?.state === 'serving' ? (
                <button
                  type="button"
                  className="button button--primary"
                  onClick={finish}
                  disabled={busy}
                >
                  Finish
                </button>
              ) : null}
            </div>

            {current && moves.length > 0 ? (
              <div className="console__transfer">
                <label htmlFor="move-to">Move to</label>
                <select
                  id="move-to"
                  value={moveTo}
                  onChange={(event) => setMoveTo(event.target.value)}
                >
                  <option value="">Choose a line</option>
                  {moves.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="button"
                  onClick={() => transfer(moveTo)}
                  disabled={busy || moveTo === ''}
                >
                  Transfer
                </button>
              </div>
            ) : null}

            {failure ? (
              <p className="notice notice--stop console__band" role="alert">
                {failure}
              </p>
            ) : null}
          </div>

          <aside>
            <div className="console__list-head">
              <p className="label">Waiting</p>
              <p className="console__hint">
                {view.waiting.length} {view.waiting.length === 1 ? 'person' : 'people'}
              </p>
            </div>

            {view.waiting.length === 0 ? (
              <p className="console__empty">Nobody is waiting.</p>
            ) : (
              <ul className="console__list">
                {view.waiting.map((row) => (
                  <li key={row.id} className="console__row">
                    <span className="console__row-number">{row.number}</span>
                    <span className="console__row-name">{row.firstName ?? ''}</span>
                    <span className="console__row-meta">
                      Waited {since(now - row.issuedAt)}
                      {row.late ? <span className="console__late"> Late</span> : null}
                    </span>
                    <button
                      type="button"
                      className="button button--quiet console__remove"
                      onClick={() => remove(row.id)}
                      disabled={busy}
                      aria-label={`Remove ${row.number}`}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </aside>
        </section>
      )}
    </div>
  );
}
