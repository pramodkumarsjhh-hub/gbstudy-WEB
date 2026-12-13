import { Component, type ErrorInfo, type ReactNode, useEffect, useState } from 'react';
import { Link, RouterProvider, useLocation } from './lib/router';
import {
  api,
  getCachedBootstrapSync,
  isAdminRouteUnlocked,
  isCatalogDirty,
  type PublicBootstrapResponse,
} from './lib/api';
import { getOrCreateVisitorId } from './lib/storage';
import { HomePage } from './pages/HomePage';
import { OwnerPage } from './pages/OwnerPage';
import { SoonPage } from './pages/SoonPage';
import { AppEmbedPage } from './pages/AppEmbedPage';
import { AdminPage } from './pages/AdminPage';
import { GbStreamPage } from './pages/GbStreamPage';
import { SocialJoinGateModal } from './components/SocialJoinGateModal';

import type { AppItem } from './lib/types';

class AppErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || 'Unexpected error' };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('App error boundary caught:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-black px-4 text-white">
          <div className="max-w-md rounded-2xl border border-rose-500/30 bg-zinc-950 p-6 text-center">
            <h2 className="text-lg font-bold">Kuch problem aa gayi</h2>
            <p className="mt-2 text-xs text-zinc-400">
              Page reload karke dobara try karein.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 cursor-pointer rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-black"
            >
              Reload Page
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export const GB_STREAM_APP: AppItem = {
  id: 'gb-stream',
  name: 'GB STREAM',
  label: 'LIVE',
  description: '',
  logo_url: '/gb-study-icon.png',
  app_url: 'https://gbstream.pages.dev/',
  app_url_2: null,
  app_url_3: null,
  app_url_4: null,
  tone: 'app-card-amber',
  ring_color: 'emerald',
  sort_order: -1,
  vip_text: 'LIVE',
  open_text: 'OPEN STREAM',
  is_active: true,
  created_at: '2026-01-01T00:00:00.000Z',
};

function NotFoundPage() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you&apos;re looking for doesn&apos;t exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

function AppRoutes() {
  const { pathname } = useLocation();
  const [bootstrapData, setBootstrapData] = useState<PublicBootstrapResponse | null>(() =>
    getCachedBootstrapSync(),
  );

  useEffect(() => {
    const visitorId = getOrCreateVisitorId();
    void api.recordVisit(visitorId);
    const heartbeat = window.setInterval(() => {
      if (!document.hidden) {
        void api.recordVisit(visitorId);
      }
    }, 240_000);
    return () => window.clearInterval(heartbeat);
  }, []);

  useEffect(() => {
    const shouldForce =
      (pathname === '/' || pathname === '' || pathname === '/soon') && isCatalogDirty();
    api
      .getBootstrap(shouldForce)
      .then((res) => setBootstrapData(res))
      .catch(() => undefined);
  }, [pathname]);

  const showPublicGate = pathname !== '/admin';

  let pageNode: ReactNode;
  if (pathname === '/' || pathname === '') {
    pageNode = <HomePage initialData={bootstrapData} />;
  } else if (pathname === '/gb-stream') {
    pageNode = <GbStreamPage initialData={bootstrapData} />;
  } else if (pathname === '/owner') {
    pageNode = <OwnerPage initialData={bootstrapData} />;
  } else if (pathname === '/soon') {
    pageNode = <SoonPage initialData={bootstrapData} />;
  } else if (pathname === '/admin') {
    pageNode = isAdminRouteUnlocked() ? <AdminPage /> : <NotFoundPage />;
  } else if (pathname.startsWith('/app/')) {
    const appId = decodeURIComponent(pathname.slice('/app/'.length).split('/')[0] || '');
    if (appId === 'gb-stream') {
      pageNode = <GbStreamPage initialData={bootstrapData} />;
    } else {
      const initialApp = bootstrapData?.apps.find((a) => a.id === appId) ?? null;
      pageNode = appId ? <AppEmbedPage appId={appId} initialApp={initialApp} /> : <NotFoundPage />;
    }
  } else {
    pageNode = <NotFoundPage />;
  }

  return (
    <>
      {pageNode}
      {showPublicGate && (
        <SocialJoinGateModal
          socialLinks={bootstrapData?.socialLinks ?? {}}
          ready={Boolean(bootstrapData)}
        />
      )}
    </>
  );
}

export default function App() {
  return (
    <AppErrorBoundary>
      <RouterProvider>
        <AppRoutes />
      </RouterProvider>
    </AppErrorBoundary>
  );
}
