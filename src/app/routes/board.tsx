import { useParams } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { t } from '../../i18n';
import { ApiError, getJson } from '../api';
import { type BoardBody, BoardScreen } from './display';

/** A board is read at a glance, so a number that is a few seconds old is fine. */
const POLL_MS = 10_000;
const RETRY_MS = 5_000;

/**
 * The public board is the wall display without a token: the same two regions,
 * the same view, and nothing about the people behind the numbers. It is off
 * unless a manager turns it on, and a 404 is how "off" reads on this page.
 */
export function PublicBoard() {
  const { joinCode } = useParams({ from: '/$joinCode/board' });
  const [body, setBody] = useState<BoardBody | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;

    const read = async (): Promise<void> => {
      try {
        const next = await getJson<BoardBody>(`/api/board/${encodeURIComponent(joinCode)}`);
        if (stopped) return;
        setBody(next);
        setFailure(null);
        setOffline(false);
        timer = window.setTimeout(() => void read(), POLL_MS);
      } catch (error) {
        if (stopped) return;

        // A board that is off stays off: there is nothing to retry into.
        if (error instanceof ApiError && error.status === 404) {
          setBody(null);
          setFailure(error.message);
          return;
        }

        setOffline(true);
        timer = window.setTimeout(() => void read(), RETRY_MS);
      }
    };

    void read();

    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [joinCode]);

  if (body === null) {
    return (
      <div className="display display--pair">
        <h1 className="display-pair__title">
          {failure === null ? t('board.loading') : t('board.offTitle')}
        </h1>
        <p className="display-pair__lede">{failure ?? t('display.connecting')}</p>
      </div>
    );
  }

  return <BoardScreen body={body} now={now} connected={!offline} />;
}
