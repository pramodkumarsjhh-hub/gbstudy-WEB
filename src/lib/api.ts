import type {
  AdminMessage,
  AppItem,
  SiteStats,
  SliderPhoto,
  SocialLinksMap,
  SocialPlatform,
  StreamPlatformItem,
  TelegramStats,
} from './types';
import { isOriginAllowedByEmbedPolicy, type EmbedPolicy } from './embedPolicy';
import { resolveUpgradedAppLogo } from './appOpen';
import {
  normalizeExternalUrl,
  safeStorage,
} from './storage';
import { firebaseAuth } from './firebase';
import {
  fetchFirestoreAdminCatalog,
  fetchFirestoreAppById,
  fetchFirestorePublicCatalog,
  forceSyncAllToFirestore,
  isTransientFirestoreError,
  saveFirestoreApp,
  saveFirestoreStreamApp,
  deleteFirestoreStreamApp,
  saveFirestoreSiteConfig,
  saveFirestoreSlider,
  deleteFirestoreSlider,
  seedAdminSnapshotFromWorkspace,
  seedInitialCatalogToFirestore,
  syncPublicCatalogBundle,
} from './firestoreStore';

function formatCloudSyncError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const low = raw.toLowerCase();
  if (
    low.includes('quota') ||
    low.includes('resource-exhausted') ||
    low.includes('resource_exhausted') ||
    low.includes('429')
  ) {
    return 'Firestore daily read quota limit (free tier) abhi full ho chuka hai. Isliye naye changes Live Website / Shared URL par sync nahi ho pa rahe. Quota midnight Pacific time par reset hota hai, ya turant live karne ke liye Firebase Console me database plan upgrade karein.';
  }
  if (low.includes('unavailable') || low.includes('offline')) {
    return 'Firestore cloud server se abhi connection nahi ban pa raha. Thodi der baad Retry Cloud Sync dabayein.';
  }
  return raw || 'Firestore cloud sync failed.';
}

export interface PublicBootstrapResponse {
  version?: number;
  apps: AppItem[];
  streamApps?: StreamPlatformItem[];
  sliderPhotos: SliderPhoto[];
  socialLinks: SocialLinksMap;
  headerTitle: string;
  messages?: AdminMessage[];
  embedPolicies?: Record<string, EmbedPolicy>;
  telegramStats?: TelegramStats;
}

export interface AdminAuthStatusResponse {
  authenticated: boolean;
  email: string | null;
  needsSetup: boolean;
  kvBound?: boolean;
}

export interface AdminWorkspaceResponse {
  apps: AppItem[];
  streamApps?: StreamPlatformItem[];
  linkCounters: Record<string, [number, number, number, number]>;
  headerTitle: string;
  socialLinks: Record<SocialPlatform, string>;
  telegramSubscribers?: string;
  telegramStats?: TelegramStats;
  sliderPhotos: SliderPhoto[];
  messages: AdminMessage[];
  stats: SiteStats;
  cloudSynced?: boolean;
  cloudError?: string;
}

const BOOTSTRAP_CACHE_KEY = 'gb_study_bootstrap_cache_v2';
const LAST_GOOD_CATALOG_KEY = 'gb_study_last_good_catalog_v3';
const CATALOG_DIRTY_UNTIL_KEY = 'gb_catalog_dirty_until_v1';
const EMBED_ALLOWED_CACHE_KEY = 'gb_embed_allowed_v1';
const EMBED_CACHE_TTL_MS = 30 * 60 * 1000;
const BOOTSTRAP_MEMORY_TTL_MS = 15_000;
const FIRESTORE_ERROR_BACKOFF_MS = 120_000;
const MIN_FOCUS_RESYNC_MS = 60_000;

let adminBearerToken: string | null = null;
let adminRouteUnlocked = false;
let shieldSolvedToken: string | null = null;
let shieldInFlight: Promise<void> | null = null;
let cachedProof: { ts: number; value: string } | null = null;

let latestBootstrapCache: PublicBootstrapResponse | null = null;
let latestBootstrapAt = 0;
let bootstrapInFlight: Promise<PublicBootstrapResponse> | null = null;
let lastFirestoreErrorAt = 0;

const embedAllowedMemory = new Map<string, { allowed: boolean; cachedAt: number }>();
const preconnectedOrigins = new Set<string>();
const prefetchedEmbedUrls = new Set<string>();

export function setAdminBearerToken(token: string | null): void {
  adminBearerToken = token;
}

export function getAdminBearerToken(): string | null {
  return adminBearerToken;
}

export function unlockAdminRoute(): void {
  adminRouteUnlocked = true;
}

export function lockAdminRoute(): void {
  adminRouteUnlocked = false;
  adminBearerToken = null;
}

export function isAdminRouteUnlocked(): boolean {
  return adminRouteUnlocked;
}

function hydrateEmbedCacheFromStorage(): void {
  if (embedAllowedMemory.size > 0) return;
  try {
    const raw = safeStorage.getItem(EMBED_ALLOWED_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, { allowed: boolean; cachedAt: number }>;
    const now = Date.now();
    for (const [k, v] of Object.entries(parsed)) {
      if (v && typeof v.allowed === 'boolean' && now - v.cachedAt < EMBED_CACHE_TTL_MS) {
        embedAllowedMemory.set(k, v);
      }
    }
  } catch {
    // ignore corrupt cache
  }
}

function persistEmbedCache(): void {
  try {
    const obj: Record<string, { allowed: boolean; cachedAt: number }> = {};
    const now = Date.now();
    for (const [k, v] of embedAllowedMemory) {
      if (now - v.cachedAt < EMBED_CACHE_TTL_MS) {
        obj[k] = v;
      }
    }
    safeStorage.setItem(EMBED_ALLOWED_CACHE_KEY, JSON.stringify(obj));
  } catch {
    // ignore storage limits
  }
}

export function getCachedEmbedAllowedSync(targetUrl: string): boolean | null {
  hydrateEmbedCacheFromStorage();
  const mem = embedAllowedMemory.get(targetUrl);
  if (mem && Date.now() - mem.cachedAt < EMBED_CACHE_TTL_MS) {
    return mem.allowed;
  }
  const boot = getCachedBootstrapSync();
  const policy = boot?.embedPolicies?.[targetUrl];
  if (policy && typeof window !== 'undefined') {
    const allowed = isOriginAllowedByEmbedPolicy(policy, targetUrl, window.location.origin);
    embedAllowedMemory.set(targetUrl, { allowed, cachedAt: Date.now() });
    return allowed;
  }
  return null;
}

function setCachedEmbedAllowed(targetUrl: string, allowed: boolean): void {
  embedAllowedMemory.set(targetUrl, { allowed, cachedAt: Date.now() });
  persistEmbedCache();
}

function normalizeCachedApps(apps: AppItem[]): AppItem[] {
  return apps.map((app) => {
    const upgraded = resolveUpgradedAppLogo(app.id, app.logo_url);
    return upgraded !== app.logo_url ? { ...app, logo_url: upgraded } : app;
  });
}

function readLastGoodCatalogSync(): PublicBootstrapResponse | null {
  try {
    const raw = safeStorage.getItem(LAST_GOOD_CATALOG_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { appsCount?: number; data?: PublicBootstrapResponse };
    if (parsed?.data && Array.isArray(parsed.data.apps) && parsed.data.apps.length > 0) {
      return {
        ...parsed.data,
        apps: normalizeCachedApps(parsed.data.apps),
      };
    }
  } catch {
    // ignore corrupt cache
  }
  return null;
}

function saveLastGoodCatalog(data: PublicBootstrapResponse, allowShrink = false): void {
  if (!Array.isArray(data.apps) || data.apps.length === 0) return;
  try {
    const existing = readLastGoodCatalogSync();
    if (!allowShrink && existing && existing.apps.length > data.apps.length) {
      return;
    }
    const serialized = JSON.stringify({
      savedAt: Date.now(),
      appsCount: data.apps.length,
      data,
    });
    if (serialized.length < 1_800_000) {
      safeStorage.setItem(LAST_GOOD_CATALOG_KEY, serialized);
    }
  } catch {
    // ignore storage quota
  }
}

export function isCatalogDirty(): boolean {
  try {
    const raw = safeStorage.getItem(CATALOG_DIRTY_UNTIL_KEY);
    if (!raw) return false;
    const until = Number(raw);
    if (!Number.isFinite(until) || until <= Date.now()) {
      safeStorage.removeItem(CATALOG_DIRTY_UNTIL_KEY);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function markCatalogDirty(ttlMs = 240_000): void {
  try {
    safeStorage.setItem(CATALOG_DIRTY_UNTIL_KEY, String(Date.now() + ttlMs));
  } catch {
    // ignore storage limits
  }
}

function patchCachedBootstrapApps(updater: (apps: AppItem[]) => AppItem[]): void {
  const base = getCachedBootstrapSync();
  const nextVersion = Date.now();
  latestBootstrapAt = nextVersion;
  const nextApps = normalizeCachedApps(updater(base?.apps ?? [])).sort(
    (a, b) => a.sort_order - b.sort_order,
  );
  const patched: PublicBootstrapResponse = base
    ? {
        ...base,
        version: nextVersion,
        apps: nextApps,
      }
    : {
        version: nextVersion,
        apps: nextApps,
        streamApps: [],
        sliderPhotos: [],
        socialLinks: {},
        headerTitle: '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘',
        messages: [],
      };
  saveBootstrapCache(patched, true, true);
}

export function getCachedBootstrapSync(): PublicBootstrapResponse | null {
  if (latestBootstrapCache && latestBootstrapCache.apps.length > 0) {
    return latestBootstrapCache;
  }
  const lastGood = readLastGoodCatalogSync();
  if (lastGood) {
    latestBootstrapCache = lastGood;
    return lastGood;
  }
  try {
    const raw = safeStorage.getItem(BOOTSTRAP_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PublicBootstrapResponse;
    if (parsed && Array.isArray(parsed.apps) && parsed.apps.length > 0) {
      const normalized = { ...parsed, apps: normalizeCachedApps(parsed.apps) };
      latestBootstrapCache = normalized;
      return normalized;
    }
  } catch {
    // ignore invalid JSON
  }
  return null;
}

export function getCachedAppSync(appId: string): AppItem | null {
  const boot = getCachedBootstrapSync();
  return boot?.apps.find((a) => a.id === appId) ?? null;
}

function saveBootstrapCache(
  data: PublicBootstrapResponse,
  authoritative = false,
  allowShrink = false,
): void {
  const normalizedData: PublicBootstrapResponse = {
    ...data,
    apps: normalizeCachedApps(data.apps ?? []),
    messages: [],
  };
  latestBootstrapCache = normalizedData;
  latestBootstrapAt = Date.now();
  if (normalizedData.embedPolicies && typeof window !== 'undefined') {
    const curOrigin = window.location.origin;
    let updated = false;
    for (const [url, policy] of Object.entries(normalizedData.embedPolicies)) {
      if (policy) {
        embedAllowedMemory.set(url, {
          allowed: isOriginAllowedByEmbedPolicy(policy, url, curOrigin),
          cachedAt: Date.now(),
        });
        updated = true;
      }
    }
    if (updated) persistEmbedCache();
  }
  if (authoritative) {
    saveLastGoodCatalog(normalizedData, allowShrink);
  }
  try {
    const existing = readLastGoodCatalogSync();
    if (!allowShrink && existing && existing.apps.length > normalizedData.apps.length && !authoritative) {
      return;
    }
    const serialized = JSON.stringify(normalizedData);
    if (serialized.length < 1_500_000) {
      safeStorage.setItem(BOOTSTRAP_CACHE_KEY, serialized);
    }
  } catch {
    // ignore storage quota
  }
}

export function prefetchActivePlatforms(apps: AppItem[]): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const activeApps = apps.filter((a) => a.is_active).slice(0, 12);
  const urlsToWarm: string[] = [];

  for (const app of activeApps) {
    const candidates = [app.app_url, app.app_url_2, app.app_url_3, app.app_url_4]
      .map((u) => normalizeExternalUrl(u))
      .filter((u): u is string => Boolean(u));
    const firstUrl = candidates[0];
    if (!firstUrl) continue;

    try {
      const origin = new URL(firstUrl).origin;
      if (!preconnectedOrigins.has(origin) && preconnectedOrigins.size < 10) {
        preconnectedOrigins.add(origin);
        const link = document.createElement('link');
        link.rel = 'preconnect';
        link.href = origin;
        link.crossOrigin = 'anonymous';
        document.head.appendChild(link);
      }
    } catch {
      // ignore invalid url
    }

    if (getCachedEmbedAllowedSync(firstUrl) === null && !prefetchedEmbedUrls.has(firstUrl)) {
      prefetchedEmbedUrls.add(firstUrl);
      urlsToWarm.push(firstUrl);
    }
  }

  if (urlsToWarm.length > 0) {
    window.setTimeout(() => {
      for (const u of urlsToWarm.slice(0, 9)) {
        void api.checkEmbedAllowed(u).catch(() => undefined);
      }
    }, 250);
  }
}

async function computeBrowserProof(): Promise<string> {
  const ts = Math.floor(Date.now() / 1000);
  if (cachedProof && ts - cachedProof.ts < 30) {
    return cachedProof.value;
  }
  const nav = typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 32) : 'browser';
  const raw = `gb-shield:${ts}:${nav}`;
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
      const hex = Array.from(new Uint8Array(buf))
        .slice(0, 8)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      const value = `${ts}.${hex}`;
      cachedProof = { ts, value };
      return value;
    }
  } catch {
    // fallback below
  }
  const value = `${ts}.gbweb`;
  cachedProof = { ts, value };
  return value;
}

async function ensureShieldCookie(): Promise<void> {
  if (shieldSolvedToken) return;
  if (shieldInFlight) return shieldInFlight;
  shieldInFlight = (async () => {
    try {
      const proof = await computeBrowserProof();
      const res = await fetch('/api/public/shield-handshake', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-GB-Shield': proof,
        },
        body: JSON.stringify({ w: typeof window !== 'undefined' ? window.innerWidth : 1024 }),
      });
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { token?: string };
        if (data.token) shieldSolvedToken = data.token;
      }
    } catch {
      // non-fatal on static hosts
    } finally {
      shieldInFlight = null;
    }
  })();
  return shieldInFlight;
}

async function requestJson<T>(url: string, init?: RequestInit, allowRetry = true): Promise<T> {
  if (url !== '/api/public/shield-handshake' && !shieldSolvedToken && !shieldInFlight) {
    void ensureShieldCookie();
  }
  const headers = new Headers(init?.headers);
  if (!headers.has('Content-Type') && init?.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (shieldSolvedToken) {
    headers.set('X-GB-Shield-Token', shieldSolvedToken);
  }
  headers.set('X-GB-Shield', await computeBrowserProof());

  if (url.startsWith('/api/admin')) {
    let bearer = adminBearerToken;
    if (!bearer && firebaseAuth.currentUser) {
      bearer = await firebaseAuth.currentUser.getIdToken().catch(() => null);
    }
    if (bearer) {
      headers.set('Authorization', `Bearer ${bearer}`);
    }
  }
  const res = await fetch(url, { ...init, headers });
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw new Error(`Request failed (${res.status})`);
  }
  const data = (await res.json()) as T & { error?: string; challengeRequired?: boolean };
  if (!res.ok) {
    if (res.status === 403 && data.challengeRequired && allowRetry) {
      shieldSolvedToken = null;
      await ensureShieldCookie();
      return requestJson<T>(url, init, false);
    }
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

async function readStaticSnapshot(): Promise<PublicBootstrapResponse> {
  const res = await fetch('/bootstrap-snapshot.json', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Snapshot unavailable (${res.status})`);
  }
  return (await res.json()) as PublicBootstrapResponse;
}

async function readBaseBootstrap(): Promise<PublicBootstrapResponse> {
  try {
    return await requestJson<PublicBootstrapResponse>('/api/public/bootstrap', {
      cache: 'no-cache',
    });
  } catch {
    return await readStaticSnapshot();
  }
}

async function readEdgeOrServerCatalog(
  forceFresh = false,
): Promise<(PublicBootstrapResponse & { source?: string }) | null> {
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer =
      controller && typeof window !== 'undefined'
        ? window.setTimeout(() => controller.abort(), 6500)
        : null;
    try {
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'X-GB-Shield': await computeBrowserProof(),
      };
      if (shieldSolvedToken) {
        headers['X-GB-Shield-Token'] = shieldSolvedToken;
      }
      const url = forceFresh ? `/api/public/catalog?_ts=${Date.now()}` : '/api/public/catalog';
      const res = await fetch(url, {
        cache: forceFresh ? 'no-store' : 'no-cache',
        headers,
        signal: controller?.signal,
      });
      if (!res.ok) return null;
      const ct = res.headers.get('content-type') || '';
      if (!ct.includes('application/json')) return null;
      const data = (await res.json()) as PublicBootstrapResponse & { source?: string };
      if (!data || !Array.isArray(data.apps)) return null;
      return data;
    } finally {
      if (timer !== null && typeof window !== 'undefined') window.clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

async function purgeEdgeCatalogCache(force = false): Promise<void> {
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer =
      controller && typeof window !== 'undefined'
        ? window.setTimeout(() => controller.abort(), 1600)
        : null;
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-GB-Shield': await computeBrowserProof(),
      };
      if (shieldSolvedToken) {
        headers['X-GB-Shield-Token'] = shieldSolvedToken;
      }
      await fetch('/api/public/catalog-purge', {
        method: 'POST',
        cache: 'no-store',
        headers,
        body: JSON.stringify({ force }),
        signal: controller?.signal,
      });
    } finally {
      if (timer !== null && typeof window !== 'undefined') window.clearTimeout(timer);
    }
  } catch {
    // non-fatal on static hosts
  }
}

export const api = {
  async getBootstrap(forceFresh = false): Promise<PublicBootstrapResponse> {
    const effectiveFresh = forceFresh || isCatalogDirty();
    if (
      !effectiveFresh &&
      latestBootstrapCache &&
      latestBootstrapCache.apps.length > 0 &&
      Date.now() - latestBootstrapAt < BOOTSTRAP_MEMORY_TTL_MS
    ) {
      return latestBootstrapCache;
    }
    if (bootstrapInFlight) return bootstrapInFlight;
    bootstrapInFlight = (async () => {
      try {
        const cachedBoot = getCachedBootstrapSync();
        const edgeCatalog = await readEdgeOrServerCatalog(effectiveFresh);
        const backoffActive = Date.now() - lastFirestoreErrorAt < FIRESTORE_ERROR_BACKOFF_MS;
        const edgeAuthoritative = Boolean(
          edgeCatalog &&
            edgeCatalog.apps.length > 0 &&
            edgeCatalog.source !== 'kv-fallback' &&
            (edgeCatalog.source === 'firestore' ||
              !effectiveFresh ||
              backoffActive ||
              (edgeCatalog.source === 'server-db' &&
                ((edgeCatalog.version ?? 0) > 1000 || isAdminRouteUnlocked()))),
        );

        if (edgeCatalog && edgeAuthoritative) {
          saveBootstrapCache(edgeCatalog, true, effectiveFresh);
          prefetchActivePlatforms(edgeCatalog.apps);
          return edgeCatalog;
        }

        let fsCatalog = null;
        if (!backoffActive || effectiveFresh) {
          try {
            fsCatalog = await fetchFirestorePublicCatalog(cachedBoot?.apps ?? []);
            if (fsCatalog && fsCatalog.apps.length > 0) {
              lastFirestoreErrorAt = 0;
            }
          } catch {
            lastFirestoreErrorAt = Date.now();
            fsCatalog = null;
          }
        }

        if (fsCatalog && fsCatalog.apps.length > 0) {
          const base = edgeCatalog ?? (await readBaseBootstrap());
          const edgeVersion = typeof edgeCatalog?.version === 'number' ? edgeCatalog.version : 0;
          const fsVersion = typeof fsCatalog.version === 'number' ? fsCatalog.version : 0;
          const preferEdge = Boolean(
            edgeCatalog &&
              edgeCatalog.apps.length > 0 &&
              edgeCatalog.source !== 'kv-fallback' &&
              (edgeVersion > fsVersion || edgeCatalog.apps.length > fsCatalog.apps.length),
          );
          const resolvedApps = preferEdge ? edgeCatalog!.apps : fsCatalog.apps;
          const resolvedStreamApps = preferEdge
            ? edgeCatalog?.streamApps ?? fsCatalog.streamApps
            : fsCatalog.streamApps.length > 0
              ? fsCatalog.streamApps
              : base.streamApps ?? [];
          const resolvedSliders = preferEdge
            ? edgeCatalog?.sliderPhotos?.length
              ? edgeCatalog.sliderPhotos
              : fsCatalog.sliders
            : fsCatalog.sliders.length > 0
              ? fsCatalog.sliders
              : base.sliderPhotos;
          const resolvedHeaderTitle = preferEdge
            ? edgeCatalog?.headerTitle || fsCatalog.config?.headerTitle || base.headerTitle
            : fsCatalog.config?.headerTitle || base.headerTitle;
          const resolvedSocialLinks = preferEdge
            ? edgeCatalog?.socialLinks ?? base.socialLinks
            : fsCatalog.config?.socialLinks
              ? { ...base.socialLinks, ...fsCatalog.config.socialLinks }
              : base.socialLinks;
          const merged: PublicBootstrapResponse = {
            ...base,
            version: Math.max(edgeVersion, fsVersion, Date.now()),
            apps: resolvedApps,
            streamApps: resolvedStreamApps,
            sliderPhotos: resolvedSliders,
            messages: [],
            headerTitle: resolvedHeaderTitle,
            socialLinks: resolvedSocialLinks,
          };
          const preserved = readLastGoodCatalogSync();
          const isComplete = effectiveFresh || resolvedApps.length >= (preserved?.apps.length ?? 0);
          saveBootstrapCache(merged, isComplete, effectiveFresh);
          prefetchActivePlatforms(merged.apps);
          return merged;
        }

        if (edgeCatalog && edgeCatalog.apps.length > 0) {
          saveBootstrapCache(edgeCatalog, true, effectiveFresh);
          prefetchActivePlatforms(edgeCatalog.apps);
          return edgeCatalog;
        }

        // Firestore quota exhausted or unavailable: preserve last verified full catalog!
        const preserved = readLastGoodCatalogSync();
        const fallback = edgeCatalog ?? (await readBaseBootstrap());
        if (preserved && preserved.apps.length > 0 && preserved.apps.length >= fallback.apps.length) {
          latestBootstrapCache = preserved;
          latestBootstrapAt = Date.now();
          prefetchActivePlatforms(preserved.apps);
          return preserved;
        }

        saveBootstrapCache(fallback, fallback.apps.length > 0);
        prefetchActivePlatforms(fallback.apps);
        return fallback;
      } finally {
        bootstrapInFlight = null;
      }
    })();
    return bootstrapInFlight;
  },

  async getApp(id: string): Promise<{ app: AppItem }> {
    const cached = getCachedAppSync(id);
    if (cached) return { app: cached };

    const boot = await api.getBootstrap(false).catch(() => null);
    const fromBoot = boot?.apps.find((a) => a.id === id);
    if (fromBoot) return { app: fromBoot };

    try {
      return await requestJson<{ app: AppItem }>(`/api/public/apps/${encodeURIComponent(id)}`);
    } catch {
      if (Date.now() - lastFirestoreErrorAt >= FIRESTORE_ERROR_BACKOFF_MS) {
        const fsApp = await fetchFirestoreAppById(id).catch(() => {
          lastFirestoreErrorAt = Date.now();
          return null;
        });
        if (fsApp) {
          return { app: fsApp };
        }
      }
      const snap = await readStaticSnapshot();
      const found = snap.apps.find((a) => a.id === id);
      if (!found) throw new Error('App nahi mila.');
      return { app: found };
    }
  },

  async assignAppLink(appId: string): Promise<{ slot: number }> {
    if (appId === 'gb-stream') {
      return { slot: 1 };
    }
    try {
      return await requestJson<{ slot: number }>('/api/public/assign-link', {
        method: 'POST',
        body: JSON.stringify({ appId }),
      });
    } catch {
      return { slot: (Math.floor(Math.random() * 4) % 4) + 1 };
    }
  },

  async checkEmbedAllowed(targetUrl: string): Promise<boolean> {
    const cached = getCachedEmbedAllowedSync(targetUrl);
    if (cached !== null) return cached;

    const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
    try {
      const res = await requestJson<{ embeddable?: boolean }>(
        `/api/public/embed-check?url=${encodeURIComponent(targetUrl)}&origin=${encodeURIComponent(currentOrigin)}`,
      );
      if (typeof res.embeddable === 'boolean') {
        setCachedEmbedAllowed(targetUrl, res.embeddable);
        return res.embeddable;
      }
    } catch {
      // fallback to snapshot embedPolicies
    }
    try {
      const snap = await readStaticSnapshot();
      const policy = snap.embedPolicies?.[targetUrl];
      if (policy) {
        const allowed = isOriginAllowedByEmbedPolicy(policy, targetUrl, currentOrigin);
        setCachedEmbedAllowed(targetUrl, allowed);
        return allowed;
      }
    } catch {
      // default allow
    }
    return true;
  },

  async recordVisit(visitorId: string): Promise<void> {
    try {
      await requestJson<{ ok: boolean }>('/api/public/visit', {
        method: 'POST',
        body: JSON.stringify({ visitorId }),
      });
    } catch {
      // non-fatal
    }
  },

  // Admin workspace backed by global Cloud Firestore + server persistence fallback
  async getAdminWorkspace(): Promise<AdminWorkspaceResponse> {
    const hasAdminAuth = Boolean(adminBearerToken || firebaseAuth.currentUser);
    const [base, backendWs] = await Promise.all([
      readBaseBootstrap(),
      hasAdminAuth
        ? requestJson<AdminWorkspaceResponse>('/api/admin/workspace').catch(() => null)
        : Promise.resolve(null),
    ]);

    const seedSocial: Record<SocialPlatform, string> = {
      telegram: backendWs?.socialLinks?.telegram ?? base.socialLinks.telegram ?? '',
      youtube: backendWs?.socialLinks?.youtube ?? base.socialLinks.youtube ?? '',
      whatsapp: backendWs?.socialLinks?.whatsapp ?? base.socialLinks.whatsapp ?? '',
      instagram: backendWs?.socialLinks?.instagram ?? base.socialLinks.instagram ?? '',
      apk: backendWs?.socialLinks?.apk ?? base.socialLinks.apk ?? '',
    };

    let fsAdmin: Awaited<ReturnType<typeof fetchFirestoreAdminCatalog>> = {
      apps: [],
      streamApps: [],
      sliders: [],
      messages: [],
      config: null,
    };
    let cloudSynced = true;
    let cloudError: string | undefined;

    try {
      fsAdmin = await fetchFirestoreAdminCatalog();
      if (fsAdmin.apps.length === 0) {
        await seedInitialCatalogToFirestore({
          apps: backendWs?.apps?.length ? backendWs.apps : base.apps,
          sliders: backendWs?.sliderPhotos?.length ? backendWs.sliderPhotos : base.sliderPhotos,
          headerTitle: backendWs?.headerTitle || base.headerTitle || '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘',
          socialLinks: seedSocial,
          telegramSubscribers:
            backendWs?.telegramStats?.formatted ?? base.telegramStats?.formatted ?? '',
        });
        fsAdmin = await fetchFirestoreAdminCatalog();
      }
    } catch (err) {
      if (!isTransientFirestoreError(err)) {
        throw err;
      }
      cloudSynced = false;
      cloudError = formatCloudSyncError(err);
    }
    const cfg = fsAdmin.config;

    const cachedBoot = getCachedBootstrapSync();
    const fallbackApps =
      backendWs?.apps && backendWs.apps.length > 0
        ? backendWs.apps
        : cachedBoot && cachedBoot.apps.length > base.apps.length
          ? cachedBoot.apps
          : base.apps;
    const resolvedApps =
      fsAdmin.apps.length >= fallbackApps.length && fsAdmin.apps.length > 0
        ? fsAdmin.apps
        : fallbackApps;
    const resolvedStreamApps =
      fsAdmin.streamApps.length > 0
        ? fsAdmin.streamApps
        : backendWs?.streamApps ?? base.streamApps ?? [];
    const resolvedHeaderTitle =
      cfg?.headerTitle || backendWs?.headerTitle || base.headerTitle || '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘';
    const resolvedSocialLinks: Record<SocialPlatform, string> = {
      telegram: cfg?.socialLinks.telegram ?? seedSocial.telegram,
      youtube: cfg?.socialLinks.youtube ?? seedSocial.youtube,
      whatsapp: cfg?.socialLinks.whatsapp ?? seedSocial.whatsapp,
      instagram: cfg?.socialLinks.instagram ?? seedSocial.instagram,
      apk: cfg?.socialLinks.apk ?? seedSocial.apk,
    };
    const resolvedTelegramSubscribers =
      cfg?.telegramSubscribers ?? backendWs?.telegramSubscribers ?? '';
    const resolvedSliders =
      fsAdmin.sliders.length > 0
        ? fsAdmin.sliders
        : backendWs?.sliderPhotos?.length
          ? backendWs.sliderPhotos
          : base.sliderPhotos;

    if (cloudSynced && resolvedApps.length > fsAdmin.apps.length) {
      cloudSynced = false;
      cloudError =
        'Local server me naye platforms saved hain jo Firestore Cloud par abhi sync nahi hue. Niche "Retry Cloud Sync" dabayein.';
    }

    seedAdminSnapshotFromWorkspace({
      version: Date.now(),
      apps: resolvedApps,
      streamApps: resolvedStreamApps,
      sliders: resolvedSliders,
      messages: [],
      config: {
        headerTitle: resolvedHeaderTitle,
        socialLinks: resolvedSocialLinks,
        telegramSubscribers: resolvedTelegramSubscribers,
      },
    });

    return {
      apps: resolvedApps,
      streamApps: resolvedStreamApps,
      linkCounters: backendWs?.linkCounters ?? {},
      headerTitle: resolvedHeaderTitle,
      socialLinks: resolvedSocialLinks,
      telegramSubscribers: resolvedTelegramSubscribers,
      telegramStats: backendWs?.telegramStats ?? base.telegramStats,
      sliderPhotos: resolvedSliders,
      messages: [],
      stats: backendWs?.stats ?? {
        totalUniqueUsers: 0,
        todayUniqueUsers: 0,
        activeNow: 0,
        totalVisits: 0,
      },
      cloudSynced,
      cloudError,
    };
  },

  async syncWorkspaceToCloud(workspace: {
    apps: AppItem[];
    streamApps: StreamPlatformItem[];
    sliderPhotos: SliderPhoto[];
    headerTitle: string;
    socialLinks: Record<SocialPlatform, string>;
    telegramSubscribers: string;
  }): Promise<{ cloudSynced: boolean; cloudError?: string }> {
    try {
      await forceSyncAllToFirestore({
        version: Date.now(),
        apps: workspace.apps,
        streamApps: workspace.streamApps,
        sliders: workspace.sliderPhotos,
        messages: [],
        config: {
          headerTitle: workspace.headerTitle,
          socialLinks: workspace.socialLinks,
          telegramSubscribers: workspace.telegramSubscribers,
        },
      });
      markCatalogDirty();
      latestBootstrapAt = 0;
      await purgeEdgeCatalogCache(true);
      notifyTabsOfChange();
      return { cloudSynced: true };
    } catch (err) {
      return { cloudSynced: false, cloudError: formatCloudSyncError(err) };
    }
  },

  async createApp(
    payload: Partial<AppItem>,
    existingCount = 0,
  ): Promise<{ app: AppItem; cloudSynced: boolean; cloudError?: string }> {
    const id = crypto.randomUUID();
    let newApp: AppItem = {
      id,
      name: (payload.name || 'Study App').trim(),
      label: '',
      description: '',
      logo_url: payload.logo_url ?? null,
      app_url: payload.app_url?.trim() || null,
      app_url_2: payload.app_url_2?.trim() || null,
      app_url_3: payload.app_url_3?.trim() || null,
      app_url_4: payload.app_url_4?.trim() || null,
      tone: 'app-card-amber',
      ring_color: payload.ring_color ?? null,
      open_in_new_tab: Boolean(payload.open_in_new_tab),
      sort_order: typeof payload.sort_order === 'number' ? payload.sort_order : existingCount,
      vip_text: 'VIP',
      open_text: 'OPEN THIS APP',
      is_active: payload.is_active === undefined ? true : Boolean(payload.is_active),
      created_at: new Date().toISOString(),
    };

    let firestoreSaved = false;
    let bundleSynced = false;
    let firestoreErr: unknown = null;
    try {
      const fsRes = await saveFirestoreApp(newApp, true);
      firestoreSaved = true;
      bundleSynced = fsRes.bundleSynced;
      if (!fsRes.bundleSynced && fsRes.bundleError) {
        firestoreErr = fsRes.bundleError;
      }
    } catch (err) {
      if (!isTransientFirestoreError(err)) {
        throw err;
      }
      firestoreErr = err;
    }

    let backendSaved = false;
    let backendErr: unknown = null;
    if (adminBearerToken || firebaseAuth.currentUser) {
      try {
        const res = await requestJson<{ app?: AppItem }>('/api/admin/apps', {
          method: 'POST',
          body: JSON.stringify(newApp),
        });
        if (res?.app) newApp = res.app;
        backendSaved = true;
      } catch (err) {
        backendErr = err;
      }
    }

    if (!firestoreSaved && !backendSaved) {
      throw backendErr ?? firestoreErr ?? new Error('App save nahi ho saka.');
    }

    patchCachedBootstrapApps((prev) => [...prev.filter((a) => a.id !== newApp.id), newApp]);
    markCatalogDirty();
    latestBootstrapAt = 0;
    await purgeEdgeCatalogCache(true);
    notifyTabsOfChange();

    const cloudSynced = firestoreSaved && bundleSynced;
    const cloudError = cloudSynced ? undefined : formatCloudSyncError(firestoreErr);
    return { app: newApp, cloudSynced, cloudError };
  },

  async updateApp(
    id: string,
    existingApp: AppItem,
    payload: Partial<AppItem>,
  ): Promise<{ app: AppItem; cloudSynced: boolean; cloudError?: string }> {
    let updated: AppItem = {
      ...existingApp,
      name: (payload.name ?? existingApp.name).trim(),
      logo_url: payload.logo_url === undefined ? existingApp.logo_url : payload.logo_url,
      app_url: payload.app_url !== undefined ? payload.app_url : existingApp.app_url,
      app_url_2: payload.app_url_2 !== undefined ? payload.app_url_2 : existingApp.app_url_2,
      app_url_3: payload.app_url_3 !== undefined ? payload.app_url_3 : existingApp.app_url_3,
      app_url_4: payload.app_url_4 !== undefined ? payload.app_url_4 : existingApp.app_url_4,
      ring_color: payload.ring_color !== undefined ? payload.ring_color : existingApp.ring_color,
      open_in_new_tab:
        payload.open_in_new_tab !== undefined
          ? Boolean(payload.open_in_new_tab)
          : Boolean(existingApp.open_in_new_tab),
      is_active:
        payload.is_active !== undefined ? Boolean(payload.is_active) : existingApp.is_active,
    };

    let firestoreSaved = false;
    let bundleSynced = false;
    let firestoreErr: unknown = null;
    try {
      const fsRes = await saveFirestoreApp(updated, false);
      firestoreSaved = true;
      bundleSynced = fsRes.bundleSynced;
      if (!fsRes.bundleSynced && fsRes.bundleError) {
        firestoreErr = fsRes.bundleError;
      }
    } catch (err) {
      if (!isTransientFirestoreError(err)) {
        throw err;
      }
      firestoreErr = err;
    }

    let backendSaved = false;
    let backendErr: unknown = null;
    if (adminBearerToken || firebaseAuth.currentUser) {
      try {
        const res = await requestJson<{ app?: AppItem }>(`/api/admin/apps/${encodeURIComponent(id)}`, {
          method: 'PUT',
          body: JSON.stringify(updated),
        });
        if (res?.app) updated = res.app;
        backendSaved = true;
      } catch (err) {
        backendErr = err;
      }
    }

    if (!firestoreSaved && !backendSaved) {
      throw backendErr ?? firestoreErr ?? new Error('App update nahi ho saka.');
    }

    patchCachedBootstrapApps((prev) => {
      const exists = prev.some((a) => a.id === updated.id);
      return exists ? prev.map((a) => (a.id === updated.id ? updated : a)) : [...prev, updated];
    });
    markCatalogDirty();
    latestBootstrapAt = 0;
    await purgeEdgeCatalogCache(true);
    notifyTabsOfChange();

    const cloudSynced = firestoreSaved && bundleSynced;
    const cloudError = cloudSynced ? undefined : formatCloudSyncError(firestoreErr);
    return { app: updated, cloudSynced, cloudError };
  },

  async createStreamApp(
    payload: Partial<StreamPlatformItem>,
    existingCount = 0,
  ): Promise<{ streamApp: StreamPlatformItem; cloudSynced: boolean; cloudError?: string }> {
    const id = crypto.randomUUID();
    let newStream: StreamPlatformItem = {
      id,
      name: (payload.name || 'OTT Platform').trim(),
      category: (payload.category || 'STREAMING').trim().toUpperCase() || 'STREAMING',
      description: (payload.description || '').trim().slice(0, 300),
      icon_url: payload.icon_url?.trim() || null,
      platform_url: payload.platform_url?.trim() || null,
      sort_order: typeof payload.sort_order === 'number' ? payload.sort_order : existingCount,
      is_active: payload.is_active === undefined ? true : Boolean(payload.is_active),
      created_at: new Date().toISOString(),
    };

    let firestoreSaved = false;
    let bundleSynced = false;
    let firestoreErr: unknown = null;
    try {
      const fsRes = await saveFirestoreStreamApp(newStream, true);
      firestoreSaved = true;
      bundleSynced = fsRes.bundleSynced;
      if (!fsRes.bundleSynced && fsRes.bundleError) {
        firestoreErr = fsRes.bundleError;
      }
    } catch (err) {
      if (!isTransientFirestoreError(err)) {
        throw err;
      }
      firestoreErr = err;
    }

    let backendSaved = false;
    let backendErr: unknown = null;
    if (adminBearerToken || firebaseAuth.currentUser) {
      try {
        const res = await requestJson<{ streamApp?: StreamPlatformItem }>('/api/admin/stream-apps', {
          method: 'POST',
          body: JSON.stringify(newStream),
        });
        if (res?.streamApp) newStream = res.streamApp;
        backendSaved = true;
      } catch (err) {
        backendErr = err;
      }
    }

    if (!firestoreSaved && !backendSaved) {
      throw backendErr ?? firestoreErr ?? new Error('OTT platform save nahi ho saka.');
    }

    markCatalogDirty();
    latestBootstrapAt = 0;
    await purgeEdgeCatalogCache(true);
    notifyTabsOfChange();

    const cloudSynced = firestoreSaved && bundleSynced;
    const cloudError = cloudSynced ? undefined : formatCloudSyncError(firestoreErr);
    return { streamApp: newStream, cloudSynced, cloudError };
  },

  async updateStreamApp(
    id: string,
    existingStream: StreamPlatformItem,
    payload: Partial<StreamPlatformItem>,
  ): Promise<{ streamApp: StreamPlatformItem; cloudSynced: boolean; cloudError?: string }> {
    let updated: StreamPlatformItem = {
      ...existingStream,
      name: (payload.name ?? existingStream.name).trim(),
      category:
        (payload.category ?? existingStream.category).trim().toUpperCase() || 'STREAMING',
      description:
        payload.description !== undefined
          ? payload.description.trim().slice(0, 300)
          : existingStream.description,
      icon_url:
        payload.icon_url === undefined
          ? existingStream.icon_url
          : payload.icon_url?.trim() || null,
      platform_url:
        payload.platform_url !== undefined
          ? payload.platform_url?.trim() || null
          : existingStream.platform_url,
      sort_order:
        typeof payload.sort_order === 'number'
          ? payload.sort_order
          : existingStream.sort_order,
      is_active:
        payload.is_active !== undefined
          ? Boolean(payload.is_active)
          : existingStream.is_active,
    };

    let firestoreSaved = false;
    let bundleSynced = false;
    let firestoreErr: unknown = null;
    try {
      const fsRes = await saveFirestoreStreamApp(updated, false);
      firestoreSaved = true;
      bundleSynced = fsRes.bundleSynced;
      if (!fsRes.bundleSynced && fsRes.bundleError) {
        firestoreErr = fsRes.bundleError;
      }
    } catch (err) {
      if (!isTransientFirestoreError(err)) {
        throw err;
      }
      firestoreErr = err;
    }

    let backendSaved = false;
    let backendErr: unknown = null;
    if (adminBearerToken || firebaseAuth.currentUser) {
      try {
        const res = await requestJson<{ streamApp?: StreamPlatformItem }>(
          `/api/admin/stream-apps/${encodeURIComponent(id)}`,
          {
            method: 'PUT',
            body: JSON.stringify(updated),
          },
        );
        if (res?.streamApp) updated = res.streamApp;
        backendSaved = true;
      } catch (err) {
        backendErr = err;
      }
    }

    if (!firestoreSaved && !backendSaved) {
      throw backendErr ?? firestoreErr ?? new Error('OTT platform update nahi ho saka.');
    }

    markCatalogDirty();
    latestBootstrapAt = 0;
    await purgeEdgeCatalogCache(true);
    notifyTabsOfChange();

    const cloudSynced = firestoreSaved && bundleSynced;
    const cloudError = cloudSynced ? undefined : formatCloudSyncError(firestoreErr);
    return { streamApp: updated, cloudSynced, cloudError };
  },

  async deleteStreamApp(
    id: string,
    currentStreamApps: StreamPlatformItem[],
  ): Promise<{ streamApps: StreamPlatformItem[]; cloudSynced: boolean; cloudError?: string }> {
    let firestoreSaved = false;
    let bundleSynced = false;
    let firestoreErr: unknown = null;
    try {
      const fsRes = await deleteFirestoreStreamApp(id);
      firestoreSaved = true;
      bundleSynced = fsRes.bundleSynced;
      if (!fsRes.bundleSynced && fsRes.bundleError) {
        firestoreErr = fsRes.bundleError;
      }
    } catch (err) {
      if (!isTransientFirestoreError(err)) {
        throw err;
      }
      firestoreErr = err;
    }

    let backendSaved = false;
    let backendErr: unknown = null;
    if (adminBearerToken || firebaseAuth.currentUser) {
      try {
        await requestJson(`/api/admin/stream-apps/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        });
        backendSaved = true;
      } catch (err) {
        backendErr = err;
      }
    }

    if (!firestoreSaved && !backendSaved) {
      throw backendErr ?? firestoreErr ?? new Error('OTT platform delete nahi ho saka.');
    }

    markCatalogDirty();
    latestBootstrapAt = 0;
    await purgeEdgeCatalogCache(true);
    notifyTabsOfChange();

    const cloudSynced = firestoreSaved && bundleSynced;
    const cloudError = cloudSynced ? undefined : formatCloudSyncError(firestoreErr);
    return {
      streamApps: currentStreamApps.filter((s) => s.id !== id),
      cloudSynced,
      cloudError,
    };
  },

  async saveSiteConfig(
    headerTitle: string,
    socialLinks: Record<SocialPlatform, string>,
    telegramSubscribers: string,
  ): Promise<{
    headerTitle: string;
    socialLinks: Record<SocialPlatform, string>;
    telegramSubscribers: string;
    telegramStats?: TelegramStats;
    cloudSynced: boolean;
    cloudError?: string;
  }> {
    let firestoreSaved = false;
    let bundleSynced = false;
    let firestoreErr: unknown = null;
    try {
      const fsRes = await saveFirestoreSiteConfig(headerTitle, socialLinks, telegramSubscribers);
      firestoreSaved = true;
      bundleSynced = fsRes.bundleSynced;
      if (!fsRes.bundleSynced && fsRes.bundleError) {
        firestoreErr = fsRes.bundleError;
      }
    } catch (err) {
      if (!isTransientFirestoreError(err)) {
        throw err;
      }
      firestoreErr = err;
    }

    let tgStats: TelegramStats | undefined;
    let backendSaved = false;
    let backendErr: unknown = null;
    if (adminBearerToken || firebaseAuth.currentUser) {
      try {
        await requestJson('/api/admin/branding', {
          method: 'PUT',
          body: JSON.stringify({ header_title: headerTitle }),
        });
        const res = await requestJson<{ telegramStats?: TelegramStats }>('/api/admin/social-links', {
          method: 'PUT',
          body: JSON.stringify({ links: socialLinks, telegramSubscribers }),
        });
        tgStats = res?.telegramStats;
        backendSaved = true;
      } catch (err) {
        backendErr = err;
      }
    }

    if (!firestoreSaved && !backendSaved) {
      throw backendErr ?? firestoreErr ?? new Error('Settings save nahi ho sakin.');
    }

    markCatalogDirty();
    latestBootstrapAt = 0;
    await purgeEdgeCatalogCache(true);
    notifyTabsOfChange();

    const cloudSynced = firestoreSaved && bundleSynced;
    const cloudError = cloudSynced ? undefined : formatCloudSyncError(firestoreErr);
    return {
      headerTitle,
      socialLinks,
      telegramSubscribers,
      telegramStats: tgStats,
      cloudSynced,
      cloudError,
    };
  },

  async getTelegramStats(): Promise<{ telegramStats: TelegramStats }> {
    return requestJson<{ telegramStats: TelegramStats }>('/api/public/telegram-stats', {
      cache: 'no-cache',
    });
  },

  async uploadSliderPhotos(
    items: Array<{ image_data: string }>,
    currentPhotos: SliderPhoto[],
  ): Promise<{ sliderPhotos: SliderPhoto[]; cloudSynced: boolean; cloudError?: string }> {
    const maxSort = currentPhotos.reduce((m, s) => Math.max(m, s.sort_order), 0);
    const created: SliderPhoto[] = items.map((item, i) => ({
      id: crypto.randomUUID(),
      image_data: item.image_data,
      sort_order: maxSort + i + 1,
      created_at: new Date().toISOString(),
    }));

    let firestoreSaved = false;
    let bundleSynced = false;
    let firestoreErr: unknown = null;
    try {
      let lastRes: { bundleSynced: boolean; bundleError?: string } = { bundleSynced: true };
      for (let i = 0; i < created.length; i++) {
        lastRes = await saveFirestoreSlider(created[i], i < created.length - 1);
      }
      firestoreSaved = true;
      bundleSynced = lastRes.bundleSynced;
      if (!lastRes.bundleSynced && lastRes.bundleError) {
        firestoreErr = lastRes.bundleError;
      }
    } catch (err) {
      if (!isTransientFirestoreError(err)) {
        throw err;
      }
      firestoreErr = err;
    }

    let backendSaved = false;
    let backendErr: unknown = null;
    let nextPhotos = [...currentPhotos, ...created].sort((a, b) => a.sort_order - b.sort_order);
    if (adminBearerToken || firebaseAuth.currentUser) {
      try {
        const res = await requestJson<{ sliderPhotos?: SliderPhoto[] }>('/api/admin/slider', {
          method: 'POST',
          body: JSON.stringify({ items: created }),
        });
        if (Array.isArray(res?.sliderPhotos) && res.sliderPhotos.length > 0 && !firestoreSaved) {
          nextPhotos = res.sliderPhotos;
        }
        backendSaved = true;
      } catch (err) {
        backendErr = err;
      }
    }

    if (!firestoreSaved && !backendSaved) {
      throw backendErr ?? firestoreErr ?? new Error('Slider photos upload nahi ho sake.');
    }

    markCatalogDirty();
    latestBootstrapAt = 0;
    await purgeEdgeCatalogCache(true);
    notifyTabsOfChange();

    const cloudSynced = firestoreSaved && bundleSynced;
    const cloudError = cloudSynced ? undefined : formatCloudSyncError(firestoreErr);
    return { sliderPhotos: nextPhotos, cloudSynced, cloudError };
  },

  async replaceSliderPhoto(
    id: string,
    image_data: string,
    currentPhotos: SliderPhoto[],
  ): Promise<{ sliderPhotos: SliderPhoto[]; cloudSynced: boolean; cloudError?: string }> {
    const target = currentPhotos.find((p) => p.id === id);
    if (!target) return { sliderPhotos: currentPhotos, cloudSynced: true };
    const nextSlide: SliderPhoto = { ...target, image_data };

    let firestoreSaved = false;
    let bundleSynced = false;
    let firestoreErr: unknown = null;
    try {
      const fsRes = await saveFirestoreSlider(nextSlide);
      firestoreSaved = true;
      bundleSynced = fsRes.bundleSynced;
      if (!fsRes.bundleSynced && fsRes.bundleError) {
        firestoreErr = fsRes.bundleError;
      }
    } catch (err) {
      if (!isTransientFirestoreError(err)) {
        throw err;
      }
      firestoreErr = err;
    }

    let backendSaved = false;
    let backendErr: unknown = null;
    if (adminBearerToken || firebaseAuth.currentUser) {
      try {
        await requestJson(`/api/admin/slider/${encodeURIComponent(id)}`, {
          method: 'PUT',
          body: JSON.stringify({ image_data }),
        });
        backendSaved = true;
      } catch (err) {
        backendErr = err;
      }
    }

    if (!firestoreSaved && !backendSaved) {
      throw backendErr ?? firestoreErr ?? new Error('Slider photo replace nahi ho saka.');
    }

    markCatalogDirty();
    latestBootstrapAt = 0;
    await purgeEdgeCatalogCache(true);
    notifyTabsOfChange();

    const cloudSynced = firestoreSaved && bundleSynced;
    const cloudError = cloudSynced ? undefined : formatCloudSyncError(firestoreErr);
    return {
      sliderPhotos: currentPhotos.map((p) => (p.id === id ? nextSlide : p)),
      cloudSynced,
      cloudError,
    };
  },

  async reorderSliderPhoto(
    id: string,
    direction: -1 | 1,
    currentPhotos: SliderPhoto[],
  ): Promise<{ sliderPhotos: SliderPhoto[]; cloudSynced: boolean; cloudError?: string }> {
    const sorted = [...currentPhotos].sort((a, b) => a.sort_order - b.sort_order);
    const idx = sorted.findIndex((s) => s.id === id);
    const target = idx + (direction === -1 ? -1 : 1);
    if (idx < 0 || target < 0 || target >= sorted.length) {
      return { sliderPhotos: sorted, cloudSynced: true };
    }
    const [moved] = sorted.splice(idx, 1);
    sorted.splice(target, 0, moved);
    const updated = sorted.map((s, i) => ({ ...s, sort_order: i + 1 }));

    let firestoreSaved = false;
    let bundleSynced = false;
    let firestoreErr: unknown = null;
    try {
      for (let i = 0; i < updated.length; i++) {
        await saveFirestoreSlider(updated[i], true);
      }
      const bundleRes = await syncPublicCatalogBundle(false);
      firestoreSaved = true;
      bundleSynced = bundleRes.ok;
      if (!bundleRes.ok && bundleRes.error) {
        firestoreErr = bundleRes.error;
      }
    } catch (err) {
      if (!isTransientFirestoreError(err)) {
        throw err;
      }
      firestoreErr = err;
    }

    let backendSaved = false;
    let backendErr: unknown = null;
    if (adminBearerToken || firebaseAuth.currentUser) {
      try {
        await requestJson('/api/admin/slider/reorder', {
          method: 'POST',
          body: JSON.stringify({ id, direction }),
        });
        backendSaved = true;
      } catch (err) {
        backendErr = err;
      }
    }

    if (!firestoreSaved && !backendSaved) {
      throw backendErr ?? firestoreErr ?? new Error('Slider reorder nahi ho saka.');
    }

    markCatalogDirty();
    latestBootstrapAt = 0;
    await purgeEdgeCatalogCache(true);
    notifyTabsOfChange();

    const cloudSynced = firestoreSaved && bundleSynced;
    const cloudError = cloudSynced ? undefined : formatCloudSyncError(firestoreErr);
    return { sliderPhotos: updated, cloudSynced, cloudError };
  },

  async deleteSliderPhoto(
    id: string,
    currentPhotos: SliderPhoto[],
  ): Promise<{ sliderPhotos: SliderPhoto[]; cloudSynced: boolean; cloudError?: string }> {
    let firestoreSaved = false;
    let bundleSynced = false;
    let firestoreErr: unknown = null;
    try {
      const fsRes = await deleteFirestoreSlider(id);
      firestoreSaved = true;
      bundleSynced = fsRes.bundleSynced;
      if (!fsRes.bundleSynced && fsRes.bundleError) {
        firestoreErr = fsRes.bundleError;
      }
    } catch (err) {
      if (!isTransientFirestoreError(err)) {
        throw err;
      }
      firestoreErr = err;
    }

    let backendSaved = false;
    let backendErr: unknown = null;
    if (adminBearerToken || firebaseAuth.currentUser) {
      try {
        await requestJson(`/api/admin/slider/${encodeURIComponent(id)}`, {
          method: 'DELETE',
        });
        backendSaved = true;
      } catch (err) {
        backendErr = err;
      }
    }

    if (!firestoreSaved && !backendSaved) {
      throw backendErr ?? firestoreErr ?? new Error('Slider photo delete nahi ho saka.');
    }

    markCatalogDirty();
    latestBootstrapAt = 0;
    await purgeEdgeCatalogCache(true);
    notifyTabsOfChange();

    const cloudSynced = firestoreSaved && bundleSynced;
    const cloudError = cloudSynced ? undefined : formatCloudSyncError(firestoreErr);
    return {
      sliderPhotos: currentPhotos.filter((s) => s.id !== id),
      cloudSynced,
      cloudError,
    };
  },
};

function notifyTabsOfChange(): void {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel('gb-study-live-sync');
      ch.postMessage({ updatedAt: Date.now() });
      ch.close();
    }
  } catch {
    // ignore BroadcastChannel errors
  }
}

export function subscribeLiveUpdates(onChange: () => void): () => void {
  let lastFocusSyncAt = Date.now();
  const onFocus = () => {
    if (document.hidden) return;
    const now = Date.now();
    if (now - lastFocusSyncAt < MIN_FOCUS_RESYNC_MS) return;
    lastFocusSyncAt = now;
    onChange();
  };
  window.addEventListener('focus', onFocus);
  document.addEventListener('visibilitychange', onFocus);

  let es: EventSource | null = null;
  try {
    if (typeof EventSource !== 'undefined') {
      es = new EventSource('/api/public/events');
      es.addEventListener('update', () => onChange());
      es.addEventListener('edge', () => {
        es?.close();
        es = null;
      });
    }
  } catch {
    es = null;
  }

  let ch: BroadcastChannel | null = null;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      ch = new BroadcastChannel('gb-study-live-sync');
      ch.onmessage = () => onChange();
    }
  } catch {
    ch = null;
  }

  return () => {
    window.removeEventListener('focus', onFocus);
    document.removeEventListener('visibilitychange', onFocus);
    es?.close();
    ch?.close();
  };
}
