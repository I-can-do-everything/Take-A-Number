import { useParams } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { getJson } from '../api';

interface PosterInfo {
  location: { name: string; joinCode: string };
  services: { id: string; name: string }[];
}

/**
 * The sheet on the door. It is built here rather than shipped as a file so the
 * code on it is always the location's current one: a regenerated join code
 * makes the old print wrong, and this page cannot disagree with the database.
 */
export function Poster() {
  const { joinCode } = useParams({ from: '/poster/$joinCode' });
  const [place, setPlace] = useState<PosterInfo | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;

    getJson<PosterInfo>(`/api/join/${encodeURIComponent(joinCode)}`)
      .then((body) => {
        if (live) setPlace(body);
      })
      .catch(() => {
        if (live) setFailed(true);
      });

    return () => {
      live = false;
    };
  }, [joinCode]);

  if (failed) {
    return (
      <div className="shell poster">
        <p className="poster__missing">That line could not be found.</p>
      </div>
    );
  }

  if (!place) {
    return (
      <div className="shell poster">
        <p className="poster__missing">Loading the poster.</p>
      </div>
    );
  }

  const address = `${window.location.host}/${place.location.joinCode}`;

  return (
    <div className="shell poster">
      <article className="poster__sheet">
        <p className="poster__brand">Take a number</p>
        <h1 className="poster__place">{place.location.name}</h1>
        <p className="poster__lede">
          Open <strong>{address}</strong> on your phone, or type the code below. Your number tells
          you when it is your turn.
        </p>
        <p className="poster__code">{place.location.joinCode}</p>
        {place.services.length > 1 ? (
          <p className="poster__hint">Lines: {place.services.map((row) => row.name).join(', ')}.</p>
        ) : null}
      </article>

      <div className="poster__actions">
        <button type="button" className="button button--primary" onClick={() => window.print()}>
          Print
        </button>
        <a className="link-quiet" href="/console">
          Back to the console
        </a>
      </div>
    </div>
  );
}
