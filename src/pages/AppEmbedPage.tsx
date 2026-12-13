import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, LoaderCircle } from 'lucide-react';
import { Link, useNavigate } from '../lib/router';
import { api, getCachedAppSync, getCachedEmbedAllowedSync } from '../lib/api';
import { LINK_SLOT_PREFIX, normalizeExternalUrl, safeStorage } from '../lib/storage';
import type { AppItem } from '../lib/types';
import { PlatformMaintenanceModal } from '../components/PlatformMaintenanceModal';

function getAppCandidateUrls(found: AppItem): string[] {
  return [found.app_url, found.app_url_2, found.app_url_3, found.app_url_4]
    .map((u) => normalizeExternalUrl(u))
    .filter((u): u is string => Boolean(u));
}

function getUniqueUrls(urls: string[]): string[] {
  return Array.from(new Set(urls));
}

export function AppEmbedPage({
  appId,
  initialApp = null,
}: {
  appId: string;
  initialApp?: AppItem | null;
}) {
  const navigate = useNavigate();
  const preloadedApp = useMemo(
    () => initialApp ?? getCachedAppSync(appId),
    [initialApp, appId],
  );

  const [app, setApp] = useState<AppItem | null>(preloadedApp);
  const [slot, setSlot] = useState<number | null>(() => {
    const saved = Number(safeStorage.getItem(`${LINK_SLOT_PREFIX}${appId}`));
    if (Number.isInteger(saved) && saved >= 1 && saved <= 4) return saved;
    if (preloadedApp) {
      const unique = getUniqueUrls(getAppCandidateUrls(preloadedApp));
      if (unique.length <= 1) return 1;
    }
    return null;
  });

  const initialResolvedState = useMemo(() => {
    if (!preloadedApp) return { ready: false, allowed: true };
    const candidates = getAppCandidateUrls(preloadedApp);
    if (!candidates.length) return { ready: true, allowed: true };
    const unique = getUniqueUrls(candidates);
    const savedSlot = Number(safeStorage.getItem(`${LINK_SLOT_PREFIX}${appId}`));
    const hasSlot = (Number.isInteger(savedSlot) && savedSlot >= 1 && savedSlot <= 4) || unique.length <= 1;
    if (!hasSlot) return { ready: false, allowed: true };
    const chosenSlot = Number.isInteger(savedSlot) && savedSlot >= 1 && savedSlot <= 4 ? savedSlot : 1;
    const resolvedUrl = candidates[Math.min(Math.max(chosenSlot - 1, 0), candidates.length - 1)];
    const cachedAllowed = getCachedEmbedAllowedSync(resolvedUrl);
    if (cachedAllowed === null) return { ready: false, allowed: true };
    return { ready: true, allowed: cachedAllowed };
  }, [preloadedApp, appId]);

  const [embedAllowed, setEmbedAllowed] = useState<boolean>(initialResolvedState.allowed);
  const [loading, setLoading] = useState<boolean>(!initialResolvedState.ready);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const found = preloadedApp ?? (await api.getApp(appId)).app;
        if (!active) return;
        setApp(found);

        const candidateUrls = getAppCandidateUrls(found);
        const uniqueUrls = getUniqueUrls(candidateUrls);
        const storageKey = `${LINK_SLOT_PREFIX}${appId}`;
        let chosen = Number(safeStorage.getItem(storageKey));

        if (!Number.isInteger(chosen) || chosen < 1 || chosen > 4) {
          if (uniqueUrls.length <= 1) {
            chosen = 1;
            safeStorage.setItem(storageKey, '1');
            void api.assignAppLink(appId).catch(() => undefined);
          } else {
            const assigned = await Promise.race([
              api.assignAppLink(appId),
              new Promise<{ slot: number }>((resolve) =>
                window.setTimeout(() => resolve({ slot: 1 }), 1000),
              ),
            ]);
            if (!active) return;
            chosen = Number.isInteger(assigned.slot) ? assigned.slot : 1;
            safeStorage.setItem(storageKey, String(chosen));
          }
        }
        setSlot(chosen);

        const resolvedUrl = candidateUrls.length
          ? candidateUrls[Math.min(Math.max(chosen - 1, 0), candidateUrls.length - 1)]
          : null;

        if (resolvedUrl) {
          const cached = getCachedEmbedAllowedSync(resolvedUrl);
          if (cached !== null) {
            setEmbedAllowed(cached);
          } else {
            const allowed = await Promise.race([
              api.checkEmbedAllowed(resolvedUrl),
              new Promise<boolean>((resolve) => window.setTimeout(() => resolve(true), 4000)),
            ]);
            if (!active) return;
            setEmbedAllowed(allowed);
          }
        }

        setLoading(false);
      } catch {
        if (active) {
          setApp(null);
          setLoading(false);
        }
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [appId, preloadedApp]);

  const urls = useMemo(() => (app ? getAppCandidateUrls(app) : []), [app]);

  const targetUrl = useMemo(() => {
    if (!urls.length) return null;
    const idx = slot ? Math.min(Math.max(slot - 1, 0), urls.length - 1) : 0;
    return urls[idx];
  }, [urls, slot]);

  const activeSlotNumber = useMemo(() => {
    if (!urls.length) return 1;
    const idx = slot ? Math.min(Math.max(slot - 1, 0), urls.length - 1) : 0;
    return idx + 1;
  }, [urls, slot]);

  const iframeSrc = useMemo(() => {
    if (!targetUrl) return null;
    if (embedAllowed) return targetUrl;
    return `/api/app-frame/${encodeURIComponent(appId)}/${activeSlotNumber}/`;
  }, [targetUrl, embedAllowed, appId, activeSlotNumber]);

  useEffect(() => {
    if (app) {
      document.title = `${app.name} — GB STUDY`;
    }
  }, [app]);

  if (loading) {
    return (
      <main className="embed-page">
        <h1 className="sr-only">Opening study app — GB STUDY</h1>
        <div className="embed-loading">
          <LoaderCircle className="animate-spin" size={26} />
          <p>𝘼𝙋𝙋 𝙇𝙊𝘼𝘿𝙄𝙉𝙂...</p>
        </div>
      </main>
    );
  }

  if (app && !targetUrl) {
    return (
      <main className="embed-page relative">
        <h1 className="sr-only">{app.name} is under maintenance</h1>
        <PlatformMaintenanceModal app={app} onClose={() => navigate('/')} />
      </main>
    );
  }

  if (!app || !iframeSrc) {
    return (
      <main className="embed-page">
        <h1 className="sr-only">App not found</h1>
        <div className="embed-loading">
          <p>App nahi mila.</p>
          <Link to="/" className="embed-back">
            <ArrowLeft size={15} /> Back to workspace
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="embed-page">
      <h1 className="sr-only">{app.name} on GB STUDY</h1>
      <iframe
        src={iframeSrc}
        title={app.name}
        className="embed-frame"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
        allowFullScreen
      />
    </main>
  );
}
