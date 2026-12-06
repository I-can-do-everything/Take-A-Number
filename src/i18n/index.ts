import { en, type MessageKey } from './en';

/**
 * One real locale ships. The pseudo locale is a test aid: it lengthens every
 * string and turns the page around, which is how the right-to-left layout is
 * proved without a translation nobody on this project can check.
 */
export type Locale = 'en' | 'x-pseudo';

export type Messages = Record<MessageKey, string>;

const ACCENTS: Record<string, string> = {
  a: 'á',
  b: 'ƀ',
  c: 'ç',
  d: 'ð',
  e: 'é',
  f: 'ƒ',
  g: 'ĝ',
  h: 'ĥ',
  i: 'í',
  j: 'ĵ',
  k: 'ķ',
  l: 'ĺ',
  m: 'ɱ',
  n: 'ñ',
  o: 'ó',
  p: 'þ',
  q: 'ǫ',
  r: 'ŕ',
  s: 'š',
  t: 'ţ',
  u: 'ú',
  v: 'ṽ',
  w: 'ŵ',
  x: 'ẋ',
  y: 'ý',
  z: 'ž',
};

/** Accented and about a fifth longer, the usual shape of a pseudo locale. */
function pseudoText(text: string): string {
  const accented = text.replace(/[a-z]/gi, (letter) => ACCENTS[letter.toLowerCase()] ?? letter);
  const padding = '·'.repeat(Math.ceil(text.length / 5));
  return `[${accented}${padding}]`;
}

export const messages: Record<Locale, Messages> = {
  en,
  'x-pseudo': Object.fromEntries(
    Object.entries(en).map(([key, value]) => [key, pseudoText(value)]),
  ) as Messages,
};

const LOCALES: Locale[] = ['en', 'x-pseudo'];

export function isLocale(value: string | null | undefined): value is Locale {
  return value !== null && value !== undefined && (LOCALES as string[]).includes(value);
}

/** `?lang=` wins over a remembered choice, which wins over English. */
export function localeFrom(search: string, stored: string | null): Locale {
  const asked = new URLSearchParams(search).get('lang');
  if (isLocale(asked)) return asked;
  if (isLocale(stored)) return stored;
  return 'en';
}

export function direction(locale: Locale): 'ltr' | 'rtl' {
  return locale === 'x-pseudo' ? 'rtl' : 'ltr';
}

let active: Locale = 'en';

export function setLocale(locale: Locale): void {
  active = locale;
}

export function getLocale(): Locale {
  return active;
}

export function t(key: MessageKey, values?: Record<string, string | number>): string {
  const template = messages[active][key];
  if (values === undefined) return template;

  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = values[name];
    return value === undefined ? whole : String(value);
  });
}
