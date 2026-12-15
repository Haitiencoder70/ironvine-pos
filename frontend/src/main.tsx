import * as Sentry from '@sentry/react';

Sentry.init({
  dsn: import.meta.env['VITE_SENTRY_DSN'] as string | undefined,
  environment: import.meta.env.MODE,
  tracesSampleRate: import.meta.env.PROD ? 0.2 : 1.0,
  enabled: !!import.meta.env['VITE_SENTRY_DSN'],
  integrations: [
    Sentry.browserTracingIntegration(),
  ],
});

import React from 'react';
import ReactDOM from 'react-dom/client';
import { ClerkProvider } from '@clerk/clerk-react';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { ReactQueryDevtools } from '@tanstack/react-query-devtools';
import { Toaster } from 'react-hot-toast';
import { App } from './App';
import { queryClient } from './lib/queryClient';
import { AuthSync } from './components/auth/AuthSync';
import { OidcAuthSync } from './components/auth/OidcAuthSync';
import { isOidc } from './config/deploymentProfile';
import { IntercomWidget } from './components/support/IntercomWidget';
import { OrderTrackingPage } from './pages/public/OrderTrackingPage';
import { StatusPage } from './pages/public/StatusPage';
import './index.css';

const PUBLISHABLE_KEY = import.meta.env['VITE_CLERK_PUBLISHABLE_KEY'] as string | undefined;

function ApplicationShell(): React.JSX.Element {
  return (
    <QueryClientProvider client={queryClient}>
      {isOidc ? <OidcAuthSync /> : <AuthSync />}
      {!isOidc && <IntercomWidget />}
      <App />
      <Toaster position="top-right" toastOptions={{ duration: 4000, style: { borderRadius: '12px', minHeight: '44px' } }} />
      {import.meta.env.DEV && <ReactQueryDevtools initialIsOpen={false} />}
    </QueryClientProvider>
  );
}

// Remove legacy shared API caches before authenticated requests can run.
if ('caches' in window) {
  void Promise.all(['api-cache', 'products-cache', 'customers-cache'].map(name => caches.delete(name)));
}

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Root element not found');

const root = ReactDOM.createRoot(rootElement);
const publicUtilityRoute = /^\/track\/[^/]+\/?$/.test(window.location.pathname) || /^\/status\/?$/.test(window.location.pathname);
if (publicUtilityRoute) {
  const utilityRouter = createBrowserRouter([
    { path: '/track/:token', element: <OrderTrackingPage /> },
    { path: '/status', element: <StatusPage /> },
  ]);
  root.render(<RouterProvider router={utilityRouter} />);
} else {
  if (!isOidc && !PUBLISHABLE_KEY) throw new Error('Missing VITE_CLERK_PUBLISHABLE_KEY environment variable');
  root.render(
  <React.StrictMode>
    {isOidc ? <ApplicationShell /> : <ClerkProvider
      publishableKey={PUBLISHABLE_KEY!}
      signInFallbackRedirectUrl="/dashboard"
      appearance={{
        layout: {
          logoImageUrl: '/printflow-logo-horizontal.svg',
          logoLinkUrl: '/',
        },
      }}
      localization={{
        signIn: {
          start: {
            title: 'Sign in to PrintFlow POS',
            subtitle: 'Welcome back. Sign in to continue.',
          },
        },
        signUp: {
          start: {
            title: 'Create your PrintFlow POS account',
            subtitle: 'Create your account to continue.',
          },
        },
      }}
    >
      <ApplicationShell />
    </ClerkProvider>}
  </React.StrictMode>,
);
}
