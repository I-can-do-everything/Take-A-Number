import { Link } from '@tanstack/react-router';

export function Home() {
  return (
    <div className="shell">
      <section className="hero">
        <div className="rail" aria-hidden="true" />
        <div>
          <p className="label">Barber shop · Clinic · Repair desk</p>
          <h1 className="hero__title">A waiting line that does not need a room</h1>
          <p className="hero__lede">
            Customers take a number on their phone and wait somewhere comfortable. Staff call the
            next person from one screen. A display on the wall shows who is up.
          </p>
          <div className="actions">
            <Link to="/sign-in" className="button button--primary">
              Staff sign-in
            </Link>
            <a className="link-quiet" href="#how">
              How it works
            </a>
          </div>
        </div>
        <aside className="hero__aside">
          <p className="label">Now serving</p>
          <p className="value">B-004</p>
          <p className="sub">chair 1</p>
          <p className="label">Waiting</p>
          <p className="value">4</p>
          <p className="sub">chair 2 · B-005</p>
        </aside>
      </section>

      <section className="section" id="how">
        <div className="rail" aria-hidden="true" />
        <div>
          <h2 className="section__title">One number, three screens, one line of people</h2>
          <p>
            A customer scans the code by the door. The phone shows the number, how many people are
            ahead and an honest range for the wait. Staff work one list. The display shows the room
            what the room needs to know.
          </p>
          <div className="columns">
            <div>
              <h3>The number is the interface</h3>
              <p>
                Nothing to install to join, nothing to remember. The ticket sits on the phone and
                says the one thing that matters: how many people are ahead of you.
              </p>
            </div>
            <div>
              <h3>Staff keep their hands on the line</h3>
              <p>
                Call, serve, recall, mark a no-show, move someone to another service. One primary
                button, a keyboard shortcut for each action.
              </p>
            </div>
            <div>
              <h3>The display never sleeps</h3>
              <p>
                A screen on the wall shows the number at each counter and the next six. It
                reconnects by itself and never shows an error.
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="rail" aria-hidden="true" />
        <div>
          <h2 className="section__title">What it cannot do</h2>
          <ul className="limits">
            <li>
              <strong>No text messages</strong>
              <span>
                Notifications arrive through the browser. A phone that has been asleep for hours may
                not wake for one.
              </span>
            </li>
            <li>
              <strong>No appointments</strong>
              <span>
                A number is a place in a line today, not a time tomorrow. Booking a time is a
                different product.
              </span>
            </li>
            <li>
              <strong>No guarantee on the wait</strong>
              <span>
                The range comes from recent service times. With fewer than ten recent customers it
                says so instead of guessing.
              </span>
            </li>
          </ul>
        </div>
      </section>
    </div>
  );
}
