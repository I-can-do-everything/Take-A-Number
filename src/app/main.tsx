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
import { readTheme, router } from './router';

// Applied before React renders so a stored choice never flashes the other theme.
document.documentElement.dataset.theme = readTheme();

const container = document.getElementById('root');
if (!container) throw new Error('Missing #root');

createRoot(container).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
