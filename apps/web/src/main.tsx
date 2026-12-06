import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider, createBrowserRouter } from 'react-router';
import { RELEASE_SCOPE } from './app/release.js';
import { buildRoutes } from './app/router.js';
import { ReauthProvider } from './app/reauth.js';
import { SessionProvider } from './app/session.js';
import { applyTheme, watchSystemTheme } from './app/theme.js';
import './styles.css';

applyTheme();
watchSystemTheme();

const queryClient = new QueryClient({
  defaultOptions: {
    // Financial data must never be silently retried into a duplicate action; mutations
    // never retry. Reads retry once.
    queries: { retry: 1, refetchOnWindowFocus: false },
    mutations: { retry: false },
  },
});

// Development-only routes. The dynamic import sits behind a compile-time constant, so
// production builds contain neither the route nor the catalogue code.
const devRoutes = import.meta.env.DEV
  ? [
      {
        path: '/dev/components',
        lazy: async () => ({
          Component: (await import('./pages/component-catalog.js')).ComponentCatalog,
        }),
      },
    ]
  : [];

const router = createBrowserRouter(buildRoutes(RELEASE_SCOPE, { devRoutes }));

const root = document.getElementById('root');
if (root === null) throw new Error('missing #root element');

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <ReauthProvider>
          <RouterProvider router={router} />
        </ReauthProvider>
      </SessionProvider>
    </QueryClientProvider>
  </StrictMode>,
);
