const COLOURS = [
  { name: 'Board', token: '--color-board' },
  { name: 'Panel', token: '--color-panel' },
  { name: 'Ink', token: '--color-ink' },
  { name: 'Ink soft', token: '--color-ink-soft' },
  { name: 'Rule', token: '--color-rule' },
  { name: 'Your turn', token: '--color-signal' },
  { name: 'Attention', token: '--color-attention' },
  { name: 'Closed', token: '--color-stop' },
  { name: 'Band', token: '--color-band' },
];

const SIZES = [
  { name: 'Ticket number', token: '--text-ticket', sample: 'B-006' },
  { name: 'Display', token: '--text-display', sample: 'A waiting line' },
  { name: 'Title', token: '--text-title', sample: 'One number, three screens' },
  { name: 'Lede', token: '--text-lede', sample: 'Two ahead of you' },
  { name: 'Body', token: '--text-body', sample: 'About 10 to 15 minutes' },
  { name: 'Label', token: '--text-sm', sample: 'Now serving' },
];

export function Tokens() {
  return (
    <div className="shell tokens">
      <section className="hero" style={{ paddingBottom: 'var(--space-4)' }}>
        <div className="rail" aria-hidden="true" />
        <div>
          <p className="label">Design tokens</p>
          <h1 className="section__title" style={{ fontSize: 'var(--text-title)' }}>
            Wayfinding
          </h1>
          <p>
            Colour carries meaning and nothing else: green is your turn, amber is attention, red is
            closed. Both themes are designed rather than inverted. Switch the theme in the band to
            see the night board.
          </p>
        </div>
      </section>

      <section className="section">
        <div className="rail" aria-hidden="true" />
        <div>
          <h2 className="section__title">Colour</h2>
          <div className="swatches">
            {COLOURS.map((colour) => (
              <div
                key={colour.token}
                className="swatch"
                style={{ background: `var(${colour.token})`, color: 'var(--color-board)' }}
              >
                <span className="label" style={{ color: 'inherit', opacity: 0.8 }}>
                  {colour.name}
                </span>
                <code>{colour.token}</code>
              </div>
            ))}
          </div>
          <p style={{ marginTop: 'var(--space-4)' }}>
            The ink swatch uses board-coloured text so it stays readable in both themes. In the
            product, ink on board is the default and the three signal colours are the exception.
          </p>
        </div>
      </section>

      <section className="section">
        <div className="rail" aria-hidden="true" />
        <div>
          <h2 className="section__title">Type</h2>
          <p>Overpass for reading, Overpass Mono for every number and label.</p>
          <dl className="type-scale">
            {SIZES.map((size) => (
              <div key={size.token}>
                <dt>
                  <span className="label">{size.name}</span>
                  <code>{size.token}</code>
                </dt>
                <dd style={{ fontSize: `var(${size.token})` }}>{size.sample}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>
    </div>
  );
}
