// Latin subsets only: the product ships no copy outside them, so the other
// subsets would be bytes nobody downloads.
import '@fontsource/overpass/latin-400.css';
import '@fontsource/overpass/latin-600.css';
import '@fontsource/overpass/latin-800.css';
import '@fontsource/overpass-mono/latin-400.css';
import '@fontsource/overpass-mono/latin-600.css';
import '../ui/tokens.css';
import '../ui/base.css';
import '../ui/components.css';

import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { direction, isLocale, localeFrom, setLocale } from '../i18n';
import { readTheme, router } from './router';

// Both are settled before the first paint: a stored theme never flashes, and
// the page is laid out in the right direction from its first frame.
const locale = localeFrom(
  window.location.search,
  localStorage.getItem('tan-locale') ?? (isLocale(navigator.language) ? navigator.language : null),
);
setLocale(locale);
document.documentElement.lang = locale === 'x-pseudo' ? 'en-x-pseudo' : locale;
document.documentElement.dir = direction(locale);
document.documentElement.dataset.theme = readTheme();

// The service worker serves the installable app and receives push messages.
// It is registered after load so it never competes with the first screen.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });
}

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root');

createRoot(container).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
