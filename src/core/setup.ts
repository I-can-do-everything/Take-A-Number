/**
 * The join code is what a customer types, so it has to be short, lowercase and
 * readable across a counter: "barrow-street", never "Barrow%20Street".
 */
export function slugify(value: string, maxLength = 40): string {
  const slug = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/g, '');

  return slug.length > 0 ? slug : 'line';
}

/**
 * Two locations cannot share a code, and neither can two businesses share a
 * slug, so a taken candidate gets a number rather than an error.
 */
export function uniqueSlug(base: string, taken: readonly string[]): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;

  for (let suffix = 2; suffix < 100; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!used.has(candidate)) return candidate;
  }

  return `${base}-${crypto.randomUUID().slice(0, 6)}`;
}

/**
 * A prefix is one letter, because "B-014" is read from across a room. Anything
 * that is not a letter falls back to the first letter of the service name.
 */
export function servicePrefix(input: string, serviceName: string): string {
  const letters = input
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .slice(0, 1);

  if (letters.length === 1) return letters;

  const fallback = serviceName
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .slice(0, 1);

  return fallback.length === 1 ? fallback : 'A';
}

/** The time zone is validated by the runtime's own database of them. */
export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
