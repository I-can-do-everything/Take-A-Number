import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { t } from '../../i18n';
import type { BoardView } from '../../worker/queue/view';
import { ApiError, post } from '../api';
import { chime, speak, spokenNumber } from '../sound';

/** The shape the display poll and the public board both read. */
export interface BoardBody {
  business: { name: string };
  location: { name: string; joinCode: string };
  board: BoardView;
}

const TAP_COUNT = 5;
const TAP_WINDOW = 2_000;

function clock(at: number): string {
  return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(at);
}

/**
 * Two regions and nothing else: who is being served, and who is next. Every
 * number is set left to right even in a right-to-left layout, because a ticket
 * number is a sign, not a sentence.
 */
export function BoardScreen({
  body,
  now,
  connected,
}: {
  body: BoardBody;
  now: number;
  connected: boolean;
}) {
  const { board } = body;

  return (
    <div className="display">
      <header className="display__head">
        <div>
          <p className="display__brand">{body.business.name}</p>
          <p className="display__place">{body.location.name}</p>
        </div>
        <p className="display__clock">{clock(now)}</p>
      </header>

      {board.paused ? <p className="display__note">{t('display.paused')}</p> : null}
      {board.locationOpen ? null : <p className="display__note">{t('display.closed')}</p>}

      <div className="display__grid">
        <section>
          <h1 className="display__title">{t('display.nowServing')}</h1>
          {board.counters.length === 0 ? (
            <p className="display__note">{t('display.noCounters')}</p>
          ) : (
            <ul className="display__counters">
              {board.counters.map((counter) => (
                <li key={counter.name} className="display__counter">
                  <span
                    className={
                      counter.number === null
                        ? 'display__number display__number--empty'
                        : 'display__number'
                    }
                    dir="ltr"
                  >
                    {counter.number ?? '---'}
                  </span>
                  <span className="display__counter-name">{counter.name}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section>
          <h2 className="display__title">{t('display.next')}</h2>
          {board.next.length === 0 ? (
            <p className="display__note">{t('display.waiting')}</p>
          ) : (
            <ol className="display__next">
              {board.next.map((number) => (
                <li key={number} dir="ltr">
                  {number}
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>

      {connected ? null : <p className="display__status">{t('display.reconnecting')}</p>}
    </div>
  );
}

/**
 * The wall display is read from across a room and runs for days without anyone
 * touching it. It is server-authoritative like the other two screens, keeps the
 * last board when the socket drops, and never shows an error page.
 */
export function Display() {
  const [body, setBody] = useState<BoardBody | null>(null);
  const [connected, setConnected] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [code, setCode] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const version = useRef<string | null>(null);
  const heard = useRef<Map<string, string | null>>(new Map());
  const firstBoard = useRef(true);
  const taps = useRef<number[]>([]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(timer);
  }, []);

  // The board poll does two jobs: it keeps the screen right when a socket is
  // blocked, and it compares the deployment version so a new build reloads the
  // display once by itself.
  const pollBoard = useCallback(async (): Promise<void> => {
    try {
      const response = await fetch('/api/display', { credentials: 'same-origin' });

      const header = response.headers.get('x-board-version');
      if (header !== null) {
        if (version.current !== null && header !== version.current) {
          window.location.reload();
          return;
        }
        version.current = header;
      }

      if (response.status === 401) {
        setPairing(true);
        return;
      }
      if (!response.ok) return;

      setBody((await response.json()) as BoardBody);
      setPairing(false);
    } catch {
      // The last board stays up: a wall in a waiting room never shows an error.
    }
  }, []);

  useEffect(() => {
    void pollBoard();
    const timer = window.setInterval(() => void pollBoard(), 60_000);
    return () => window.clearInterval(timer);
  }, [pollBoard]);

  const live = body !== null;

  useEffect(() => {
    if (!live) return;

    let closed = false;
    let socket: WebSocket | null = null;
    let retry: number | undefined;
    let attempt = 0;

    const connect = () => {
      const url = new URL('/api/display/socket', window.location.href);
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
          if ((parsed as { type?: unknown }).type !== 'state') return;

          const board = parsed as BoardView;
          setBody((held) => (held === null ? held : { ...held, board }));
        } catch {
          // A message that is not ours is ignored rather than shown.
        }
      };

      socket.onclose = () => {
        if (closed) return;
        setConnected(false);
        attempt += 1;
        retry = window.setTimeout(connect, Math.min(15_000, 500 * 2 ** attempt));
      };

      socket.onerror = () => socket?.close();
    };

    connect();

    return () => {
      closed = true;
      window.clearTimeout(retry);
      socket?.close();
    };
  }, [live]);

  // A number that has just been called is announced, never the whole board on
  // first paint: the room has already been told about the people being served.
  useEffect(() => {
    if (body === null) return;

    const numbers = new Map(body.board.counters.map((row) => [row.name, row.number]));
    if (firstBoard.current) {
      firstBoard.current = false;
      heard.current = numbers;
      return;
    }

    for (const [counter, number] of numbers) {
      if (number === null || heard.current.get(counter) === number) continue;
      chime();
      speak(t('display.spoken', { number: spokenNumber(number), counter }));
    }

    heard.current = numbers;
  }, [body]);

  function tap(): void {
    const at = Date.now();
    taps.current = [...taps.current.filter((time) => at - time < TAP_WINDOW), at];
    if (taps.current.length < TAP_COUNT) return;

    taps.current = [];
    setPairing(true);
  }

  async function pair(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setFailure(null);

    try {
      await post('/api/display/pair', { code });
      setCode('');
      setPairing(false);
      firstBoard.current = true;
      await pollBoard();
    } catch (error) {
      setFailure(error instanceof ApiError ? error.message : t('display.pairFailed'));
    } finally {
      setBusy(false);
    }
  }

  if (pairing) {
    return (
      <div className="display display--pair">
        <form className="display-pair" onSubmit={(event) => void pair(event)}>
          <h1 className="display-pair__title">{t('display.pairTitle')}</h1>
          <p className="display-pair__lede">{t('display.pairLede')}</p>

          <div className="field">
            <label htmlFor="pair-code">{t('display.pairCode')}</label>
            <input
              id="pair-code"
              name="code"
              className="display-pair__code"
              value={code}
              maxLength={6}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
            />
          </div>

          {failure ? (
            <p className="notice notice--stop" role="alert">
              {failure}
            </p>
          ) : null}

          <div className="actions">
            <button
              type="submit"
              className="button button--primary"
              disabled={busy || code.length < 6}
            >
              {t('display.pairSubmit')}
            </button>
            {body === null ? null : (
              <button
                type="button"
                className="button button--quiet"
                onClick={() => setPairing(false)}
              >
                {t('display.pairCancel')}
              </button>
            )}
          </div>
        </form>
      </div>
    );
  }

  if (body === null) {
    return (
      <div className="display display--pair">
        <p className="display__note">{t('display.connecting')}</p>
      </div>
    );
  }

  return (
    <>
      <BoardScreen body={body} now={now} connected={connected} />
      <button
        type="button"
        className="display__pair-tap"
        aria-label={t('display.pairTitle')}
        onClick={tap}
      />
    </>
  );
}
