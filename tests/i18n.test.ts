import { describe, expect, it } from 'vitest';
import { direction, isLocale, localeFrom, messages, setLocale, t } from '../src/i18n';
import { en } from '../src/i18n/en';

const styles = import.meta.glob('../src/ui/*.css', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

describe('the message catalogs', () => {
  it('gives the pseudo locale every key the English one has', () => {
    expect(Object.keys(messages['x-pseudo']).sort()).toEqual(Object.keys(en).sort());
    expect(Object.keys(messages.en).sort()).toEqual(Object.keys(en).sort());
  });

  it('makes the pseudo text longer, so a layout that cannot grow fails here', () => {
    for (const [key, value] of Object.entries(en)) {
      const pseudo = messages['x-pseudo'][key as keyof typeof en];
      expect(pseudo.length).toBeGreaterThan(value.length);
      expect(pseudo.startsWith('[')).toBe(true);
    }
  });

  it('turns the page around only for the pseudo locale', () => {
    expect(direction('en')).toBe('ltr');
    expect(direction('x-pseudo')).toBe('rtl');
  });

  it('fills placeholders and leaves unknown ones alone', () => {
    setLocale('en');
    expect(t('ticket.goTo', { counter: 'Chair 2' })).toBe('Go to Chair 2.');
    expect(t('ticket.offline', { ago: '2 minutes' })).toBe(
      'Last updated 2 minutes ago. Reconnecting.',
    );
    expect(t('ticket.goTo')).toBe('Go to {counter}.');
  });

  it('reads the locale from the query first and the stored choice second', () => {
    expect(localeFrom('?lang=x-pseudo', 'en')).toBe('x-pseudo');
    expect(localeFrom('', 'x-pseudo')).toBe('x-pseudo');
    expect(localeFrom('?lang=fr', 'en')).toBe('en');
    expect(localeFrom('', null)).toBe('en');
    expect(isLocale('x-pseudo')).toBe(true);
    expect(isLocale('english')).toBe(false);
  });
});

describe('the layout', () => {
  const PHYSICAL: [string, RegExp][] = [
    ['a margin or padding on one side', /(?:margin|padding)-(?:left|right)\b/],
    ['a border on one side', /border-(?:left|right)\b/],
    ['a left or right offset', /(?:^|[;{\s])(?:left|right)\s*:/m],
    ['text pinned to one side', /text-align\s*:\s*(?:left|right)\b/],
  ];

  it('has no physical direction in any stylesheet', () => {
    expect(Object.keys(styles).length).toBeGreaterThan(0);

    for (const [path, css] of Object.entries(styles)) {
      for (const [what, pattern] of PHYSICAL) {
        expect({ path, what, found: pattern.test(css) }).toEqual({ path, what, found: false });
      }
    }
  });
});
