import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  firebaseAuth,
  firestoreDb,
  handleFirestoreError,
  OperationType,
} from './firebase';
import type {
  AdminMessage,
  AppItem,
  SliderPhoto,
  SocialLinksMap,
  SocialPlatform,
  StreamPlatformItem,
} from './types';
import { resolveUpgradedAppLogo } from './appOpen';

export const PRIMARY_ADMIN_EMAILS = new Set([
  'pwgb98936@gmail.com',
  'sarvottamyadav789@gmail.com',
]);

export interface FirestoreSiteConfig {
  headerTitle: string;
  socialLinks: SocialLinksMap;
  telegramSubscribers: string;
}

export interface FirestoreCatalogSnapshot {
  version?: number;
  apps: AppItem[];
  streamApps: StreamPlatformItem[];
  sliders: SliderPhoto[];
  messages: AdminMessage[];
  config: FirestoreSiteConfig | null;
}

function clampString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function clampOptionalString(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLen) : null;
}

function isValidFirestoreId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}

function normalizeDocToApp(raw: Record<string, unknown>, docId: string): AppItem {
  const id = typeof raw.id === 'string' && raw.id ? raw.id : docId;
  return {
    id,
    name: typeof raw.name === 'string' ? raw.name : 'Study App',
    label: typeof raw.label === 'string' ? raw.label : '',
    description: typeof raw.description === 'string' ? raw.description : '',
    logo_url: resolveUpgradedAppLogo(
      id,
      typeof raw.logo_url === 'string' && raw.logo_url ? raw.logo_url : null,
    ),
    app_url: typeof raw.app_url === 'string' && raw.app_url ? raw.app_url : null,
    app_url_2: typeof raw.app_url_2 === 'string' && raw.app_url_2 ? raw.app_url_2 : null,
    app_url_3: typeof raw.app_url_3 === 'string' && raw.app_url_3 ? raw.app_url_3 : null,
    app_url_4: typeof raw.app_url_4 === 'string' && raw.app_url_4 ? raw.app_url_4 : null,
    tone: typeof raw.tone === 'string' && raw.tone ? raw.tone : 'app-card-amber',
    ring_color: typeof raw.ring_color === 'string' && raw.ring_color ? raw.ring_color : null,
    open_in_new_tab: Boolean(raw.open_in_new_tab),
    sort_order: typeof raw.sort_order === 'number' ? raw.sort_order : 0,
    vip_text: typeof raw.vip_text === 'string' && raw.vip_text ? raw.vip_text : 'VIP',
    open_text: typeof raw.open_text === 'string' && raw.open_text ? raw.open_text : 'OPEN THIS APP',
    is_active: raw.is_active !== false,
    created_at:
      typeof raw.created_at === 'string' && raw.created_at
        ? raw.created_at
        : new Date().toISOString(),
  };
}

function normalizeDocToSlider(raw: Record<string, unknown>, docId: string): SliderPhoto {
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : docId,
    image_data: typeof raw.image_data === 'string' ? raw.image_data : '',
    sort_order: typeof raw.sort_order === 'number' ? raw.sort_order : 0,
    created_at:
      typeof raw.created_at === 'string' && raw.created_at
        ? raw.created_at
        : new Date().toISOString(),
  };
}

function normalizeDocToStreamApp(
  raw: Record<string, unknown>,
  docId: string,
): StreamPlatformItem {
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : docId,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : 'OTT Platform',
    category:
      typeof raw.category === 'string' && raw.category.trim()
        ? raw.category.trim().toUpperCase()
        : 'STREAMING',
    description: typeof raw.description === 'string' ? raw.description : '',
    icon_url: typeof raw.icon_url === 'string' && raw.icon_url ? raw.icon_url : null,
    platform_url: typeof raw.platform_url === 'string' && raw.platform_url ? raw.platform_url : null,
    sort_order: typeof raw.sort_order === 'number' ? raw.sort_order : 0,
    is_active: raw.is_active !== false,
    created_at:
      typeof raw.created_at === 'string' && raw.created_at
        ? raw.created_at
        : new Date().toISOString(),
  };
}

function sortApps(list: AppItem[]): AppItem[] {
  return [...list].sort((a, b) => a.sort_order - b.sort_order);
}

function sortStreamApps(list: StreamPlatformItem[]): StreamPlatformItem[] {
  return [...list].sort((a, b) => a.sort_order - b.sort_order);
}

const PW_MAIN_APP_ID = 'dc17d565-e07c-4aaa-aef7-2b8c198190dd';

function needsIndividualAppLogoHydration(appId: string, rawLogoUrl: unknown): boolean {
  if (typeof rawLogoUrl !== 'string') return true;
  const trimmed = rawLogoUrl.trim();
  if (!trimmed || trimmed === '__fs_doc__') return true;
  if (trimmed === '/logos/physics-w-logo.jpg' && appId !== PW_MAIN_APP_ID) return true;
  return false;
}

async function hydrateRawAppsLogosFromDocs(
  rawApps: Record<string, unknown>[],
  cachedApps: AppItem[] = [],
): Promise<Record<string, unknown>[]> {
  const cachedLogoMap = new Map<string, string>();
  for (const app of cachedApps) {
    if (app.id && app.logo_url && app.logo_url !== '__fs_doc__') {
      cachedLogoMap.set(app.id, app.logo_url);
    }
  }

  const next = [...rawApps];
  const candidates: Array<{ idx: number; id: string; rawLogo: unknown }> = [];

  for (let idx = 0; idx < rawApps.length; idx++) {
    const item = rawApps[idx];
    const id = typeof item?.id === 'string' && item.id ? item.id : `app-${idx}`;
    const rawLogo = item?.logo_url;
    const upgraded = resolveUpgradedAppLogo(
      id,
      typeof rawLogo === 'string' && rawLogo !== '__fs_doc__' ? rawLogo : null,
    );
    if (upgraded && !needsIndividualAppLogoHydration(id, upgraded)) {
      next[idx] = { ...next[idx], logo_url: upgraded };
      continue;
    }
    const fromCache = cachedLogoMap.get(id);
    if (fromCache && !needsIndividualAppLogoHydration(id, fromCache)) {
      next[idx] = { ...next[idx], logo_url: fromCache };
      continue;
    }
    if (isValidFirestoreId(id) && needsIndividualAppLogoHydration(id, rawLogo)) {
      candidates.push({ idx, id, rawLogo });
    }
  }

  if (candidates.length === 0) return next;

  await Promise.allSettled(
    candidates.map(async (entry) => {
      try {
        const snap = await getDoc(doc(firestoreDb, 'apps', entry.id));
        if (!snap.exists()) return;
        const data = snap.data() as Record<string, unknown>;
        if (typeof data.logo_url === 'string' && data.logo_url.trim()) {
          next[entry.idx] = { ...next[entry.idx], logo_url: data.logo_url.trim() };
        }
      } catch {
        // non-fatal per-doc hydration fallback
      }
    }),
  );
  return next;
}

export function isCurrentUserPrimaryAdmin(): boolean {
  const user = firebaseAuth.currentUser;
  const email = user?.email?.trim().toLowerCase() || '';
  return Boolean(user && user.emailVerified && PRIMARY_ADMIN_EMAILS.has(email));
}

export async function checkCurrentUserAdminAccess(): Promise<boolean> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified) return false;
  if (isCurrentUserPrimaryAdmin()) return true;
  if (!isValidFirestoreId(user.uid)) return false;
  try {
    const snap = await getDoc(doc(firestoreDb, 'admins', user.uid));
    return snap.exists();
  } catch {
    return false;
  }
}

export function isTransientFirestoreError(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code).toLowerCase()
      : '';
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    code === 'unavailable' ||
    code === 'resource-exhausted' ||
    msg.includes('unavailable') ||
    msg.includes('offline') ||
    msg.includes('quota') ||
    msg.includes('resource-exhausted')
  );
}

export async function fetchFirestorePublicCatalog(
  cachedApps: AppItem[] = [],
): Promise<FirestoreCatalogSnapshot> {
  try {
    const bundleSnap = await getDoc(doc(firestoreDb, 'public', 'catalog'));
    if (bundleSnap.exists()) {
      const raw = bundleSnap.data() as Record<string, unknown>;
      const rawApps =
        typeof raw.appsJson === 'string' ? (JSON.parse(raw.appsJson) as Record<string, unknown>[]) : [];
      const hydratedRawApps = Array.isArray(rawApps)
        ? await hydrateRawAppsLogosFromDocs(rawApps, cachedApps)
        : [];
      const rawStreamApps =
        typeof raw.streamAppsJson === 'string'
          ? (JSON.parse(raw.streamAppsJson) as Record<string, unknown>[])
          : [];
      const rawSliders =
        typeof raw.slidersJson === 'string'
          ? (JSON.parse(raw.slidersJson) as Record<string, unknown>[])
          : [];

      const apps = sortApps(
        hydratedRawApps.map((item, idx) => normalizeDocToApp(item, String(item?.id || `app-${idx}`))),
      );
      const streamApps = sortStreamApps(
        Array.isArray(rawStreamApps)
          ? rawStreamApps.map((item, idx) =>
              normalizeDocToStreamApp(item, String(item?.id || `stream-${idx}`)),
            )
          : [],
      );
      const sliders = Array.isArray(rawSliders)
        ? rawSliders
            .map((item, idx) => normalizeDocToSlider(item, String(item?.id || `slide-${idx}`)))
            .sort((a, b) => a.sort_order - b.sort_order)
        : [];

      if (apps.length > 0) {
        return {
          version: typeof raw.version === 'number' ? raw.version : 0,
          apps,
          streamApps,
          sliders,
          messages: [],
          config: {
            headerTitle: clampString(raw.headerTitle, 64) || '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘',
            telegramSubscribers: clampString(raw.telegramSubscribers, 32),
            socialLinks: {
              telegram: clampString(raw.telegram, 2048),
              youtube: clampString(raw.youtube, 2048),
              whatsapp: clampString(raw.whatsapp, 2048),
              instagram: clampString(raw.instagram, 2048),
              apk: clampString(raw.apk, 2048),
            },
          },
        };
      }
    }
  } catch (err) {
    if (isTransientFirestoreError(err)) {
      throw err;
    }
    // Fallback to direct collection reads below if bundle unavailable or not yet initialized
  }

  let apps: AppItem[] = [];
  let streamApps: StreamPlatformItem[] = [];
  let sliders: SliderPhoto[] = [];
  let config: FirestoreSiteConfig | null = null;

  try {
    const appsSnap = await getDocs(
      query(collection(firestoreDb, 'apps'), where('is_active', '==', true), limit(100)),
    );
    apps = sortApps(
      appsSnap.docs.map((d) => normalizeDocToApp(d.data() as Record<string, unknown>, d.id)),
    );
  } catch (err) {
    if (isTransientFirestoreError(err)) throw err;
    handleFirestoreError(err, OperationType.LIST, 'apps');
  }

  try {
    const streamSnap = await getDocs(
      query(collection(firestoreDb, 'stream_apps'), where('is_active', '==', true), limit(100)),
    );
    streamApps = sortStreamApps(
      streamSnap.docs.map((d) =>
        normalizeDocToStreamApp(d.data() as Record<string, unknown>, d.id),
      ),
    );
  } catch {
    // Non-fatal if stream_apps has no documents yet
  }

  try {
    const cfgSnap = await getDoc(doc(firestoreDb, 'config', 'site'));
    if (cfgSnap.exists()) {
      const data = cfgSnap.data() as Record<string, unknown>;
      config = {
        headerTitle: clampString(data.headerTitle, 64) || '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘',
        telegramSubscribers: clampString(data.telegramSubscribers, 32),
        socialLinks: {
          telegram: clampString(data.telegram, 2048),
          youtube: clampString(data.youtube, 2048),
          whatsapp: clampString(data.whatsapp, 2048),
          instagram: clampString(data.instagram, 2048),
          apk: clampString(data.apk, 2048),
        },
      };
    }
  } catch (err) {
    if (isTransientFirestoreError(err)) throw err;
    handleFirestoreError(err, OperationType.GET, 'config/site');
  }

  try {
    const slidersSnap = await getDocs(
      query(collection(firestoreDb, 'sliders'), where('sort_order', '>=', 0), limit(30)),
    );
    sliders = [...slidersSnap.docs]
      .map((d) => normalizeDocToSlider(d.data() as Record<string, unknown>, d.id))
      .sort((a, b) => a.sort_order - b.sort_order);
  } catch (err) {
    if (isTransientFirestoreError(err)) throw err;
    handleFirestoreError(err, OperationType.LIST, 'sliders');
  }

  return { version: 0, apps, streamApps, sliders, messages: [], config };
}

let cachedAdminSnapshot: FirestoreCatalogSnapshot | null = null;

export function seedAdminSnapshotFromWorkspace(snapshot: FirestoreCatalogSnapshot): void {
  if (!Array.isArray(snapshot.apps) || snapshot.apps.length === 0) return;
  cachedAdminSnapshot = {
    version: snapshot.version,
    apps: sortApps(snapshot.apps),
    streamApps: sortStreamApps(snapshot.streamApps ?? []),
    sliders: [...(snapshot.sliders ?? [])].sort((a, b) => a.sort_order - b.sort_order),
    messages: [],
    config: snapshot.config ?? null,
  };
}

function isNotFoundFirestoreError(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code).toLowerCase()
      : '';
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return code === 'not-found' || msg.includes('no document to update') || msg.includes('not_found');
}

export async function fetchFirestoreAdminCatalog(): Promise<{
  apps: AppItem[];
  streamApps: StreamPlatformItem[];
  sliders: SliderPhoto[];
  messages: AdminMessage[];
  config: FirestoreSiteConfig | null;
}> {
  const isAdmin = await checkCurrentUserAdminAccess();
  if (!isAdmin) {
    throw new Error('Admin permission required.');
  }

  let apps: AppItem[] = [];
  let streamApps: StreamPlatformItem[] = [];
  let sliders: SliderPhoto[] = [];
  let config: FirestoreSiteConfig | null = null;

  try {
    const appsSnap = await getDocs(query(collection(firestoreDb, 'apps'), limit(100)));
    apps = sortApps(
      appsSnap.docs.map((d) => normalizeDocToApp(d.data() as Record<string, unknown>, d.id)),
    );
  } catch (err) {
    if (isTransientFirestoreError(err)) throw err;
    handleFirestoreError(err, OperationType.LIST, 'apps');
  }

  try {
    const streamSnap = await getDocs(query(collection(firestoreDb, 'stream_apps'), limit(100)));
    streamApps = sortStreamApps(
      streamSnap.docs.map((d) =>
        normalizeDocToStreamApp(d.data() as Record<string, unknown>, d.id),
      ),
    );
  } catch (err) {
    if (isTransientFirestoreError(err)) throw err;
    handleFirestoreError(err, OperationType.LIST, 'stream_apps');
  }

  try {
    const cfgSnap = await getDoc(doc(firestoreDb, 'config', 'site'));
    if (cfgSnap.exists()) {
      const data = cfgSnap.data() as Record<string, unknown>;
      config = {
        headerTitle: clampString(data.headerTitle, 64) || '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘',
        telegramSubscribers: clampString(data.telegramSubscribers, 32),
        socialLinks: {
          telegram: clampString(data.telegram, 2048),
          youtube: clampString(data.youtube, 2048),
          whatsapp: clampString(data.whatsapp, 2048),
          instagram: clampString(data.instagram, 2048),
          apk: clampString(data.apk, 2048),
        },
      };
    }
  } catch (err) {
    if (isTransientFirestoreError(err)) throw err;
    handleFirestoreError(err, OperationType.GET, 'config/site');
  }

  try {
    const slidersSnap = await getDocs(query(collection(firestoreDb, 'sliders'), limit(30)));
    sliders = [...slidersSnap.docs]
      .map((d) => normalizeDocToSlider(d.data() as Record<string, unknown>, d.id))
      .sort((a, b) => a.sort_order - b.sort_order);
  } catch (err) {
    if (isTransientFirestoreError(err)) throw err;
    handleFirestoreError(err, OperationType.LIST, 'sliders');
  }

  cachedAdminSnapshot = { apps, streamApps, sliders, messages: [], config };

  return { apps, streamApps, sliders, messages: [], config };
}

export async function fetchFirestoreAppById(id: string): Promise<AppItem | null> {
  if (!isValidFirestoreId(id)) return null;
  const path = `apps/${id}`;
  try {
    const snap = await getDoc(doc(firestoreDb, 'apps', id));
    if (!snap.exists()) return null;
    return normalizeDocToApp(snap.data() as Record<string, unknown>, snap.id);
  } catch (err) {
    if (isTransientFirestoreError(err)) return null;
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export function subscribeFirestorePublicCatalog(onChange: () => void): Unsubscribe {
  const unsubApps = onSnapshot(
    query(collection(firestoreDb, 'apps'), where('is_active', '==', true), limit(100)),
    () => onChange(),
    (error) => {
      if (isTransientFirestoreError(error)) return;
      handleFirestoreError(error, OperationType.LIST, 'apps');
    },
  );
  const unsubConfig = onSnapshot(
    doc(firestoreDb, 'config', 'site'),
    () => onChange(),
    (error) => {
      if (isTransientFirestoreError(error)) return;
      handleFirestoreError(error, OperationType.GET, 'config/site');
    },
  );

  return () => {
    unsubApps();
    unsubConfig();
  };
}

function buildAppWritePayload(app: AppItem, uid: string) {
  const safeLogo =
    app.logo_url && app.logo_url.length <= 590_000
      ? app.logo_url
      : null;

  return {
    id: clampString(app.id, 128),
    name: clampString(app.name, 120) || 'Study App',
    label: clampString(app.label, 80),
    description: clampString(app.description, 300),
    logo_url: safeLogo,
    app_url: clampOptionalString(app.app_url, 2048),
    app_url_2: clampOptionalString(app.app_url_2, 2048),
    app_url_3: clampOptionalString(app.app_url_3, 2048),
    app_url_4: clampOptionalString(app.app_url_4, 2048),
    tone: clampString(app.tone, 64) || 'app-card-amber',
    ring_color: clampOptionalString(app.ring_color, 64),
    open_in_new_tab: Boolean(app.open_in_new_tab),
    sort_order: Math.max(0, Math.min(10000, Number(app.sort_order) || 0)),
    vip_text: clampString(app.vip_text, 32) || 'VIP',
    open_text: clampString(app.open_text, 64) || 'OPEN THIS APP',
    is_active: Boolean(app.is_active),
    created_at: clampString(app.created_at, 64) || new Date().toISOString(),
    updatedAt: serverTimestamp(),
    updatedBy: uid,
  };
}

async function writePublicCatalogBundle(
  apps: AppItem[],
  config: FirestoreSiteConfig | null,
  _messages: AdminMessage[],
  sliders: SliderPhoto[],
  streamApps: StreamPlatformItem[] = [],
): Promise<void> {
  const uid = firebaseAuth.currentUser?.uid;
  if (!uid || apps.length === 0) return;

  const compactApps = apps.slice(0, 100).map((a) => {
    const cleanLogo = resolveUpgradedAppLogo(a.id, a.logo_url);
    return {
      ...a,
      logo_url: cleanLogo && cleanLogo.length <= 160_000 ? cleanLogo : '__fs_doc__',
    };
  });
  let appsJson = JSON.stringify(compactApps);
  if (appsJson.length > 740_000) {
    appsJson = JSON.stringify(
      compactApps.map((a) => ({
        ...a,
        logo_url: a.logo_url && a.logo_url.length <= 24_000 ? a.logo_url : '__fs_doc__',
      })),
    );
  }
  if (appsJson.length > 740_000) {
    appsJson = JSON.stringify(
      compactApps.map((a) => ({
        ...a,
        logo_url:
          a.logo_url && a.logo_url.startsWith('data:')
            ? '__fs_doc__'
            : a.logo_url,
      })),
    );
  }

  const compactStreamApps = streamApps.slice(0, 100).map((s) => ({
    ...s,
    icon_url: s.icon_url && s.icon_url.length <= 120_000 ? s.icon_url : null,
  }));
  let streamAppsJson = JSON.stringify(compactStreamApps);
  if (streamAppsJson.length > 340_000) {
    streamAppsJson = JSON.stringify(
      compactStreamApps.map((s) => ({
        ...s,
        icon_url: s.icon_url && s.icon_url.length <= 24_000 ? s.icon_url : null,
      })),
    );
  }

  const messagesJson = '[]';

  let slidersJson = JSON.stringify(sliders.slice(0, 15));
  if (
    slidersJson.length > 450_000 ||
    appsJson.length + messagesJson.length + slidersJson.length + streamAppsJson.length > 820_000
  ) {
    slidersJson = '[]';
  }

  const ref = doc(firestoreDb, 'public', 'catalog');
  await setDoc(ref, {
    version: Date.now(),
    headerTitle: clampString(config?.headerTitle, 64) || '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘',
    telegram: clampString(config?.socialLinks.telegram, 2048),
    youtube: clampString(config?.socialLinks.youtube, 2048),
    whatsapp: clampString(config?.socialLinks.whatsapp, 2048),
    instagram: clampString(config?.socialLinks.instagram, 2048),
    apk: clampString(config?.socialLinks.apk, 2048),
    telegramSubscribers: clampString(config?.telegramSubscribers, 32),
    appsJson,
    streamAppsJson,
    messagesJson,
    slidersJson,
    updatedAt: serverTimestamp(),
    updatedBy: uid,
  });
}

export async function syncPublicCatalogBundle(
  throwOnError = false,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const catalog = cachedAdminSnapshot ?? (await fetchFirestoreAdminCatalog());
    await writePublicCatalogBundle(
      catalog.apps,
      catalog.config,
      catalog.messages,
      catalog.sliders,
      catalog.streamApps,
    );
    return { ok: true };
  } catch (err) {
    console.warn('Public catalog bundle sync skipped:', err);
    if (throwOnError) {
      throw err;
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function forceSyncAllToFirestore(
  snapshot: FirestoreCatalogSnapshot,
): Promise<void> {
  const uid = firebaseAuth.currentUser?.uid;
  if (!uid) throw new Error('Google Admin sign in required.');
  seedAdminSnapshotFromWorkspace(snapshot);
  await writePublicCatalogBundle(
    snapshot.apps,
    snapshot.config,
    snapshot.messages,
    snapshot.sliders,
    snapshot.streamApps,
  );
  if (snapshot.config) {
    const cfgRef = doc(firestoreDb, 'config', 'site');
    await setDoc(cfgRef, {
      headerTitle: clampString(snapshot.config.headerTitle, 64) || '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘',
      telegram: clampString(snapshot.config.socialLinks.telegram, 2048),
      youtube: clampString(snapshot.config.socialLinks.youtube, 2048),
      whatsapp: clampString(snapshot.config.socialLinks.whatsapp, 2048),
      instagram: clampString(snapshot.config.socialLinks.instagram, 2048),
      apk: clampString(snapshot.config.socialLinks.apk, 2048),
      telegramSubscribers: clampString(snapshot.config.telegramSubscribers, 32),
      updatedAt: serverTimestamp(),
      updatedBy: uid,
    });
  }
}

export async function saveFirestoreApp(
  app: AppItem,
  isCreate: boolean,
  skipBundleSync = false,
): Promise<{ bundleSynced: boolean; bundleError?: string }> {
  const uid = firebaseAuth.currentUser?.uid;
  if (!uid) throw new Error('Google Admin sign in required.');
  if (!isValidFirestoreId(app.id)) throw new Error('Invalid platform ID.');

  const ref = doc(firestoreDb, 'apps', app.id);
  const full = buildAppWritePayload(app, uid);

  try {
    if (isCreate) {
      await setDoc(ref, full);
    } else {
      try {
        await updateDoc(ref, {
          name: full.name,
          label: full.label,
          description: full.description,
          logo_url: full.logo_url,
          app_url: full.app_url,
          app_url_2: full.app_url_2,
          app_url_3: full.app_url_3,
          app_url_4: full.app_url_4,
          tone: full.tone,
          ring_color: full.ring_color,
          open_in_new_tab: full.open_in_new_tab,
          sort_order: full.sort_order,
          vip_text: full.vip_text,
          open_text: full.open_text,
          is_active: full.is_active,
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        });
      } catch (updateErr) {
        if (isNotFoundFirestoreError(updateErr)) {
          await setDoc(ref, full);
        } else {
          throw updateErr;
        }
      }
    }
    if (cachedAdminSnapshot) {
      cachedAdminSnapshot = {
        ...cachedAdminSnapshot,
        apps: sortApps([
          ...cachedAdminSnapshot.apps.filter((a) => a.id !== app.id),
          app,
        ]),
      };
    }
    if (!skipBundleSync) {
      const bundleRes = await syncPublicCatalogBundle(false);
      return { bundleSynced: bundleRes.ok, bundleError: bundleRes.error };
    }
    return { bundleSynced: true };
  } catch (err) {
    if (isTransientFirestoreError(err)) throw err;
    handleFirestoreError(err, isCreate ? OperationType.CREATE : OperationType.UPDATE, `apps/${app.id}`);
  }
}

export async function saveFirestoreStreamApp(
  item: StreamPlatformItem,
  isCreate: boolean,
  skipBundleSync = false,
): Promise<{ bundleSynced: boolean; bundleError?: string }> {
  const uid = firebaseAuth.currentUser?.uid;
  if (!uid) throw new Error('Google Admin sign in required.');
  if (!isValidFirestoreId(item.id)) throw new Error('Invalid OTT platform ID.');

  const safeIcon =
    item.icon_url && item.icon_url.length <= 590_000 ? clampOptionalString(item.icon_url, 590_000) : null;

  const ref = doc(firestoreDb, 'stream_apps', item.id);
  const full = {
    id: clampString(item.id, 128),
    name: clampString(item.name, 120) || 'OTT Platform',
    category: clampString(item.category, 40).toUpperCase() || 'STREAMING',
    description: clampString(item.description, 300),
    icon_url: safeIcon,
    platform_url: clampOptionalString(item.platform_url, 2048),
    sort_order: Math.max(0, Math.min(10000, Number(item.sort_order) || 0)),
    is_active: Boolean(item.is_active),
    created_at: clampString(item.created_at, 64) || new Date().toISOString(),
    updatedAt: serverTimestamp(),
    updatedBy: uid,
  };

  try {
    if (isCreate) {
      await setDoc(ref, full);
    } else {
      try {
        await updateDoc(ref, {
          name: full.name,
          category: full.category,
          description: full.description,
          icon_url: full.icon_url,
          platform_url: full.platform_url,
          sort_order: full.sort_order,
          is_active: full.is_active,
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        });
      } catch (updateErr) {
        if (isNotFoundFirestoreError(updateErr)) {
          await setDoc(ref, full);
        } else {
          throw updateErr;
        }
      }
    }
    if (cachedAdminSnapshot) {
      cachedAdminSnapshot = {
        ...cachedAdminSnapshot,
        streamApps: sortStreamApps([
          ...cachedAdminSnapshot.streamApps.filter((s) => s.id !== item.id),
          item,
        ]),
      };
    }
    if (!skipBundleSync) {
      const bundleRes = await syncPublicCatalogBundle(false);
      return { bundleSynced: bundleRes.ok, bundleError: bundleRes.error };
    }
    return { bundleSynced: true };
  } catch (err) {
    if (isTransientFirestoreError(err)) throw err;
    handleFirestoreError(
      err,
      isCreate ? OperationType.CREATE : OperationType.UPDATE,
      `stream_apps/${item.id}`,
    );
  }
}

export async function deleteFirestoreStreamApp(
  id: string,
): Promise<{ bundleSynced: boolean; bundleError?: string }> {
  const uid = firebaseAuth.currentUser?.uid;
  if (!uid || !isValidFirestoreId(id)) return { bundleSynced: false };
  try {
    await deleteDoc(doc(firestoreDb, 'stream_apps', id));
    if (cachedAdminSnapshot) {
      cachedAdminSnapshot = {
        ...cachedAdminSnapshot,
        streamApps: cachedAdminSnapshot.streamApps.filter((s) => s.id !== id),
      };
    }
    const bundleRes = await syncPublicCatalogBundle(false);
    return { bundleSynced: bundleRes.ok, bundleError: bundleRes.error };
  } catch (err) {
    if (isTransientFirestoreError(err)) throw err;
    handleFirestoreError(err, OperationType.DELETE, `stream_apps/${id}`);
  }
}

export async function saveFirestoreSiteConfig(
  headerTitle: string,
  socialLinks: Record<SocialPlatform, string>,
  telegramSubscribers: string,
): Promise<{ bundleSynced: boolean; bundleError?: string }> {
  const uid = firebaseAuth.currentUser?.uid;
  if (!uid) throw new Error('Google Admin sign in required.');

  const ref = doc(firestoreDb, 'config', 'site');
  const payload = {
    headerTitle: clampString(headerTitle, 64) || '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘',
    telegram: clampString(socialLinks.telegram, 2048),
    youtube: clampString(socialLinks.youtube, 2048),
    whatsapp: clampString(socialLinks.whatsapp, 2048),
    instagram: clampString(socialLinks.instagram, 2048),
    apk: clampString(socialLinks.apk, 2048),
    telegramSubscribers: clampString(telegramSubscribers, 32),
    updatedAt: serverTimestamp(),
    updatedBy: uid,
  };

  try {
    try {
      await updateDoc(ref, payload);
    } catch (updateErr) {
      if (isNotFoundFirestoreError(updateErr)) {
        await setDoc(ref, payload);
      } else {
        throw updateErr;
      }
    }
    if (cachedAdminSnapshot) {
      cachedAdminSnapshot = {
        ...cachedAdminSnapshot,
        config: {
          headerTitle: payload.headerTitle,
          telegramSubscribers: payload.telegramSubscribers,
          socialLinks: {
            telegram: payload.telegram,
            youtube: payload.youtube,
            whatsapp: payload.whatsapp,
            instagram: payload.instagram,
            apk: payload.apk,
          },
        },
      };
    }
    const bundleRes = await syncPublicCatalogBundle(false);
    return { bundleSynced: bundleRes.ok, bundleError: bundleRes.error };
  } catch (err) {
    if (isTransientFirestoreError(err)) throw err;
    handleFirestoreError(err, OperationType.WRITE, 'config/site');
  }
}

export async function saveFirestoreSlider(
  slide: SliderPhoto,
  skipBundleSync = false,
): Promise<{ bundleSynced: boolean; bundleError?: string }> {
  const uid = firebaseAuth.currentUser?.uid;
  if (!uid) throw new Error('Google Admin sign in required.');
  if (!isValidFirestoreId(slide.id)) return { bundleSynced: false };
  if (!slide.image_data || slide.image_data.length > 740_000) return { bundleSynced: false };

  const ref = doc(firestoreDb, 'sliders', slide.id);
  try {
    try {
      await updateDoc(ref, {
        image_data: slide.image_data,
        sort_order: Math.max(0, Math.min(1000, slide.sort_order)),
        updatedAt: serverTimestamp(),
        updatedBy: uid,
      });
    } catch (updateErr) {
      if (isNotFoundFirestoreError(updateErr)) {
        await setDoc(ref, {
          id: slide.id,
          image_data: slide.image_data,
          sort_order: Math.max(0, Math.min(1000, slide.sort_order)),
          created_at: clampString(slide.created_at, 64) || new Date().toISOString(),
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        });
      } else {
        throw updateErr;
      }
    }
    if (cachedAdminSnapshot) {
      cachedAdminSnapshot = {
        ...cachedAdminSnapshot,
        sliders: [
          ...cachedAdminSnapshot.sliders.filter((s) => s.id !== slide.id),
          slide,
        ].sort((a, b) => a.sort_order - b.sort_order),
      };
    }
    if (!skipBundleSync) {
      const bundleRes = await syncPublicCatalogBundle(false);
      return { bundleSynced: bundleRes.ok, bundleError: bundleRes.error };
    }
    return { bundleSynced: true };
  } catch (err) {
    if (isTransientFirestoreError(err)) throw err;
    handleFirestoreError(err, OperationType.WRITE, `sliders/${slide.id}`);
  }
}

export async function deleteFirestoreSlider(
  id: string,
): Promise<{ bundleSynced: boolean; bundleError?: string }> {
  const uid = firebaseAuth.currentUser?.uid;
  if (!uid || !isValidFirestoreId(id)) return { bundleSynced: false };
  try {
    await deleteDoc(doc(firestoreDb, 'sliders', id));
    if (cachedAdminSnapshot) {
      cachedAdminSnapshot = {
        ...cachedAdminSnapshot,
        sliders: cachedAdminSnapshot.sliders.filter((s) => s.id !== id),
      };
    }
    const bundleRes = await syncPublicCatalogBundle(false);
    return { bundleSynced: bundleRes.ok, bundleError: bundleRes.error };
  } catch (err) {
    if (isTransientFirestoreError(err)) throw err;
    handleFirestoreError(err, OperationType.DELETE, `sliders/${id}`);
  }
}

const FIRESTORE_SEEDED_KEY = 'gb_fs_seeded_v1';

export async function seedInitialCatalogToFirestore(seed: {
  apps: AppItem[];
  sliders: SliderPhoto[];
  headerTitle: string;
  socialLinks: Record<SocialPlatform, string>;
  telegramSubscribers: string;
}): Promise<void> {
  const uid = firebaseAuth.currentUser?.uid;
  if (!uid) return;
  try {
    if (typeof window !== 'undefined' && window.localStorage.getItem(FIRESTORE_SEEDED_KEY) === '1') {
      return;
    }
  } catch {
    // ignore storage errors
  }

  const probe = await getDocs(query(collection(firestoreDb, 'apps'), limit(1)));
  if (!probe.empty) {
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(FIRESTORE_SEEDED_KEY, '1');
      }
    } catch {
      // ignore storage errors
    }
    return;
  }

  const items = seed.apps.slice(0, 10);
  for (let i = 0; i < items.length; i++) {
    await saveFirestoreApp(items[i], true, true);
  }
  await saveFirestoreSiteConfig(
    seed.headerTitle,
    seed.socialLinks,
    seed.telegramSubscribers,
  );
  for (const slide of seed.sliders.slice(0, 5)) {
    await saveFirestoreSlider(slide, true);
  }
  await syncPublicCatalogBundle(false);
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(FIRESTORE_SEEDED_KEY, '1');
    }
  } catch {
    // ignore storage errors
  }
}
