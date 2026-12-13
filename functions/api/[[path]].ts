import {
  buildUpstreamFrameTargetUrl,
  filterInboundFrameCookies,
  resolveAppFrameTarget,
  rewriteCssForFrame,
  rewriteFrameSetCookie,
  rewriteHtmlForFrame,
  rewriteJsForFrame,
  rewriteUpstreamRedirectLocation,
  shouldCopyFrameResponseHeader,
} from '../../src/lib/frameProxyRewriter';
import { resolveUpgradedAppLogo } from '../../src/lib/appOpen';
import firebaseConfig from '../../firebase-applet-config.json';

const PRIMARY_ADMIN_EMAILS = new Set([
  'pwgb98936@gmail.com',
  'sarvottamyadav789@gmail.com',
]);
const verifiedFirebaseAdminCache = new Map<string, { email: string; expiresAt: number }>();

interface KVLike {
  get(key: string, type?: 'text' | 'json'): Promise<any>;
  put(key: string, value: string): Promise<void>;
}

interface Env {
  GB_STUDY_KV?: KVLike;
  ADMIN_EMAIL?: string;
  ADMIN_PASSWORD?: string;
  SESSION_SECRET?: string;
  ASSETS?: { fetch(req: Request): Promise<Response> };
}

const cfWorkerBlockedApiOrigins = new Set<string>();

function isSafeForwardXHeader(name: string): boolean {
  const low = name.toLowerCase();
  if (!low.startsWith('x-')) return false;
  return (
    !low.startsWith('x-forwarded-') &&
    low !== 'x-real-ip' &&
    !low.startsWith('x-gb-shield') &&
    !low.startsWith('x-cf-') &&
    !low.startsWith('x-proxy') &&
    !low.startsWith('x-worker') &&
    !low.startsWith('x-cloud') &&
    !low.startsWith('x-goog-') &&
    !low.startsWith('x-vercel-') &&
    !low.startsWith('x-amzn-') &&
    low !== 'x-request-id' &&
    low !== 'x-requested-with'
  );
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function findHeaderTerminator(buf: Uint8Array): number {
  for (let i = 0; i <= buf.byteLength - 4; i++) {
    if (buf[i] === 13 && buf[i + 1] === 10 && buf[i + 2] === 13 && buf[i + 3] === 10) {
      return i;
    }
  }
  return -1;
}

function decodeHttpChunkedBody(raw: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [];
  let pos = 0;
  const dec = new TextDecoder('ascii');
  while (pos < raw.byteLength) {
    let lineEnd = -1;
    for (let i = pos; i <= raw.byteLength - 2; i++) {
      if (raw[i] === 13 && raw[i + 1] === 10) {
        lineEnd = i;
        break;
      }
    }
    if (lineEnd < 0) break;
    const sizeLine = dec.decode(raw.subarray(pos, lineEnd)).split(';')[0].trim();
    const chunkSize = parseInt(sizeLine, 16);
    if (!Number.isFinite(chunkSize) || chunkSize <= 0) break;
    const dataStart = lineEnd + 2;
    const dataEnd = Math.min(dataStart + chunkSize, raw.byteLength);
    parts.push(raw.subarray(dataStart, dataEnd));
    pos = dataEnd + 2; // skip trailing \r\n
  }
  return concatUint8Arrays(parts);
}

async function fetchViaCloudflareSocket(
  upstreamUrl: URL,
  method: string,
  forwardHeaders: Headers,
  bodyBuf?: ArrayBuffer,
): Promise<Response | null> {
  try {
    const socketsMod = (await import('cloudflare:sockets' as string)) as {
      connect?: (
        address: { hostname: string; port: number },
        options?: { secureTransport?: 'on' | 'off' | 'starttls'; allowHalfOpen?: boolean },
      ) => {
        readable: ReadableStream<Uint8Array>;
        writable: WritableStream<Uint8Array>;
        close: () => Promise<void>;
      };
    };
    if (typeof socketsMod?.connect !== 'function') return null;

    const isHttps = upstreamUrl.protocol === 'https:';
    const port = upstreamUrl.port ? Number(upstreamUrl.port) : isHttps ? 443 : 80;
    const socket = socketsMod.connect(
      { hostname: upstreamUrl.hostname, port },
      { secureTransport: isHttps ? 'on' : 'off', allowHalfOpen: false },
    );

    try {
      const reqPath = `${upstreamUrl.pathname || '/'}${upstreamUrl.search || ''}`;
      const headerLines: string[] = [
        `${method} ${reqPath} HTTP/1.1`,
        `Host: ${upstreamUrl.host}`,
        'Connection: close',
        'Accept-Encoding: identity',
      ];
      forwardHeaders.forEach((val, key) => {
        const low = key.toLowerCase();
        if (
          low === 'host' ||
          low === 'connection' ||
          low === 'accept-encoding' ||
          low === 'content-length' ||
          low === 'transfer-encoding' ||
          low === 'via' ||
          low === 'forwarded' ||
          low.startsWith('cf-') ||
          low.startsWith('x-forwarded-') ||
          low === 'x-real-ip'
        ) {
          return;
        }
        const safeVal = val.replace(/[\r\n]+/g, ' ').trim();
        headerLines.push(`${key}: ${safeVal}`);
      });

      const bodyBytes = bodyBuf && bodyBuf.byteLength > 0 ? new Uint8Array(bodyBuf) : null;
      if (bodyBytes) {
        headerLines.push(`Content-Length: ${bodyBytes.byteLength}`);
      }

      const headBytes = new TextEncoder().encode(`${headerLines.join('\r\n')}\r\n\r\n`);
      const reqBytes = bodyBytes ? concatUint8Arrays([headBytes, bodyBytes]) : headBytes;

      const writer = socket.writable.getWriter();
      await writer.write(reqBytes);
      writer.releaseLock();

      const reader = socket.readable.getReader();
      const chunks: Uint8Array[] = [];
      const deadline = Date.now() + 25_000;
      while (true) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        const result = await Promise.race([
          reader.read(),
          new Promise<{ done: true; value: undefined }>((resolve) =>
            setTimeout(() => resolve({ done: true, value: undefined }), remaining),
          ),
        ]);
        if (result.done) break;
        if (result.value && result.value.byteLength > 0) {
          chunks.push(result.value);
        }
      }

      const fullRaw = concatUint8Arrays(chunks);
      const splitIdx = findHeaderTerminator(fullRaw);
      if (splitIdx < 0) return null;

      const headText = new TextDecoder('latin1').decode(fullRaw.subarray(0, splitIdx));
      const lines = headText.split('\r\n');
      const statusMatch = (lines[0] || '').match(/^HTTP\/\d\.\d\s+(\d{3})/i);
      const status = statusMatch ? Number(statusMatch[1]) : 502;

      const respHeaders = new Headers();
      for (let i = 1; i < lines.length; i++) {
        const colon = lines[i].indexOf(':');
        if (colon <= 0) continue;
        const k = lines[i].slice(0, colon).trim();
        const v = lines[i].slice(colon + 1).trim();
        if (k) respHeaders.append(k, v);
      }

      let bodyOut = fullRaw.subarray(splitIdx + 4);
      const te = (respHeaders.get('transfer-encoding') || '').toLowerCase();
      if (te.includes('chunked')) {
        bodyOut = decodeHttpChunkedBody(bodyOut);
      } else {
        const clHeader = respHeaders.get('content-length');
        const cl = clHeader ? Number(clHeader) : NaN;
        if (Number.isFinite(cl) && cl >= 0 && bodyOut.byteLength > cl) {
          bodyOut = bodyOut.subarray(0, cl);
        }
      }

      respHeaders.delete('transfer-encoding');
      respHeaders.delete('connection');
      respHeaders.delete('content-length');
      respHeaders.delete('content-encoding');

      const finalBody =
        method === 'HEAD' || status === 204 || status === 304
          ? null
          : bodyOut.buffer.slice(bodyOut.byteOffset, bodyOut.byteOffset + bodyOut.byteLength);
      return new Response(finalBody as ArrayBuffer | null, { status, headers: respHeaders });
    } finally {
      await socket.close().catch(() => undefined);
    }
  } catch {
    return null;
  }
}

interface AppItem {
  id: string;
  name: string;
  label: string;
  description: string;
  logo_url: string | null;
  app_url: string | null;
  app_url_2: string | null;
  app_url_3: string | null;
  app_url_4: string | null;
  tone: string;
  ring_color?: string | null;
  open_in_new_tab?: boolean;
  sort_order: number;
  vip_text: string;
  open_text: string;
  is_active: boolean;
  created_at: string;
}

interface StreamPlatformItem {
  id: string;
  name: string;
  category: string;
  description: string;
  icon_url: string | null;
  platform_url: string | null;
  sort_order: number;
  is_active: boolean;
  created_at: string;
}

interface SliderPhoto {
  id: string;
  image_data: string;
  sort_order: number;
  created_at: string;
}

type MessageReactionKey = '👍' | '❤️' | '🔥' | '👏' | '🤩';
const MESSAGE_REACTION_KEYS: MessageReactionKey[] = ['👍', '❤️', '🔥', '👏', '🤩'];

interface MessagePollOption {
  id: string;
  label: string;
  votes: number;
}

interface MessagePoll {
  question: string;
  options: MessagePollOption[];
  totalVotes: number;
}

interface AdminMessage {
  id: string;
  title: string;
  body: string;
  image_data?: string | null;
  poll_question?: string | null;
  poll_options?: string[];
  poll?: MessagePoll | null;
  likes: number;
  reactions?: Partial<Record<MessageReactionKey, number>>;
  is_permanent?: boolean;
  created_at: string;
  updated_at: string;
}

interface AnalyticsRecord {
  totalVisits: number;
  uniqueBaseCount: number;
  recentVisitorHashes: string[];
  todayDate: string;
  todayVisitorHashes: string[];
}

interface TelegramStats {
  subscribers: number | null;
  formatted: string | null;
  isLive: boolean;
  username: string | null;
}

interface DatabaseState {
  apps: AppItem[];
  streamApps?: StreamPlatformItem[];
  linkCounters: Record<string, [number, number, number, number]>;
  sliderPhotos: SliderPhoto[];
  socialLinks: Record<'telegram' | 'youtube' | 'whatsapp' | 'instagram' | 'apk', string>;
  telegramSubscribers?: string;
  siteBranding: { header_title: string; updated_at: string };
  messages: AdminMessage[];
  adminAuth: { email: string; salt: string; passwordHash: string } | null;
}

const DB_KEY = 'gb_study_db_v1';
const MSG_LIKES_KEY = 'gb_study_msg_likes_v1';
const ANALYTICS_KEY = 'gb_study_analytics_v1';
const CACHE_KEY = 'https://cache.gbstudy.internal/public-bootstrap-v1';
const EDGE_DB_CACHE_URL = 'https://cache.gbstudy.internal/edge-db-state-v1';
const EDGE_LIKES_CACHE_URL = 'https://cache.gbstudy.internal/edge-likes-state-v1';

const FIRESTORE_PROJECT_ID = 'gen-lang-client-0602407109';
const FIRESTORE_DATABASE_ID = 'ai-studio-gbstudy-a5f47cf6-3cee-42c6-9fea-cebffdca5c5e';
const FIRESTORE_DOCS_BASE = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents`;
const EDGE_CATALOG_LIVE_TTL_MS = 30_000;
const ISOLATE_CATALOG_TTL_MS = 30_000;
const PURGE_COOLDOWN_MS = 8_000;

interface PublicCatalogCachePayload {
  source: string;
  version: number;
  apps: AppItem[];
  streamApps: StreamPlatformItem[];
  sliderPhotos: SliderPhoto[];
  socialLinks: Record<string, string>;
  headerTitle: string;
  messages: AdminMessage[];
  embedPolicies: Record<string, EdgeEmbedPolicy>;
  telegramStats: TelegramStats;
}

interface IsolateCatalogEntry {
  payload: PublicCatalogCachePayload;
  fetchedAt: number;
}

let isolateLiveCatalog: IsolateCatalogEntry | null = null;
let isolateBackupCatalog: IsolateCatalogEntry | null = null;
let lastPurgeFetchAt = 0;

function decodeFirestoreValue(val: any): any {
  if (!val || typeof val !== 'object') return null;
  if ('stringValue' in val) return String(val.stringValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('nullValue' in val) return null;
  if ('timestampValue' in val) return String(val.timestampValue);
  if (val.arrayValue && Array.isArray(val.arrayValue.values)) {
    return val.arrayValue.values.map(decodeFirestoreValue);
  }
  if (val.mapValue && val.mapValue.fields && typeof val.mapValue.fields === 'object') {
    return decodeFirestoreFields(val.mapValue.fields);
  }
  return null;
}

function decodeFirestoreFields(fields: Record<string, any> | undefined): Record<string, any> {
  const out: Record<string, any> = {};
  if (!fields || typeof fields !== 'object') return out;
  for (const [k, v] of Object.entries(fields)) {
    out[k] = decodeFirestoreValue(v);
  }
  return out;
}

function docNameToId(name: unknown, fallback: string): string {
  if (typeof name !== 'string' || !name) return fallback;
  const parts = name.split('/');
  return parts[parts.length - 1] || fallback;
}

function normalizeRestApp(raw: Record<string, any>, fallbackId: string): AppItem {
  const id = typeof raw.id === 'string' && raw.id ? raw.id : fallbackId;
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

function normalizeRestStreamApp(raw: Record<string, any>, fallbackId: string): StreamPlatformItem {
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : fallbackId,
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

function normalizeRestSlide(raw: Record<string, any>, fallbackId: string): SliderPhoto {
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : fallbackId,
    image_data: typeof raw.image_data === 'string' ? raw.image_data : '',
    sort_order: typeof raw.sort_order === 'number' ? raw.sort_order : 0,
    created_at:
      typeof raw.created_at === 'string' && raw.created_at
        ? raw.created_at
        : new Date().toISOString(),
  };
}

function normalizeEdgePollOptions(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim().slice(0, 120))
    .slice(0, 6);
}

function buildEdgeMessagePoll(
  question: string | null,
  options: string[],
  rawPoll?: unknown,
): MessagePoll | null {
  if (!question || options.length < 2) return null;
  const existingCounts = new Map<string, number>();
  if (rawPoll && typeof rawPoll === 'object' && Array.isArray((rawPoll as { options?: unknown }).options)) {
    for (const opt of (rawPoll as { options: unknown[] }).options) {
      if (opt && typeof opt === 'object') {
        const id = typeof (opt as { id?: unknown }).id === 'string' ? (opt as { id: string }).id : '';
        const votes =
          typeof (opt as { votes?: unknown }).votes === 'number'
            ? Math.max(0, (opt as { votes: number }).votes)
            : 0;
        if (id) existingCounts.set(id, votes);
      }
    }
  }
  const builtOptions = options.map((label, idx) => {
    const id = `opt_${idx}`;
    return { id, label, votes: existingCounts.get(id) ?? 0 };
  });
  return {
    question,
    options: builtOptions,
    totalVotes: builtOptions.reduce((sum, item) => sum + item.votes, 0),
  };
}

function normalizeRestMessage(raw: Record<string, any>, fallbackId: string): AdminMessage {
  const imageData =
    typeof raw.image_data === 'string' && raw.image_data.trim()
      ? raw.image_data.trim().slice(0, 450_000)
      : null;
  const pollQuestion =
    typeof raw.poll_question === 'string' && raw.poll_question.trim()
      ? raw.poll_question.trim().slice(0, 300)
      : null;
  const pollOptions = normalizeEdgePollOptions(raw.poll_options);
  const finalQuestion = pollOptions.length >= 2 ? pollQuestion : null;
  const finalOptions = finalQuestion ? pollOptions : [];
  const poll = buildEdgeMessagePoll(finalQuestion, finalOptions, raw.poll);
  const reactions: Partial<Record<MessageReactionKey, number>> = {};
  if (raw.reactions && typeof raw.reactions === 'object') {
    for (const key of MESSAGE_REACTION_KEYS) {
      const val = (raw.reactions as Record<string, unknown>)[key];
      if (typeof val === 'number' && val > 0) reactions[key] = Math.floor(val);
    }
  }
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : fallbackId,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title : 'GB STUDY Notice',
    body: typeof raw.body === 'string' ? raw.body : '',
    image_data: imageData,
    poll_question: finalQuestion,
    poll_options: finalOptions,
    poll,
    likes: typeof raw.likes === 'number' ? raw.likes : 0,
    reactions,
    is_permanent: Boolean(raw.is_permanent),
    created_at:
      typeof raw.created_at === 'string' && raw.created_at
        ? raw.created_at
        : new Date().toISOString(),
    updated_at:
      typeof raw.updated_at === 'string' && raw.updated_at
        ? raw.updated_at
        : typeof raw.created_at === 'string' && raw.created_at
          ? raw.created_at
          : new Date().toISOString(),
  };
}

async function hydrateEdgeRawAppLogos(rawApps: Record<string, any>[]): Promise<Record<string, any>[]> {
  const needsHydration = rawApps.filter((a) => {
    const id = typeof a?.id === 'string' ? a.id : '';
    if (!id) return false;
    const logo = typeof a?.logo_url === 'string' ? a.logo_url.trim() : '';
    if (!logo || logo === '__fs_doc__') return true;
    if (logo === '/logos/physics-w-logo.jpg' && id !== 'dc17d565-e07c-4aaa-aef7-2b8c198190dd') {
      return true;
    }
    return false;
  });
  if (needsHydration.length === 0) return rawApps;

  const hydratedById = new Map<string, string>();
  await Promise.allSettled(
    needsHydration.map(async (a) => {
      const id = String(a.id);
      try {
        const docRes = await fetch(`${FIRESTORE_DOCS_BASE}/apps/${encodeURIComponent(id)}`, {
          headers: { Accept: 'application/json' },
        });
        if (!docRes.ok) return;
        const docJson = (await docRes.json()) as { fields?: Record<string, any> };
        const fields = decodeFirestoreFields(docJson.fields);
        const logo = typeof fields.logo_url === 'string' ? fields.logo_url.trim() : '';
        if (logo) hydratedById.set(id, logo);
      } catch {
        // ignore single app logo lookup failure
      }
    }),
  );

  return rawApps.map((a) => {
    const id = typeof a?.id === 'string' ? a.id : '';
    const hydratedLogo = id ? hydratedById.get(id) : undefined;
    return hydratedLogo ? { ...a, logo_url: hydratedLogo } : a;
  });
}

async function fetchFirestoreCatalogFromRest(): Promise<Omit<PublicCatalogCachePayload, 'embedPolicies' | 'telegramStats'> | null> {
  // 1. Primary ultra-efficient 1-doc bundle read: public/catalog
  try {
    const res = await fetch(`${FIRESTORE_DOCS_BASE}/public/catalog`, {
      headers: { Accept: 'application/json' },
    });
    if (res.ok) {
      const docJson = (await res.json()) as { fields?: Record<string, any> };
      const fields = decodeFirestoreFields(docJson.fields);
      const rawApps =
        typeof fields.appsJson === 'string' ? (JSON.parse(fields.appsJson) as Record<string, any>[]) : [];
      const rawStreamApps =
        typeof fields.streamAppsJson === 'string'
          ? (JSON.parse(fields.streamAppsJson) as Record<string, any>[])
          : [];
      const rawSliders =
        typeof fields.slidersJson === 'string' ? (JSON.parse(fields.slidersJson) as Record<string, any>[]) : [];

      const hydratedRawApps = await hydrateEdgeRawAppLogos(Array.isArray(rawApps) ? rawApps : []);
      const apps = hydratedRawApps
        .map((a, idx) => normalizeRestApp(a || {}, String(a?.id || `app-${idx}`)))
        .sort((a, b) => a.sort_order - b.sort_order);
      const streamApps = (Array.isArray(rawStreamApps) ? rawStreamApps : [])
        .map((s, idx) => normalizeRestStreamApp(s || {}, String(s?.id || `stream-${idx}`)))
        .sort((a, b) => a.sort_order - b.sort_order);

      if (apps.length > 0) {
        const sliderPhotos = (Array.isArray(rawSliders) ? rawSliders : [])
          .map((s, idx) => normalizeRestSlide(s || {}, String(s?.id || `slide-${idx}`)))
          .sort((a, b) => a.sort_order - b.sort_order);
        return {
          source: 'firestore',
          version: typeof fields.version === 'number' && fields.version > 0 ? fields.version : Date.now(),
          apps,
          streamApps,
          sliderPhotos,
          messages: [],
          headerTitle:
            typeof fields.headerTitle === 'string' && fields.headerTitle.trim()
              ? fields.headerTitle.trim()
              : '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘',
          socialLinks: {
            telegram: typeof fields.telegram === 'string' ? fields.telegram : '',
            youtube: typeof fields.youtube === 'string' ? fields.youtube : '',
            whatsapp: typeof fields.whatsapp === 'string' ? fields.whatsapp : '',
            instagram: typeof fields.instagram === 'string' ? fields.instagram : '',
            apk: typeof fields.apk === 'string' ? fields.apk : '',
          },
        };
      }
    } else if (res.status !== 404) {
      return null;
    }
  } catch {
    return null;
  }

  // 2. Fallback only when public/catalog does not exist yet (404)
  try {
    const [appsRes, streamRes, cfgRes, slidersRes] = await Promise.all([
      fetch(`${FIRESTORE_DOCS_BASE}:runQuery`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: 'apps' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'is_active' },
                op: 'EQUAL',
                value: { booleanValue: true },
              },
            },
            limit: 100,
          },
        }),
      }),
      fetch(`${FIRESTORE_DOCS_BASE}:runQuery`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: 'stream_apps' }],
            where: {
              fieldFilter: {
                field: { fieldPath: 'is_active' },
                op: 'EQUAL',
                value: { booleanValue: true },
              },
            },
            limit: 100,
          },
        }),
      }),
      fetch(`${FIRESTORE_DOCS_BASE}/config/site`),
      fetch(`${FIRESTORE_DOCS_BASE}/sliders?pageSize=30`),
    ]);

    if (!appsRes.ok) return null;
    const appsRunRows = (await appsRes.json()) as Array<{ document?: { name?: string; fields?: Record<string, any> } }>;
    const apps = appsRunRows
      .filter((r) => r.document)
      .map((r, i) => normalizeRestApp(decodeFirestoreFields(r.document?.fields), docNameToId(r.document?.name, `app-${i}`)))
      .sort((a, b) => a.sort_order - b.sort_order);

    if (apps.length === 0) return null;

    let streamApps: StreamPlatformItem[] = [];
    if (streamRes.ok) {
      const streamRunRows = (await streamRes.json()) as Array<{ document?: { name?: string; fields?: Record<string, any> } }>;
      streamApps = streamRunRows
        .filter((r) => r.document)
        .map((r, i) =>
          normalizeRestStreamApp(decodeFirestoreFields(r.document?.fields), docNameToId(r.document?.name, `stream-${i}`)),
        )
        .sort((a, b) => a.sort_order - b.sort_order);
    }

    let headerTitle = '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘';
    const socialLinks: Record<string, string> = {
      telegram: '',
      youtube: '',
      whatsapp: '',
      instagram: '',
      apk: '',
    };
    if (cfgRes.ok) {
      const cfgDoc = (await cfgRes.json()) as { fields?: Record<string, any> };
      const cfg = decodeFirestoreFields(cfgDoc.fields);
      if (typeof cfg.headerTitle === 'string' && cfg.headerTitle.trim()) {
        headerTitle = cfg.headerTitle.trim();
      }
      for (const k of ['telegram', 'youtube', 'whatsapp', 'instagram', 'apk']) {
        if (typeof cfg[k] === 'string') socialLinks[k] = cfg[k];
      }
    }

    let sliderPhotos: SliderPhoto[] = [];
    if (slidersRes.ok) {
      const slJson = (await slidersRes.json()) as { documents?: Array<{ name?: string; fields?: Record<string, any> }> };
      sliderPhotos = (slJson.documents ?? [])
        .map((d, i) => normalizeRestSlide(decodeFirestoreFields(d.fields), docNameToId(d.name, `slide-${i}`)))
        .sort((a, b) => a.sort_order - b.sort_order);
    }

    return {
      source: 'firestore',
      version: Date.now(),
      apps,
      streamApps,
      sliderPhotos,
      messages: [],
      headerTitle,
      socialLinks,
    };
  } catch {
    return null;
  }
}

async function readOriginEdgeCache<T>(url: string): Promise<T | null> {
  try {
    const cache = (caches as unknown as { default?: Cache })?.default;
    if (!cache) return null;
    const match = await cache.match(new Request(url));
    if (!match) return null;
    const cachedAtHeader = Number(match.headers.get('x-gb-cached-at') || '0');
    const ttlHeader = Number(match.headers.get('x-gb-ttl-ms') || '0');
    if (ttlHeader > 0 && cachedAtHeader > 0 && Date.now() - cachedAtHeader > ttlHeader) {
      return null;
    }
    return (await match.json()) as T;
  } catch {
    return null;
  }
}

async function writeOriginEdgeCache(url: string, data: unknown, ttlMs?: number): Promise<void> {
  try {
    const cache = (caches as unknown as { default?: Cache })?.default;
    if (!cache) return;
    const maxAgeSec = ttlMs ? Math.max(10, Math.floor(ttlMs / 1000)) : 31536000;
    await cache.put(
      new Request(url),
      new Response(JSON.stringify(data), {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': `public, max-age=${maxAgeSec}`,
          'x-gb-cached-at': String(Date.now()),
          'x-gb-ttl-ms': ttlMs ? String(ttlMs) : '0',
        },
      }),
    );
  } catch {
    // ignore edge cache put failures
  }
}

async function resolveEdgePublicCatalog(
  env: Env,
  origin: string,
  forceRefresh = false,
): Promise<{ payload: PublicCatalogCachePayload; fromBackup: boolean }> {
  const liveCacheUrl = `${origin}/__edge_catalog/live-v2`;
  const backupCacheUrl = `${origin}/__edge_catalog/backup-v2`;
  const now = Date.now();

  if (!forceRefresh && isolateLiveCatalog && now - isolateLiveCatalog.fetchedAt < ISOLATE_CATALOG_TTL_MS) {
    return { payload: isolateLiveCatalog.payload, fromBackup: false };
  }

  if (!forceRefresh) {
    const edgeLive = await readOriginEdgeCache<PublicCatalogCachePayload>(liveCacheUrl);
    if (edgeLive && Array.isArray(edgeLive.apps) && edgeLive.apps.length > 0) {
      isolateLiveCatalog = { payload: edgeLive, fetchedAt: now };
      isolateBackupCatalog = { payload: edgeLive, fetchedAt: now };
      return { payload: edgeLive, fromBackup: false };
    }
  }

  const [restCatalog, db] = await Promise.all([
    fetchFirestoreCatalogFromRest(),
    readDb(env, origin),
  ]);

  const embedPolicies: Record<string, EdgeEmbedPolicy> = {};
  const gbStreamPolicy = isolateEmbedPolicies.get('https://gbstream.pages.dev/');
  if (gbStreamPolicy) embedPolicies['https://gbstream.pages.dev/'] = gbStreamPolicy.policy;

  if (restCatalog && restCatalog.apps.length > 0) {
    for (const app of restCatalog.apps) {
      for (const u of [app.app_url, app.app_url_2, app.app_url_3, app.app_url_4]) {
        const key = u?.trim();
        if (!key) continue;
        const cached = isolateEmbedPolicies.get(key);
        if (cached) embedPolicies[key] = cached.policy;
      }
    }
    const mergedSliders =
      restCatalog.sliderPhotos.length > 0
        ? [...restCatalog.sliderPhotos].sort((a, b) => a.sort_order - b.sort_order).map(toPublicSlide)
        : [...db.sliderPhotos].sort((a, b) => a.sort_order - b.sort_order).map(toPublicSlide);

    const payload: PublicCatalogCachePayload = {
      source: 'firestore',
      version: restCatalog.version,
      apps: [...restCatalog.apps].sort((a, b) => a.sort_order - b.sort_order).map(toPublicApp),
      streamApps: [...restCatalog.streamApps].sort((a, b) => a.sort_order - b.sort_order).map(toPublicStreamApp),
      sliderPhotos: mergedSliders,
      socialLinks: {
        ...db.socialLinks,
        ...Object.fromEntries(Object.entries(restCatalog.socialLinks).filter(([, v]) => Boolean(v?.trim()))),
      },
      headerTitle: restCatalog.headerTitle || db.siteBranding.header_title || '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘',
      messages: [],
      embedPolicies,
      telegramStats: buildManualTelegramStatsEdge(db),
    };
    isolateLiveCatalog = { payload, fetchedAt: now };
    isolateBackupCatalog = { payload, fetchedAt: now };
    await Promise.all([
      writeOriginEdgeCache(liveCacheUrl, payload, EDGE_CATALOG_LIVE_TTL_MS),
      writeOriginEdgeCache(backupCacheUrl, payload),
    ]);
    return { payload, fromBackup: false };
  }

  // Firestore quota exhausted / unavailable / empty: NEVER overwrite backup!
  const edgeBackup =
    isolateBackupCatalog?.payload ??
    (await readOriginEdgeCache<PublicCatalogCachePayload>(backupCacheUrl));
  if (edgeBackup && Array.isArray(edgeBackup.apps) && edgeBackup.apps.length > 0) {
    const recovered: PublicCatalogCachePayload = {
      ...edgeBackup,
      streamApps: Array.isArray(edgeBackup.streamApps) ? edgeBackup.streamApps : [],
      messages: [],
      source: 'edge-backup',
    };
    isolateBackupCatalog = { payload: recovered, fetchedAt: now };
    return { payload: recovered, fromBackup: true };
  }

  const publicApps = [...db.apps].sort((a, b) => a.sort_order - b.sort_order).map(toPublicApp);
  const publicStreamApps = [...(db.streamApps ?? [])]
    .sort((a, b) => a.sort_order - b.sort_order)
    .map(toPublicStreamApp);
  const publicSlides = [...db.sliderPhotos].sort((a, b) => a.sort_order - b.sort_order).map(toPublicSlide);
  const fallbackPayload: PublicCatalogCachePayload = {
    source: 'kv-fallback',
    version: 1,
    apps: publicApps,
    streamApps: publicStreamApps,
    sliderPhotos: publicSlides,
    socialLinks: db.socialLinks,
    headerTitle: db.siteBranding.header_title || '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘',
    messages: [],
    embedPolicies,
    telegramStats: buildManualTelegramStatsEdge(db),
  };
  return { payload: fallbackPayload, fromBackup: true };
}

interface EdgeMessageLikesStore {
  baseCounts: Record<string, number>;
  voters: Record<string, string[]>;
  reactionBaseCounts: Record<string, Partial<Record<MessageReactionKey, number>>>;
  reactionVoters: Record<string, Record<string, MessageReactionKey>>;
  pollBaseCounts: Record<string, Record<string, number>>;
  pollVoters: Record<string, Record<string, string>>;
}

interface EdgeEmbedPolicy {
  xfo: string | null;
  csp: string | null;
}

function fnv1aHash(str: string): string {
  let h = 0x811c9dc5;
  const step = str.length > 2048 ? Math.floor(str.length / 512) : 1;
  for (let i = 0; i < str.length; i += step) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(16)}_${str.length.toString(36)}`;
}

function decodeDataImageUrl(value: string | null | undefined): { contentType: string; bytes: ArrayBuffer } | null {
  if (!value || !value.startsWith('data:image/')) return null;
  const commaIdx = value.indexOf(',');
  if (commaIdx < 0) return null;
  const header = value.slice(5, commaIdx);
  const semiIdx = header.indexOf(';');
  const contentType = semiIdx >= 0 ? header.slice(0, semiIdx) : header;
  if (!contentType.startsWith('image/')) return null;
  try {
    const bin = atob(value.slice(commaIdx + 1));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return { contentType, bytes: bytes.buffer };
  } catch {
    return null;
  }
}

function toPublicApp(app: AppItem): AppItem {
  const resolvedLogo = resolveUpgradedAppLogo(app.id, app.logo_url);
  if (resolvedLogo && resolvedLogo.startsWith('data:image/')) {
    return {
      ...app,
      logo_url: `/api/public/media/app/${encodeURIComponent(app.id)}?v=${fnv1aHash(resolvedLogo)}`,
    };
  }
  return resolvedLogo !== app.logo_url ? { ...app, logo_url: resolvedLogo } : app;
}

function toPublicStreamApp(item: StreamPlatformItem): StreamPlatformItem {
  if (item.icon_url && item.icon_url.startsWith('data:image/')) {
    return {
      ...item,
      icon_url: `/api/public/media/stream/${encodeURIComponent(item.id)}?v=${fnv1aHash(item.icon_url)}`,
    };
  }
  return item;
}

function toPublicSlide(slide: SliderPhoto): SliderPhoto {
  if (slide.image_data && slide.image_data.startsWith('data:image/')) {
    return {
      ...slide,
      image_data: `/api/public/media/slide/${encodeURIComponent(slide.id)}?v=${fnv1aHash(slide.image_data)}`,
    };
  }
  return slide;
}

function toPublicMessage(msg: AdminMessage): AdminMessage {
  if (msg.image_data && msg.image_data.startsWith('data:image/')) {
    return {
      ...msg,
      image_data: `/api/public/media/message/${encodeURIComponent(msg.id)}?v=${fnv1aHash(msg.image_data)}`,
    };
  }
  return msg;
}

function getIstDateKey(): string {
  return new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
}

function createDefaultAnalytics(seed?: Partial<AnalyticsRecord>): AnalyticsRecord {
  const today = getIstDateKey();
  const sameDay = seed?.todayDate === today;
  return {
    totalVisits: typeof seed?.totalVisits === 'number' ? seed.totalVisits : 0,
    uniqueBaseCount: typeof seed?.uniqueBaseCount === 'number' ? seed.uniqueBaseCount : 0,
    recentVisitorHashes: Array.isArray(seed?.recentVisitorHashes) ? seed.recentVisitorHashes : [],
    todayDate: today,
    todayVisitorHashes:
      sameDay && Array.isArray(seed?.todayVisitorHashes) ? seed.todayVisitorHashes : [],
  };
}

const PERMANENT_MESSAGE_ID = 'gb-study-permanent-dear-students';
const PERMANENT_MESSAGE_DEFAULT: AdminMessage = {
  id: PERMANENT_MESSAGE_ID,
  title: '❤️ 𝐃𝐄𝐀𝐑 𝐒𝐓𝐔𝐃𝐄𝐍𝐓𝐒',
  body: [
    '╔═══『 ❤️ 𝐃𝐄𝐀𝐑 𝐒𝐓𝐔𝐃𝐄𝐍𝐓𝐒 』═══╗',
    '',
    'हम जानते हैं... हर किसी के पास महंगे कोर्स खरीदने के पैसे नहीं होते, लेकिन हर किसी की आँखों में एक बड़ा सपना जरूर होता है। 🥺',
    '',
    '**हमारी कोशिश सिर्फ एक वेबसाइट बनाने की नहीं, बल्कि उन सपनों को उड़ान देने की है, जो पैसों की कमी के कारण अधूरे रह जाते हैं।** ❤️',
    '',
    'अगर इस वेबसाइट से आपकी पढ़ाई में थोड़ी भी मदद मिली हो, तो जाते-जाते एक ❤️ LIKE जरूर कर देना और अपने दोस्तों के साथ Telegram पर SHARE करना।',
    '',
    'हो सकता है आपका एक SHARE किसी ऐसे विद्यार्थी की जिंदगी बदल दे, जिसके पास पढ़ने के लिए संसाधन नहीं हैं।',
    '',
    '**आपका सपना, हमारी मेहनत। आपका साथ, हमारी ताकत।** ❤️',
    '',
    '╚═══『 𝐆𝐁 𝐒𝐓𝐔𝐃𝐘 』═══╝',
    '',
    '*गरीब का बच्चा भी अब बड़े सपने देखेगा... और उन्हें पूरा भी करेगा।* ❤️',
  ].join('\n'),
  likes: 0,
  is_permanent: true,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

function ensurePermanentMessages(list: AdminMessage[]): AdminMessage[] {
  const existing = list.find((m) => m.id === PERMANENT_MESSAGE_ID);
  const pinned: AdminMessage = {
    ...PERMANENT_MESSAGE_DEFAULT,
    likes: typeof existing?.likes === 'number' ? existing.likes : 0,
  };
  return [pinned, ...list.filter((m) => m.id !== PERMANENT_MESSAGE_ID)];
}

function createDefaultState(seed?: Partial<DatabaseState>): DatabaseState {
  const now = new Date().toISOString();
  return {
    apps: Array.isArray(seed?.apps) ? seed.apps : [],
    streamApps: Array.isArray(seed?.streamApps) ? seed.streamApps : [],
    linkCounters: seed?.linkCounters ?? {},
    sliderPhotos: Array.isArray(seed?.sliderPhotos) ? seed.sliderPhotos : [],
    socialLinks: {
      telegram: seed?.socialLinks?.telegram ?? 'https://t.me/gbstudy',
      youtube: seed?.socialLinks?.youtube ?? 'https://youtube.com/@gbstudy',
      whatsapp: seed?.socialLinks?.whatsapp ?? 'https://whatsapp.com/',
      instagram: seed?.socialLinks?.instagram ?? 'https://instagram.com/gbstudy',
      apk: seed?.socialLinks?.apk ?? '',
    },
    telegramSubscribers: typeof seed?.telegramSubscribers === 'string' ? seed.telegramSubscribers.trim() : '',
    siteBranding: seed?.siteBranding ?? { header_title: '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘', updated_at: now },
    messages: [],
    adminAuth: seed?.adminAuth ?? null,
  };
}

function sortMessagesNewest(messages: AdminMessage[]): AdminMessage[] {
  return [...messages].sort((a, b) => {
    const pinDiff = (b.is_permanent ? 1 : 0) - (a.is_permanent ? 1 : 0);
    if (pinDiff !== 0) return pinDiff;
    return b.created_at.localeCompare(a.created_at);
  });
}

let isolateCache: { state: DatabaseState; fetchedAt: number } | null = null;
const ISOLATE_CACHE_TTL_MS = 1500;

async function readEdgeCacheJson<T>(url: string): Promise<T | null> {
  try {
    const cache = (caches as unknown as { default?: Cache })?.default;
    if (!cache) return null;
    const match = await cache.match(new Request(url));
    if (!match) return null;
    return (await match.json()) as T;
  } catch {
    return null;
  }
}

async function writeEdgeCacheJson(url: string, data: unknown): Promise<void> {
  try {
    const cache = (caches as unknown as { default?: Cache })?.default;
    if (!cache) return;
    await cache.put(
      new Request(url),
      new Response(JSON.stringify(data), {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'public, max-age=31536000',
        },
      }),
    );
  } catch {
    // ignore edge cache write errors
  }
}

async function readDb(env: Env, origin: string): Promise<DatabaseState> {
  if (isolateCache) {
    if (!env.GB_STUDY_KV || Date.now() - isolateCache.fetchedAt < ISOLATE_CACHE_TTL_MS) {
      return isolateCache.state;
    }
  }

  if (env.GB_STUDY_KV) {
    try {
      const raw = await env.GB_STUDY_KV.get(DB_KEY, 'json');
      if (raw && typeof raw === 'object') {
        const state = createDefaultState(raw as Partial<DatabaseState>);
        isolateCache = { state, fetchedAt: Date.now() };
        return state;
      }
      const backupRaw = await env.GB_STUDY_KV.get('gb_study_db_backup_v1', 'json');
      if (backupRaw && typeof backupRaw === 'object') {
        const healed = createDefaultState(backupRaw as Partial<DatabaseState>);
        try {
          await env.GB_STUDY_KV.put(DB_KEY, JSON.stringify(healed));
        } catch {
          // ignore heal write error if quota exhausted
        }
        isolateCache = { state: healed, fetchedAt: Date.now() };
        return healed;
      }
    } catch {
      if (isolateCache) return isolateCache.state;
    }
  } else {
    const cachedEdgeState = await readEdgeCacheJson<Partial<DatabaseState>>(EDGE_DB_CACHE_URL);
    if (cachedEdgeState && typeof cachedEdgeState === 'object') {
      const state = createDefaultState(cachedEdgeState);
      isolateCache = { state, fetchedAt: Date.now() };
      return state;
    }
  }

  try {
    const seedRes = await (env.ASSETS
      ? env.ASSETS.fetch(new Request(`${origin}/bootstrap-snapshot.json`))
      : fetch(`${origin}/bootstrap-snapshot.json`));
    if (seedRes.ok) {
      const seedJson = (await seedRes.json()) as Partial<DatabaseState> & {
        headerTitle?: string;
        telegramStats?: TelegramStats;
      };
      const state = createDefaultState({
        apps: seedJson.apps,
        streamApps: seedJson.streamApps,
        sliderPhotos: seedJson.sliderPhotos,
        socialLinks: seedJson.socialLinks,
        telegramSubscribers: seedJson.telegramStats?.formatted || seedJson.telegramSubscribers || '',
        messages: seedJson.messages,
        siteBranding: {
          header_title: seedJson.headerTitle || '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘',
          updated_at: new Date().toISOString(),
        },
      });
      if (env.GB_STUDY_KV) {
        try {
          const serialized = JSON.stringify(state);
          await env.GB_STUDY_KV.put(DB_KEY, serialized);
          await env.GB_STUDY_KV.put('gb_study_db_backup_v1', serialized);
        } catch {
          // ignore seed write failure if KV quota is exceeded
        }
      } else {
        await writeEdgeCacheJson(EDGE_DB_CACHE_URL, state);
      }
      isolateCache = { state, fetchedAt: Date.now() };
      return state;
    }
  } catch {
    // ignore snapshot read error
  }
  const fallback = createDefaultState();
  isolateCache = { state: fallback, fetchedAt: Date.now() };
  return fallback;
}

async function writeDb(env: Env, state: DatabaseState): Promise<void> {
  const serialized = JSON.stringify(state);
  if (env.GB_STUDY_KV) {
    await env.GB_STUDY_KV.put(DB_KEY, serialized);
    await env.GB_STUDY_KV.put('gb_study_db_backup_v1', serialized);
  } else {
    await writeEdgeCacheJson(EDGE_DB_CACHE_URL, state);
  }
  isolateCache = { state, fetchedAt: Date.now() };
  isolateLiveCatalog = null;
  try {
    const cache = (caches as unknown as { default?: Cache })?.default;
    if (cache) await cache.delete(new Request(CACHE_KEY));
  } catch {
    // ignore cache purge errors
  }
}

let isolateLikesStore: EdgeMessageLikesStore | null = null;
let lastLikesWriteAt = 0;
let lastLikesKvReadAt = 0;
const isolateEmbedPolicies = new Map<string, { embeddable: boolean; policy: EdgeEmbedPolicy; checkedAt: number }>();
const EMBED_POLICY_TTL_MS = 30 * 60 * 1000;

const pendingReactionDelta: Record<string, Partial<Record<MessageReactionKey, number>>> = {};
const pendingPollDelta: Record<string, Record<string, number>> = {};
const pendingReactionVoterOps: Record<string, Record<string, MessageReactionKey | null>> = {};
const pendingPollVoterOps: Record<string, Record<string, string>> = {};
let kvFlushInFlight: Promise<void> | null = null;

function recordReactionDelta(msgId: string, emoji: MessageReactionKey, delta: number): void {
  if (!delta) return;
  if (!pendingReactionDelta[msgId]) pendingReactionDelta[msgId] = {};
  pendingReactionDelta[msgId][emoji] = (pendingReactionDelta[msgId][emoji] ?? 0) + delta;
}

function recordPollDelta(msgId: string, optionId: string, delta: number): void {
  if (!delta) return;
  if (!pendingPollDelta[msgId]) pendingPollDelta[msgId] = {};
  pendingPollDelta[msgId][optionId] = (pendingPollDelta[msgId][optionId] ?? 0) + delta;
}

function normalizeLikesStore(raw: unknown): EdgeMessageLikesStore {
  const obj = raw && typeof raw === 'object' ? (raw as Partial<EdgeMessageLikesStore>) : {};
  const baseCounts: Record<string, number> = {};
  const voters: Record<string, string[]> = {};
  const reactionBaseCounts: Record<string, Partial<Record<MessageReactionKey, number>>> = {};
  const reactionVoters: Record<string, Record<string, MessageReactionKey>> = {};
  const pollBaseCounts: Record<string, Record<string, number>> = {};
  const pollVoters: Record<string, Record<string, string>> = {};

  if (obj.baseCounts && typeof obj.baseCounts === 'object') {
    for (const [k, v] of Object.entries(obj.baseCounts)) {
      if (typeof v === 'number' && Number.isFinite(v)) baseCounts[k] = Math.max(0, v);
    }
  }
  if (obj.voters && typeof obj.voters === 'object') {
    for (const [k, v] of Object.entries(obj.voters)) {
      if (Array.isArray(v)) voters[k] = v.filter((x): x is string => typeof x === 'string');
    }
  }
  if (obj.reactionBaseCounts && typeof obj.reactionBaseCounts === 'object') {
    for (const [mid, map] of Object.entries(obj.reactionBaseCounts)) {
      if (map && typeof map === 'object') {
        const clean: Partial<Record<MessageReactionKey, number>> = {};
        for (const key of MESSAGE_REACTION_KEYS) {
          const val = (map as Record<string, unknown>)[key];
          if (typeof val === 'number' && val > 0) clean[key] = Math.floor(val);
        }
        reactionBaseCounts[mid] = clean;
      }
    }
  }
  if (obj.reactionVoters && typeof obj.reactionVoters === 'object') {
    for (const [mid, map] of Object.entries(obj.reactionVoters)) {
      if (map && typeof map === 'object') {
        const clean: Record<string, MessageReactionKey> = {};
        for (const [vh, emoji] of Object.entries(map)) {
          if (typeof emoji === 'string' && (MESSAGE_REACTION_KEYS as string[]).includes(emoji)) {
            clean[vh] = emoji as MessageReactionKey;
          }
        }
        reactionVoters[mid] = clean;
      }
    }
  }
  if (obj.pollBaseCounts && typeof obj.pollBaseCounts === 'object') {
    for (const [mid, map] of Object.entries(obj.pollBaseCounts)) {
      if (map && typeof map === 'object') {
        const clean: Record<string, number> = {};
        for (const [opt, val] of Object.entries(map)) {
          if (typeof val === 'number' && val > 0) clean[opt] = Math.floor(val);
        }
        pollBaseCounts[mid] = clean;
      }
    }
  }
  if (obj.pollVoters && typeof obj.pollVoters === 'object') {
    for (const [mid, map] of Object.entries(obj.pollVoters)) {
      if (map && typeof map === 'object') {
        const clean: Record<string, string> = {};
        for (const [vh, opt] of Object.entries(map)) {
          if (typeof opt === 'string' && opt) clean[vh] = opt;
        }
        pollVoters[mid] = clean;
      }
    }
  }

  return {
    baseCounts,
    voters,
    reactionBaseCounts,
    reactionVoters,
    pollBaseCounts,
    pollVoters,
  };
}

async function readMessageLikes(env: Env, forceFresh = false): Promise<EdgeMessageLikesStore> {
  if (
    !forceFresh &&
    isolateLikesStore &&
    (!env.GB_STUDY_KV || Date.now() - lastLikesKvReadAt < 4000)
  ) {
    return isolateLikesStore;
  }
  if (env.GB_STUDY_KV) {
    try {
      const raw = await env.GB_STUDY_KV.get(MSG_LIKES_KEY, 'json');
      lastLikesKvReadAt = Date.now();
      if (raw && typeof raw === 'object') {
        const kvStore = normalizeLikesStore(raw);
        isolateLikesStore = kvStore;
        return kvStore;
      }
    } catch {
      // fallback to isolate store
    }
  } else {
    const cachedLikes = await readEdgeCacheJson<unknown>(EDGE_LIKES_CACHE_URL);
    if (cachedLikes && typeof cachedLikes === 'object') {
      const edgeStore = normalizeLikesStore(cachedLikes);
      isolateLikesStore = edgeStore;
      return edgeStore;
    }
  }
  return (
    isolateLikesStore ?? {
      baseCounts: {},
      voters: {},
      reactionBaseCounts: {},
      reactionVoters: {},
      pollBaseCounts: {},
      pollVoters: {},
    }
  );
}

async function flushEdgeDeltasToKv(env: Env, fallbackStore: EdgeMessageLikesStore): Promise<void> {
  if (!env.GB_STUDY_KV) {
    await writeEdgeCacheJson(EDGE_LIKES_CACHE_URL, fallbackStore);
    return;
  }
  if (kvFlushInFlight) {
    await kvFlushInFlight;
    return;
  }
  kvFlushInFlight = (async () => {
    try {
      const raw = await env.GB_STUDY_KV!.get(MSG_LIKES_KEY, 'json').catch(() => null);
      const merged = raw && typeof raw === 'object' ? normalizeLikesStore(raw) : normalizeLikesStore(fallbackStore);

      // Apply pending per-message voter ops & compacted deltas atomically over latest KV state
      for (const [mid, ops] of Object.entries(pendingReactionVoterOps)) {
        const rVoters = { ...(merged.reactionVoters[mid] ?? {}) };
        for (const [vh, emoji] of Object.entries(ops)) {
          if (emoji === null) delete rVoters[vh];
          else rVoters[vh] = emoji;
        }
        const entries = Object.entries(rVoters);
        if (entries.length > 5000) {
          const rBase = { ...(merged.reactionBaseCounts[mid] ?? {}) };
          for (const [key, em] of entries.slice(0, 2000)) {
            rBase[em] = (rBase[em] ?? 0) + 1;
            delete rVoters[key];
          }
          merged.reactionBaseCounts[mid] = rBase;
        }
        merged.reactionVoters[mid] = rVoters;
        delete pendingReactionVoterOps[mid];
      }
      for (const [mid, deltas] of Object.entries(pendingReactionDelta)) {
        const rBase = { ...(merged.reactionBaseCounts[mid] ?? {}) };
        for (const [emoji, d] of Object.entries(deltas)) {
          const k = emoji as MessageReactionKey;
          const next = Math.max(0, (rBase[k] ?? 0) + (d ?? 0));
          if (next > 0) rBase[k] = next;
          else delete rBase[k];
        }
        merged.reactionBaseCounts[mid] = rBase;
        delete pendingReactionDelta[mid];
      }

      for (const [mid, ops] of Object.entries(pendingPollVoterOps)) {
        const pVoters = { ...(merged.pollVoters[mid] ?? {}) };
        for (const [vh, optId] of Object.entries(ops)) {
          if (optId) pVoters[vh] = optId;
        }
        const entries = Object.entries(pVoters);
        if (entries.length > 5000) {
          const pBase = { ...(merged.pollBaseCounts[mid] ?? {}) };
          for (const [key, votedOpt] of entries.slice(0, 2000)) {
            pBase[votedOpt] = (pBase[votedOpt] ?? 0) + 1;
            delete pVoters[key];
          }
          merged.pollBaseCounts[mid] = pBase;
        }
        merged.pollVoters[mid] = pVoters;
        delete pendingPollVoterOps[mid];
      }
      for (const [mid, deltas] of Object.entries(pendingPollDelta)) {
        const pBase = { ...(merged.pollBaseCounts[mid] ?? {}) };
        for (const [optId, d] of Object.entries(deltas)) {
          const next = Math.max(0, (pBase[optId] ?? 0) + (d ?? 0));
          if (next > 0) pBase[optId] = next;
          else delete pBase[optId];
        }
        merged.pollBaseCounts[mid] = pBase;
        delete pendingPollDelta[mid];
      }

      await env.GB_STUDY_KV!.put(MSG_LIKES_KEY, JSON.stringify(merged));
      isolateLikesStore = merged;
      lastLikesKvReadAt = Date.now();
      lastLikesWriteAt = Date.now();
    } catch {
      // ignore KV rate-limit errors during extreme spikes; deltas stay buffered in isolate
    } finally {
      kvFlushInFlight = null;
    }
  })();
  await kvFlushInFlight;
}

let kvFlushScheduled = false;

async function persistMessageEngagementStore(
  env: Env,
  store: EdgeMessageLikesStore,
  waitUntilFn?: (p: Promise<unknown>) => void,
): Promise<void> {
  isolateLikesStore = store;
  const now = Date.now();
  if (!env.GB_STUDY_KV) {
    lastLikesWriteAt = now;
    await writeEdgeCacheJson(EDGE_LIKES_CACHE_URL, store);
    return;
  }
  if (now - lastLikesWriteAt >= 1200) {
    await flushEdgeDeltasToKv(env, store);
  } else if (waitUntilFn) {
    if (!kvFlushScheduled) {
      kvFlushScheduled = true;
      waitUntilFn(
        new Promise<void>((resolve) => {
          setTimeout(() => {
            kvFlushScheduled = false;
            void flushEdgeDeltasToKv(env, isolateLikesStore ?? store).finally(resolve);
          }, 1250);
        }),
      );
    }
  } else {
    await flushEdgeDeltasToKv(env, store);
  }
}

function overlayEdgeMessageEngagement(msg: AdminMessage, store: EdgeMessageLikesStore): AdminMessage {
  const normalized = normalizeRestMessage(msg as unknown as Record<string, any>, msg.id);
  const hasReactionTracking =
    store.reactionVoters[msg.id] !== undefined ||
    store.reactionBaseCounts[msg.id] !== undefined;
  const rVoters = store.reactionVoters[msg.id] ?? {};
  const rBase = store.reactionBaseCounts[msg.id] ?? {};
  const reactions: Partial<Record<MessageReactionKey, number>> = {};

  for (const key of MESSAGE_REACTION_KEYS) {
    const val = typeof rBase[key] === 'number' ? Math.max(0, rBase[key] ?? 0) : 0;
    if (val > 0) reactions[key] = val;
  }
  for (const emoji of Object.values(rVoters)) {
    if ((MESSAGE_REACTION_KEYS as string[]).includes(emoji)) {
      reactions[emoji] = (reactions[emoji] ?? 0) + 1;
    }
  }

  if (!hasReactionTracking) {
    const voters = store.voters[msg.id];
    const hasLegacyEntry = typeof store.baseCounts[msg.id] === 'number' || Array.isArray(voters);
    const legacyCount = hasLegacyEntry
      ? Math.max(
          0,
          (typeof store.baseCounts[msg.id] === 'number' ? store.baseCounts[msg.id] : 0) +
            (Array.isArray(voters) ? voters.length : 0),
        )
      : 0;
    if (legacyCount > 0) {
      reactions['❤️'] = legacyCount;
    }
  }

  const totalReactions = Object.values(reactions).reduce((sum, n) => sum + (n ?? 0), 0);

  const pVoters = store.pollVoters[msg.id] ?? {};
  const pBase = store.pollBaseCounts[msg.id] ?? {};
  let poll: MessagePoll | null = normalized.poll ?? null;
  if (poll) {
    const voteCounts = new Map<string, number>();
    for (const opt of poll.options) {
      voteCounts.set(opt.id, typeof pBase[opt.id] === 'number' ? Math.max(0, pBase[opt.id]) : 0);
    }
    for (const votedOpt of Object.values(pVoters)) {
      if (voteCounts.has(votedOpt)) {
        voteCounts.set(votedOpt, (voteCounts.get(votedOpt) ?? 0) + 1);
      }
    }
    const updatedOptions = poll.options.map((opt) => ({
      ...opt,
      votes: voteCounts.get(opt.id) ?? 0,
    }));
    poll = {
      question: poll.question,
      options: updatedOptions,
      totalVotes: updatedOptions.reduce((sum, o) => sum + o.votes, 0),
    };
  }

  return {
    ...normalized,
    likes: totalReactions,
    reactions,
    poll,
  };
}

function mergeMessagesWithLikes(messages: AdminMessage[], store: EdgeMessageLikesStore): AdminMessage[] {
  return sortMessagesNewest(messages).map((m) =>
    toPublicMessage(overlayEdgeMessageEngagement(m, store)),
  );
}

function getLikedIdsFromStore(messages: AdminMessage[], store: EdgeMessageLikesStore, vHash: string): string[] {
  const liked: string[] = [];
  for (const m of messages) {
    const voters = store.voters[m.id];
    const reacted = store.reactionVoters[m.id]?.[vHash];
    if ((Array.isArray(voters) && voters.includes(vHash)) || reacted) {
      liked.push(m.id);
    }
  }
  return liked;
}

function getUserReactionsFromStore(
  messages: AdminMessage[],
  store: EdgeMessageLikesStore,
  vHash: string,
): Record<string, MessageReactionKey> {
  const out: Record<string, MessageReactionKey> = {};
  for (const m of messages) {
    const emoji = store.reactionVoters[m.id]?.[vHash];
    if (emoji && (MESSAGE_REACTION_KEYS as string[]).includes(emoji)) {
      out[m.id] = emoji;
    }
  }
  return out;
}

function getUserVotesFromStore(
  messages: AdminMessage[],
  store: EdgeMessageLikesStore,
  vHash: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of messages) {
    const opt = store.pollVoters[m.id]?.[vHash];
    if (typeof opt === 'string' && opt) {
      out[m.id] = opt;
    }
  }
  return out;
}

let isolateAnalytics: AnalyticsRecord | null = null;
let lastAnalyticsFlushMs = 0;
const isolateActiveVisitors = new Map<string, number>();

async function readAnalytics(env: Env): Promise<AnalyticsRecord> {
  if (isolateAnalytics) return isolateAnalytics;
  if (env.GB_STUDY_KV) {
    try {
      const raw = await env.GB_STUDY_KV.get(ANALYTICS_KEY, 'json');
      if (raw && typeof raw === 'object') {
        isolateAnalytics = createDefaultAnalytics(raw as Partial<AnalyticsRecord>);
        return isolateAnalytics;
      }
    } catch {
      // ignore read quota errors
    }
  }
  isolateAnalytics = createDefaultAnalytics();
  return isolateAnalytics;
}

async function recordEdgeVisit(env: Env, visitorRaw: string): Promise<void> {
  const analytics = await readAnalytics(env);
  const vHash = (await sha256Hex(visitorRaw)).slice(0, 12);
  isolateActiveVisitors.set(vHash, Date.now());

  const today = getIstDateKey();
  if (analytics.todayDate !== today) {
    analytics.todayDate = today;
    analytics.todayVisitorHashes = [];
  }

  analytics.totalVisits += 1;
  let isNewUnique = false;
  if (!analytics.recentVisitorHashes.includes(vHash)) {
    isNewUnique = true;
    analytics.recentVisitorHashes.push(vHash);
    if (analytics.recentVisitorHashes.length > 5000) {
      analytics.recentVisitorHashes.splice(0, 2500);
      analytics.uniqueBaseCount += 2500;
    }
  }
  if (!analytics.todayVisitorHashes.includes(vHash) && analytics.todayVisitorHashes.length < 10000) {
    isNewUnique = true;
    analytics.todayVisitorHashes.push(vHash);
  }
  isolateAnalytics = analytics;

  if (env.GB_STUDY_KV && (isNewUnique || Date.now() - lastAnalyticsFlushMs > 15_000)) {
    lastAnalyticsFlushMs = Date.now();
    try {
      await env.GB_STUDY_KV.put(ANALYTICS_KEY, JSON.stringify(analytics));
    } catch {
      // ignore KV write quota errors silently
    }
  }
}

async function getEdgeStats(env: Env) {
  const analytics = await readAnalytics(env);
  const cutoff = Date.now() - 5 * 60_000;
  for (const [k, ts] of isolateActiveVisitors) {
    if (ts < cutoff) isolateActiveVisitors.delete(k);
  }
  const today = getIstDateKey();
  return {
    totalUniqueUsers: analytics.uniqueBaseCount + analytics.recentVisitorHashes.length,
    todayUniqueUsers: analytics.todayDate === today ? analytics.todayVisitorHashes.length : 0,
    activeNow: isolateActiveVisitors.size,
    totalVisits: analytics.totalVisits,
  };
}

function jsonResponse(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
  });
}

function sanitizeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed.replace(/^\/+/, '')}`;
  try {
    const u = new URL(candidate);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

function sanitizeImageSource(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/logos/') || trimmed.startsWith('/src/assets/') || trimmed.startsWith('/assets/')) {
    return trimmed;
  }
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return trimmed;
  }
  try {
    const u = new URL(trimmed);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

const VALID_COVER_PRESET_KEYS = new Set([
  'emerald',
  'silver',
  'teal',
  'red',
  'gold',
  'amber',
  'blue',
  'purple',
  'pink',
  'fire',
]);

function sanitizeCoverColor(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === 'auto') return null;
  if (VALID_COVER_PRESET_KEYS.has(trimmed)) return trimmed;
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(trimmed)) return trimmed.toLowerCase();
  return null;
}

const RESERVED_TG_SEGMENTS = new Set(['s', 'joinchat', 'addstickers', 'addemoji', 'proxy', 'socks', 'iv', 'share', 'c', 'bg', 'login', 'contact']);
let isolateTelegramStats: { key: string; stats: TelegramStats; fetchedAt: number } | null = null;

function extractTelegramUsernameEdge(telegramUrl: string | null | undefined): string | null {
  if (!telegramUrl || typeof telegramUrl !== 'string') return null;
  const trimmed = telegramUrl.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    const h = u.hostname.toLowerCase();
    if (h !== 't.me' && h !== 'www.t.me' && h !== 'telegram.me' && h !== 'telegram.dog') return null;
    const parts = u.pathname.split('/').filter(Boolean);
    if (!parts.length) return null;
    const first = parts[0] === 's' && parts[1] ? parts[1] : parts[0];
    if (!first || first.startsWith('+') || RESERVED_TG_SEGMENTS.has(first.toLowerCase())) return null;
    return /^[a-zA-Z0-9_]{3,64}$/.test(first) ? first : null;
  } catch {
    return null;
  }
}

function formatSubscriberDisplayEdge(raw: string): { count: number | null; formatted: string | null } {
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (!cleaned) return { count: null, formatted: null };
  const compactMatch = cleaned.match(/^(\d+(?:\.\d+)?)\s*([kmb])\+?$/i);
  if (compactMatch) {
    const num = Number(compactMatch[1]);
    const suffix = compactMatch[2].toUpperCase();
    const mult = suffix === 'M' ? 1_000_000 : suffix === 'B' ? 1_000_000_000 : 1_000;
    return { count: Math.round(num * mult), formatted: `${compactMatch[1]}${suffix}` };
  }
  const digitsOnly = cleaned.replace(/[,\s+]/g, '');
  if (/^\d+$/.test(digitsOnly)) {
    const num = Number(digitsOnly);
    if (Number.isFinite(num) && num >= 0) {
      return { count: num, formatted: `${num.toLocaleString('en-US')}${cleaned.endsWith('+') ? '+' : ''}` };
    }
  }
  return { count: null, formatted: cleaned.slice(0, 24) };
}

function parseTelegramHtmlEdge(html: string): { count: number; formatted: string } | null {
  const extraMatch = html.match(/<div\s+class=["']tgme_page_extra["'][^>]*>([\s\S]*?)<\/div>/i);
  if (extraMatch?.[1]) {
    const plain = extraMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const m = plain.match(/([\d\s.,]+[kmb]?)\s*(?:subscribers?|members?)/i);
    if (m?.[1]) {
      const p = formatSubscriberDisplayEdge(m[1]);
      if (p.count && p.formatted) return { count: p.count, formatted: p.formatted };
    }
  }
  for (const block of html.matchAll(/<div\s+class=["']tgme_channel_info_counter["'][^>]*>([\s\S]*?)<\/div>/gi)) {
    const plain = block[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const m = plain.match(/([\d\s.,]+[kmb]?)\s*(?:subscribers?|members?)/i);
    if (m?.[1]) {
      const p = formatSubscriberDisplayEdge(m[1]);
      if (p.count && p.formatted) return { count: p.count, formatted: p.formatted };
    }
  }
  return null;
}

function buildManualTelegramStatsEdge(db: DatabaseState): TelegramStats {
  const username = extractTelegramUsernameEdge(db.socialLinks.telegram);
  const manual = db.telegramSubscribers?.trim() || '';
  if (manual) {
    const parsed = formatSubscriberDisplayEdge(manual);
    if (parsed.formatted) {
      return { subscribers: parsed.count, formatted: parsed.formatted, isLive: false, username };
    }
  }
  return { subscribers: null, formatted: null, isLive: false, username };
}

async function resolveEdgeTelegramStats(db: DatabaseState, forceFresh = false): Promise<TelegramStats> {
  const tgUrl = db.socialLinks.telegram?.trim() || '';
  const manual = db.telegramSubscribers?.trim() || '';
  const key = `${tgUrl}|${manual}`;
  if (!forceFresh && isolateTelegramStats && isolateTelegramStats.key === key && Date.now() - isolateTelegramStats.fetchedAt < 60_000) {
    return isolateTelegramStats.stats;
  }
  const username = extractTelegramUsernameEdge(tgUrl);
  let resolved: TelegramStats | null = null;
  if (username) {
    for (const target of [`https://t.me/${username}`, `https://t.me/s/${username}`]) {
      try {
        const res = await fetch(target, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          },
        });
        if (res.ok) {
          const parsed = parseTelegramHtmlEdge(await res.text());
          if (parsed) {
            resolved = { subscribers: parsed.count, formatted: parsed.formatted, isLive: true, username };
            break;
          }
        }
      } catch {
        // fallback below
      }
    }
  }
  if (!resolved) resolved = buildManualTelegramStatsEdge(db);
  isolateTelegramStats = { key, stats: resolved, fetchedAt: Date.now() };
  return resolved;
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function signToken(email: string, secret: string): Promise<string> {
  const exp = Date.now() + 7 * 24 * 60 * 60 * 1000;
  const payload = btoa(JSON.stringify({ email, exp }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  const sigHex = await sha256Hex(`${payload}.${secret}`);
  return `${payload}.${sigHex}`;
}

async function verifyToken(token: string, secret: string): Promise<{ email: string } | null> {
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = await sha256Hex(`${payload}.${secret}`);
  if (sig !== expected) return null;
  try {
    const pad = payload.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = JSON.parse(atob(pad)) as { email?: string; exp?: number };
    if (!decoded.email || typeof decoded.exp !== 'number' || decoded.exp <= Date.now()) {
      return null;
    }
    return { email: decoded.email };
  } catch {
    return null;
  }
}

async function verifyFirebaseAdminIdToken(token: string): Promise<{ email: string } | null> {
  if (!token || token.length < 40 || token.length > 8192 || token.split('.').length !== 3) {
    return null;
  }
  const cacheKey = await sha256Hex(token);
  const now = Date.now();
  const cached = verifiedFirebaseAdminCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return { email: cached.email };
  }
  if (cached) {
    verifiedFirebaseAdminCache.delete(cacheKey);
  }
  const apiKey = typeof firebaseConfig?.apiKey === 'string' ? firebaseConfig.apiKey.trim() : '';
  if (!apiKey) return null;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    let res: Response;
    try {
      res = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken: token }),
          signal: controller.signal,
        },
      );
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) return null;
    const data = (await res.json()) as {
      users?: Array<{ email?: string; emailVerified?: boolean; disabled?: boolean }>;
    };
    const user = Array.isArray(data.users) ? data.users[0] : undefined;
    const email = typeof user?.email === 'string' ? user.email.trim().toLowerCase() : '';
    if (!user || user.emailVerified !== true || user.disabled === true) {
      return null;
    }
    if (!PRIMARY_ADMIN_EMAILS.has(email)) {
      return null;
    }
    if (verifiedFirebaseAdminCache.size >= 100) {
      const oldestKey = verifiedFirebaseAdminCache.keys().next().value;
      if (oldestKey) verifiedFirebaseAdminCache.delete(oldestKey);
    }
    verifiedFirebaseAdminCache.set(cacheKey, { email, expiresAt: now + 300_000 });
    return { email };
  } catch {
    return null;
  }
}

async function signEdgeReceipt(
  kind: 'react' | 'vote',
  msgId: string,
  value: string,
  secret: string,
): Promise<string> {
  const payload = btoa(JSON.stringify({ k: kind, m: msgId, v: value }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  const sig = (await sha256Hex(`eng:${payload}.${secret}`)).slice(0, 22);
  return `${payload}.${sig}`;
}

async function verifyEdgeReceipt(
  token: unknown,
  expectedKind: 'react' | 'vote',
  expectedMsgId: string,
  secret: string,
): Promise<string | null> {
  if (typeof token !== 'string' || !token) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = (await sha256Hex(`eng:${payload}.${secret}`)).slice(0, 22);
  if (sig !== expected) return null;
  try {
    const pad = payload.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = JSON.parse(atob(pad)) as { k?: string; m?: string; v?: string };
    if (decoded.k !== expectedKind || decoded.m !== expectedMsgId || typeof decoded.v !== 'string') {
      return null;
    }
    return decoded.v;
  } catch {
    return null;
  }
}

export async function onRequest(context: {
  request: Request;
  env: Env;
  waitUntil?: (p: Promise<unknown>) => void;
}): Promise<Response> {
  try {
  const { request, env } = context;
  const waitUntilFn = typeof context.waitUntil === 'function' ? context.waitUntil.bind(context) : undefined;
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  const origin = url.origin;
  const secret = env.SESSION_SECRET?.trim() || 'gb-study-edge-default-secret';

  if (path.startsWith('/api/app-frame/')) {
    const match = path.match(/^\/api\/app-frame\/([^/]+)\/(\d+)(\/.*)?$/);
    if (!match) {
      return jsonResponse({ error: 'Invalid app frame route.' }, 400);
    }

    let appId = '';
    try {
      appId = decodeURIComponent(match[1]);
    } catch {
      return jsonResponse({ error: 'Invalid app id.' }, 400);
    }
    const slotParam = match[2];
    const hasTrailingSubpath = Boolean(match[3]);
    const subPath = match[3] || '/';

    let matchedApp: AppItem | undefined;
    try {
      const catalog = await resolveEdgePublicCatalog(env, origin, false);
      matchedApp = catalog.payload.apps.find((a) => a.id === appId);
    } catch {
      // ignore catalog lookup failure
    }
    if (!matchedApp) {
      const db = await readDb(env, origin);
      matchedApp = db.apps.find((a) => a.id === appId);
    }

    const resolved = resolveAppFrameTarget(matchedApp, slotParam);
    if (!resolved) {
      return new Response('App frame unavailable.', { status: 404 });
    }

    const framePrefix = `/api/app-frame/${encodeURIComponent(appId)}/${resolved.slot}`;
    if (!hasTrailingSubpath && method === 'GET') {
      return new Response(null, {
        status: 302,
        headers: { location: `${framePrefix}/${url.search}` },
      });
    }

    if (method === 'OPTIONS') {
      return new Response(null, { status: 204 });
    }

    const upstreamUrl = buildUpstreamFrameTargetUrl(resolved.baseUrl, subPath, url.search);
    const upstreamOrigin = resolved.baseUrl.origin;

    const forwardHeaders = new Headers();
    forwardHeaders.set('origin', upstreamOrigin);
    forwardHeaders.set('referer', `${upstreamOrigin}/`);
    forwardHeaders.set(
      'user-agent',
      request.headers.get('user-agent') ||
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    );

    for (const name of [
      'accept',
      'accept-language',
      'content-type',
      'range',
      'if-none-match',
      'if-modified-since',
      'authorization',
    ]) {
      const v = request.headers.get(name);
      if (v) forwardHeaders.set(name, v);
    }
    request.headers.forEach((v, k) => {
      if (isSafeForwardXHeader(k) && v) {
        forwardHeaders.set(k, v);
      }
    });
    const filteredCookie = filterInboundFrameCookies(request.headers.get('cookie'));
    if (filteredCookie) forwardHeaders.set('cookie', filteredCookie);

    const hasBody = method !== 'GET' && method !== 'HEAD';
    let bodyBuf: ArrayBuffer | undefined;
    if (hasBody) {
      const raw = await request.arrayBuffer();
      if (raw.byteLength > 0) bodyBuf = raw;
    }

    const preferSocket =
      cfWorkerBlockedApiOrigins.has(upstreamOrigin) &&
      (subPath.startsWith('/api/') || method !== 'GET');

    let upstreamRes: Response | null = preferSocket
      ? await fetchViaCloudflareSocket(upstreamUrl, method, forwardHeaders, bodyBuf)
      : null;

    if (!upstreamRes) {
      upstreamRes = await fetch(upstreamUrl.href, {
        method,
        headers: forwardHeaders,
        body: bodyBuf,
        redirect: 'manual',
      });

      if (upstreamRes.status === 403) {
        const errSnippet = await upstreamRes
          .clone()
          .text()
          .catch(() => '');
        if (/proxy\s*worker|GB\s*STUDY\s*Shield|Access\s*Denied|automated\s*scraping/i.test(errSnippet)) {
          cfWorkerBlockedApiOrigins.add(upstreamOrigin);
          const socketRes = await fetchViaCloudflareSocket(
            upstreamUrl,
            method,
            forwardHeaders,
            bodyBuf,
          );
          if (socketRes) {
            upstreamRes = socketRes;
          }
        }
      }
    }

    const outHeaders = new Headers();
    upstreamRes.headers.forEach((v, k) => {
      if (shouldCopyFrameResponseHeader(k)) {
        outHeaders.set(k, v);
      }
    });

    const locationHeader = upstreamRes.headers.get('location');
    if (locationHeader) {
      outHeaders.set(
        'location',
        rewriteUpstreamRedirectLocation(locationHeader, upstreamOrigin, framePrefix),
      );
    }

    const getSetCookie = (upstreamRes.headers as unknown as { getSetCookie?: () => string[] })
      .getSetCookie;
    const setCookies =
      typeof getSetCookie === 'function'
        ? getSetCookie.call(upstreamRes.headers)
        : upstreamRes.headers.get('set-cookie')
          ? [upstreamRes.headers.get('set-cookie') as string]
          : [];
    const isHttps = url.protocol === 'https:';
    for (const c of setCookies) {
      outHeaders.append('set-cookie', rewriteFrameSetCookie(c, framePrefix, isHttps));
    }

    if (method === 'HEAD' || upstreamRes.status === 204 || upstreamRes.status === 304) {
      return new Response(null, { status: upstreamRes.status, headers: outHeaders });
    }

    const contentType = (upstreamRes.headers.get('content-type') || '').toLowerCase();
    const isHtml = contentType.includes('text/html');
    const isCss = contentType.includes('text/css') || subPath.toLowerCase().endsWith('.css');
    const isJs =
      contentType.includes('javascript') ||
      contentType.includes('ecmascript') ||
      /\.(?:m?js)(?:$|\?)/i.test(subPath);

    if (isHtml) {
      const html = await upstreamRes.text();
      outHeaders.set('content-type', 'text/html; charset=utf-8');
      outHeaders.set('cache-control', 'no-store');
      return new Response(rewriteHtmlForFrame(html, framePrefix, upstreamOrigin), {
        status: upstreamRes.status,
        headers: outHeaders,
      });
    }

    if (isCss) {
      const css = await upstreamRes.text();
      outHeaders.set('content-type', 'text/css; charset=utf-8');
      return new Response(rewriteCssForFrame(css, framePrefix), {
        status: upstreamRes.status,
        headers: outHeaders,
      });
    }

    if (isJs) {
      const js = await upstreamRes.text();
      outHeaders.set('content-type', 'application/javascript; charset=utf-8');
      return new Response(rewriteJsForFrame(js, upstreamUrl), {
        status: upstreamRes.status,
        headers: outHeaders,
      });
    }

    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      headers: outHeaders,
    });
  }

  if (path === '/api/public/shield-handshake' && method === 'POST') {
    const proof = request.headers.get('x-gb-shield') || '';
    const [tsStr, sig] = proof.split('.');
    const ts = Number(tsStr);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!Number.isFinite(ts) || !sig || Math.abs(nowSec - ts) > 300) {
      return jsonResponse({ error: 'Bot verification failed.', challengeRequired: true }, 403);
    }
    const token = await signToken('shield-browser', secret);
    return jsonResponse({ ok: true, token });
  }

  if (path === '/api/public/events' && method === 'GET') {
    return new Response('event: edge\ndata: {"edge":true}\n\n', {
      status: 200,
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        'cdn-cache-control': 'no-store',
      },
    });
  }

  if (path === '/api/public/catalog' && method === 'GET') {
    const forceFresh = url.searchParams.get('fresh') === '1' || url.searchParams.has('_ts');
    const { payload } = await resolveEdgePublicCatalog(env, origin, forceFresh);
    const finalPayload: PublicCatalogCachePayload = {
      ...payload,
      messages: [],
    };
    const payloadStr = JSON.stringify(finalPayload);
    const etag = `"cat-${(await sha256Hex(payloadStr)).slice(0, 20)}"`;
    const cacheHeader = 'no-store, no-cache, must-revalidate';
    const cdnHeader = 'no-store';

    if (!forceFresh && request.headers.get('if-none-match') === etag) {
      return new Response(null, {
        status: 304,
        headers: {
          etag,
          'cache-control': cacheHeader,
          'cdn-cache-control': cdnHeader,
          'x-gb-catalog-source': payload.source,
        },
      });
    }
    return new Response(payloadStr, {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        etag,
        'cache-control': cacheHeader,
        'cdn-cache-control': cdnHeader,
        'x-gb-catalog-source': payload.source,
      },
    });
  }

  if (path === '/api/public/catalog-purge' && method === 'POST') {
    const ua = request.headers.get('user-agent') || '';
    if (!ua) {
      return jsonResponse({ error: 'Blocked' }, 403);
    }
    let force = false;
    try {
      const body = (await request.json()) as { force?: unknown };
      force = body?.force === true;
    } catch {
      force = false;
    }
    const now = Date.now();
    if (!force && now - lastPurgeFetchAt < PURGE_COOLDOWN_MS && isolateLiveCatalog) {
      return jsonResponse({
        ok: true,
        refreshed: false,
        cooldown: true,
        appsCount: isolateLiveCatalog.payload.apps.length,
      });
    }
    lastPurgeFetchAt = now;
    try {
      const cache = (caches as unknown as { default?: Cache })?.default;
      if (cache) await cache.delete(new Request(`${origin}/__edge_catalog/live-v2`));
    } catch {
      // ignore delete errors
    }
    const { payload, fromBackup } = await resolveEdgePublicCatalog(env, origin, true);
    return jsonResponse({
      ok: true,
      refreshed: !fromBackup,
      appsCount: payload.apps.length,
      source: payload.source,
    });
  }

  if (path === '/api/public/bootstrap' && method === 'GET') {
    const db = await readDb(env, origin);
    const publicApps = [...db.apps].sort((a, b) => a.sort_order - b.sort_order).map(toPublicApp);
    const publicStreamApps = [...(db.streamApps ?? [])]
      .sort((a, b) => a.sort_order - b.sort_order)
      .map(toPublicStreamApp);
    const publicSlides = [...db.sliderPhotos].sort((a, b) => a.sort_order - b.sort_order).map(toPublicSlide);
    const embedPolicies: Record<string, EdgeEmbedPolicy> = {};
    const gbStreamPolicy = isolateEmbedPolicies.get('https://gbstream.pages.dev/');
    if (gbStreamPolicy) embedPolicies['https://gbstream.pages.dev/'] = gbStreamPolicy.policy;
    for (const app of db.apps) {
      for (const u of [app.app_url, app.app_url_2, app.app_url_3, app.app_url_4]) {
        const key = u?.trim();
        if (!key) continue;
        const cached = isolateEmbedPolicies.get(key);
        if (cached) embedPolicies[key] = cached.policy;
      }
    }
    const telegramStats =
      isolateTelegramStats && isolateTelegramStats.key === `${db.socialLinks.telegram}|${db.telegramSubscribers || ''}`
        ? isolateTelegramStats.stats
        : buildManualTelegramStatsEdge(db);
    const payloadStr = JSON.stringify({
      apps: publicApps,
      streamApps: publicStreamApps,
      sliderPhotos: publicSlides,
      socialLinks: db.socialLinks,
      headerTitle: db.siteBranding.header_title || '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘',
      messages: [],
      embedPolicies,
      telegramStats,
    });
    const etag = `"${(await sha256Hex(payloadStr)).slice(0, 24)}"`;
    if (request.headers.get('if-none-match') === etag) {
      return new Response(null, {
        status: 304,
        headers: {
          etag,
          'cache-control': 'no-cache, must-revalidate',
          'cdn-cache-control': 'no-store',
        },
      });
    }
    return new Response(payloadStr, {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        etag,
        'cache-control': 'no-cache, must-revalidate',
        'cdn-cache-control': 'no-store',
      },
    });
  }

  if (path.startsWith('/api/public/media/app/') && method === 'GET') {
    const id = decodeURIComponent(path.slice('/api/public/media/app/'.length));
    const reqVersion = url.searchParams.get('v')?.trim() || '';
    const db = await readDb(env, origin);
    const item = db.apps.find((a) => a.id === id);
    let resolved = item ? resolveUpgradedAppLogo(item.id, item.logo_url) : null;

    const needsLiveFetch =
      !resolved ||
      (resolved === '/logos/physics-w-logo.jpg' && id !== 'dc17d565-e07c-4aaa-aef7-2b8c198190dd') ||
      (reqVersion && resolved.startsWith('data:image/') && fnv1aHash(resolved) !== reqVersion) ||
      (!resolved.startsWith('data:image/') && !resolved.startsWith('/'));

    if (needsLiveFetch) {
      try {
        const docRes = await fetch(`${FIRESTORE_DOCS_BASE}/apps/${encodeURIComponent(id)}`, {
          headers: { Accept: 'application/json' },
        });
        if (docRes.ok) {
          const docJson = (await docRes.json()) as { fields?: Record<string, any> };
          const fields = decodeFirestoreFields(docJson.fields);
          const freshApp = normalizeRestApp(fields, id);
          if (freshApp.logo_url) {
            resolved = resolveUpgradedAppLogo(freshApp.id, freshApp.logo_url);
          }
        }
      } catch {
        // fallback to KV/snapshot entry
      }
    }

    if (resolved && resolved.startsWith('/')) {
      return new Response(null, {
        status: 302,
        headers: {
          location: resolved,
          'cache-control': 'no-store',
        },
      });
    }
    const decoded = decodeDataImageUrl(resolved);
    if (!decoded) return new Response(null, { status: 404 });
    return new Response(decoded.bytes, {
      status: 200,
      headers: {
        'content-type': decoded.contentType,
        'cache-control': 'public, max-age=31536000, immutable',
        'cdn-cache-control': 'public, max-age=31536000, immutable',
      },
    });
  }

  if (path.startsWith('/api/public/media/stream/') && method === 'GET') {
    const id = decodeURIComponent(path.slice('/api/public/media/stream/'.length));
    const db = await readDb(env, origin);
    const item = (db.streamApps ?? []).find((s) => s.id === id);
    const decoded = decodeDataImageUrl(item?.icon_url);
    if (!decoded) return new Response(null, { status: 404 });
    return new Response(decoded.bytes, {
      status: 200,
      headers: {
        'content-type': decoded.contentType,
        'cache-control': 'public, max-age=31536000, immutable',
        'cdn-cache-control': 'public, max-age=31536000, immutable',
      },
    });
  }

  if (path.startsWith('/api/public/media/slide/') && method === 'GET') {
    const id = decodeURIComponent(path.slice('/api/public/media/slide/'.length));
    const db = await readDb(env, origin);
    const slide = db.sliderPhotos.find((s) => s.id === id);
    const decoded = decodeDataImageUrl(slide?.image_data);
    if (!decoded) return new Response(null, { status: 404 });
    return new Response(decoded.bytes, {
      status: 200,
      headers: {
        'content-type': decoded.contentType,
        'cache-control': 'public, max-age=31536000, immutable',
        'cdn-cache-control': 'public, max-age=31536000, immutable',
      },
    });
  }

  if (path.startsWith('/api/public/media/message/') && method === 'GET') {
    const id = decodeURIComponent(path.slice('/api/public/media/message/'.length));
    const db = await readDb(env, origin);
    let msg = db.messages.find((m) => m.id === id);
    if (!msg || !msg.image_data?.startsWith('data:image/')) {
      try {
        const res = await fetch(`${FIRESTORE_DOCS_BASE}/messages/${encodeURIComponent(id)}`, {
          headers: { Accept: 'application/json' },
        });
        if (res.ok) {
          const docJson = (await res.json()) as { fields?: Record<string, any> };
          const fields = decodeFirestoreFields(docJson.fields);
          msg = normalizeRestMessage(fields, id);
        }
      } catch {
        // ignore fallback lookup error
      }
    }
    const decoded = decodeDataImageUrl(msg?.image_data);
    if (!decoded) return new Response(null, { status: 404 });
    return new Response(decoded.bytes, {
      status: 200,
      headers: {
        'content-type': decoded.contentType,
        'cache-control': 'public, max-age=31536000, immutable',
        'cdn-cache-control': 'public, max-age=31536000, immutable',
      },
    });
  }

  if (path.startsWith('/api/public/apps/') && method === 'GET') {
    const id = decodeURIComponent(path.slice('/api/public/apps/'.length));
    const db = await readDb(env, origin);
    const app = db.apps.find((a) => a.id === id);
    return app ? jsonResponse({ app: toPublicApp(app) }) : jsonResponse({ error: 'App nahi mila.' }, 404);
  }

  if (path === '/api/public/telegram-stats' && method === 'GET') {
    const db = await readDb(env, origin);
    const telegramStats = await resolveEdgeTelegramStats(db);
    return jsonResponse({ telegramStats }, 200, { 'cache-control': 'public, max-age=30' });
  }

  if (path === '/api/public/embed-check' && method === 'GET') {
    const targetUrl = url.searchParams.get('url')?.trim() || '';
    const currentOrigin = url.searchParams.get('origin')?.trim() || origin;
    if (!targetUrl) return jsonResponse({ embeddable: true });
    const cachedPolicy = isolateEmbedPolicies.get(targetUrl);
    if (cachedPolicy && Date.now() - cachedPolicy.checkedAt < EMBED_POLICY_TTL_MS) {
      return jsonResponse({ embeddable: cachedPolicy.embeddable }, 200, {
        'cache-control': 'public, max-age=300',
      });
    }
    try {
      const parsed = new URL(targetUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return jsonResponse({ embeddable: true });
      }
      const h = parsed.hostname.toLowerCase();
      if (
        h === 'localhost' ||
        h === '127.0.0.1' ||
        h === '::1' ||
        h === '0.0.0.0' ||
        h.endsWith('.local') ||
        h.endsWith('.internal') ||
        /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)
      ) {
        return jsonResponse({ embeddable: true });
      }
      if (parsed.origin.toLowerCase() === currentOrigin.toLowerCase()) {
        return jsonResponse({ embeddable: true });
      }
      const res = await fetch(parsed.href, {
        method: 'HEAD',
        redirect: 'follow',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
        },
      });
      const xfoHeader = res.headers.get('x-frame-options');
      const cspHeader = res.headers.get('content-security-policy');
      const xfo = (xfoHeader || '').toUpperCase();
      const csp = cspHeader || '';
      const faMatch = csp.match(/(?:^|;)\s*frame-ancestors\s+([^;]+)/i);
      let embeddable = true;
      if (faMatch) {
        const tokens = faMatch[1].trim().split(/\s+/).map((t) => t.replace(/^['"]|['"]$/g, '').toLowerCase());
        const cur = new URL(currentOrigin);
        embeddable = tokens.some((tok) => {
          if (tok === '*') return true;
          if (tok === 'none') return false;
          if (tok === 'self') return parsed.origin.toLowerCase() === currentOrigin.toLowerCase();
          const m = tok.match(/^(https?):\/\/(.+)$/);
          const pat = (m ? m[2] : tok).split('/')[0].split(':')[0];
          if (m && `${m[1]}:` !== cur.protocol) return false;
          const re = new RegExp(`^${pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i');
          return re.test(cur.hostname);
        });
      } else if (xfo.includes('DENY') || xfo.includes('SAMEORIGIN')) {
        embeddable = false;
      }
      isolateEmbedPolicies.set(targetUrl, {
        embeddable,
        policy: { xfo: xfoHeader, csp: faMatch ? `frame-ancestors ${faMatch[1].trim()}` : null },
        checkedAt: Date.now(),
      });
      return jsonResponse({ embeddable }, 200, { 'cache-control': 'public, max-age=300' });
    } catch {
      return jsonResponse({ embeddable: true });
    }
  }

  if (path === '/api/public/assign-link' && method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { appId?: string };
    if (body.appId === 'gb-stream') return jsonResponse({ slot: 1 });
    const db = await readDb(env, origin);
    const item = db.apps.find((a) => a.id === body.appId);
    if (!item) return jsonResponse({ error: 'App not found' }, 404);
    const slots = [item.app_url, item.app_url_2, item.app_url_3, item.app_url_4]
      .map((u, i) => (u?.trim() ? i + 1 : 0))
      .filter((s) => s > 0);
    const chosen = slots.length ? slots[Math.floor(Math.random() * slots.length)] : 1;
    return jsonResponse({ slot: chosen });
  }

  if (path === '/api/public/visit' && method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { visitorId?: string };
    const vid =
      typeof body.visitorId === 'string' && body.visitorId.trim()
        ? body.visitorId.trim().slice(0, 64)
        : request.headers.get('cf-connecting-ip') || 'anon';
    await recordEdgeVisit(env, vid);
    return jsonResponse({ ok: true });
  }

  async function resolveActiveEdgeMessages(env: Env, origin: string): Promise<AdminMessage[]> {
    const [catalogRes, db] = await Promise.all([
      resolveEdgePublicCatalog(env, origin, false),
      readDb(env, origin),
    ]);
    const rawList =
      catalogRes.payload.messages.length > 0 ? catalogRes.payload.messages : db.messages;
    return ensurePermanentMessages(rawList);
  }

  if (path === '/api/public/messages/stats' && method === 'GET') {
    return jsonResponse({ stats: {} }, 200, {
      'cache-control': 'no-store',
      'cdn-cache-control': 'no-store',
    });
  }

  if (path === '/api/public/messages' && method === 'GET') {
    return jsonResponse(
      {
        messages: [],
        likedIds: [],
        userReactions: {},
        userVotes: {},
      },
      200,
      { 'cache-control': 'no-store', 'cdn-cache-control': 'no-store' },
    );
  }

  if (path.startsWith('/api/public/messages/') && path.endsWith('/react') && method === 'POST') {
    const msgId = decodeURIComponent(
      path.slice('/api/public/messages/'.length, -'/react'.length),
    );
    const body = (await request.json().catch(() => ({}))) as {
      reaction?: string | null;
      visitorId?: string;
      prevReceipt?: string | null;
    };
    const [messagesList, likesStore] = await Promise.all([
      resolveActiveEdgeMessages(env, origin),
      readMessageLikes(env),
    ]);
    let target = messagesList.find((m) => m.id === msgId);
    if (!target) {
      const freshCatalog = await resolveEdgePublicCatalog(env, origin, true);
      target = freshCatalog.payload.messages.find((m) => m.id === msgId);
      if (!target) return jsonResponse({ error: 'Message nahi mila.' }, 404);
    }

    const requested = typeof body.reaction === 'string' ? body.reaction : null;
    if (requested !== null && !(MESSAGE_REACTION_KEYS as string[]).includes(requested)) {
      return jsonResponse({ error: 'Invalid reaction emoji.' }, 400);
    }

    const visitorRaw =
      typeof body.visitorId === 'string' && body.visitorId.trim()
        ? body.visitorId.trim().slice(0, 64)
        : request.headers.get('cf-connecting-ip') || 'anon';
    const vHash = (await sha256Hex(visitorRaw)).slice(0, 12);

    const rVoters = { ...(likesStore.reactionVoters[msgId] ?? {}) };
    const rBase = { ...(likesStore.reactionBaseCounts[msgId] ?? {}) };
    const current = rVoters[vHash];
    if (!pendingReactionVoterOps[msgId]) pendingReactionVoterOps[msgId] = {};

    if (current) {
      if (!requested || current === requested) {
        delete rVoters[vHash];
        pendingReactionVoterOps[msgId][vHash] = null;
      } else {
        rVoters[vHash] = requested as MessageReactionKey;
        pendingReactionVoterOps[msgId][vHash] = requested as MessageReactionKey;
      }
    } else {
      const prevCompacted = await verifyEdgeReceipt(body.prevReceipt, 'react', msgId, secret);
      if (prevCompacted && (MESSAGE_REACTION_KEYS as string[]).includes(prevCompacted)) {
        const prevKey = prevCompacted as MessageReactionKey;
        if ((rBase[prevKey] ?? 0) > 0) {
          rBase[prevKey] = Math.max(0, (rBase[prevKey] ?? 0) - 1);
          if (rBase[prevKey] === 0) delete rBase[prevKey];
          recordReactionDelta(msgId, prevKey, -1);
        }
        if (requested && requested !== prevCompacted) {
          rVoters[vHash] = requested as MessageReactionKey;
          pendingReactionVoterOps[msgId][vHash] = requested as MessageReactionKey;
        }
      } else if (requested) {
        rVoters[vHash] = requested as MessageReactionKey;
        pendingReactionVoterOps[msgId][vHash] = requested as MessageReactionKey;
      }
    }

    const entries = Object.entries(rVoters);
    if (entries.length > 5000) {
      for (const [key, emoji] of entries.slice(0, 2000)) {
        rBase[emoji] = (rBase[emoji] ?? 0) + 1;
        delete rVoters[key];
      }
    }

    likesStore.reactionVoters[msgId] = rVoters;
    likesStore.reactionBaseCounts[msgId] = rBase;

    const legacyVoters = Array.isArray(likesStore.voters[msgId]) ? [...likesStore.voters[msgId]] : [];
    if (rVoters[vHash]) {
      if (!legacyVoters.includes(vHash)) legacyVoters.push(vHash);
    } else {
      const pos = legacyVoters.indexOf(vHash);
      if (pos >= 0) legacyVoters.splice(pos, 1);
    }
    likesStore.voters[msgId] = legacyVoters;

    await persistMessageEngagementStore(env, likesStore, waitUntilFn);
    const updatedMsg = toPublicMessage(overlayEdgeMessageEngagement(target, likesStore));
    const activeReaction = rVoters[vHash] ?? null;
    return jsonResponse(
      {
        message: updatedMsg,
        likedIds: getLikedIdsFromStore(messagesList, likesStore, vHash),
        userReactions: getUserReactionsFromStore(messagesList, likesStore, vHash),
        userVotes: getUserVotesFromStore(messagesList, likesStore, vHash),
        reactionReceipt: activeReaction
          ? await signEdgeReceipt('react', msgId, activeReaction, secret)
          : null,
      },
      200,
      { 'cache-control': 'no-store', 'cdn-cache-control': 'no-store' },
    );
  }

  if (path.startsWith('/api/public/messages/') && path.endsWith('/vote') && method === 'POST') {
    const msgId = decodeURIComponent(
      path.slice('/api/public/messages/'.length, -'/vote'.length),
    );
    const body = (await request.json().catch(() => ({}))) as {
      optionId?: string;
      visitorId?: string;
      prevReceipt?: string | null;
    };
    const [messagesList, likesStore] = await Promise.all([
      resolveActiveEdgeMessages(env, origin),
      readMessageLikes(env),
    ]);
    let target = messagesList.find((m) => m.id === msgId);
    if (!target) {
      const freshCatalog = await resolveEdgePublicCatalog(env, origin, true);
      target = freshCatalog.payload.messages.find((m) => m.id === msgId);
      if (!target) return jsonResponse({ error: 'Poll post nahi mila.' }, 404);
    }

    const baseMsg = overlayEdgeMessageEngagement(target, likesStore);
    if (!baseMsg.poll || baseMsg.poll.options.length < 2) {
      return jsonResponse({ error: 'Is post par koi active poll nahi hai.' }, 400);
    }
    const optionId = typeof body.optionId === 'string' ? body.optionId.trim() : '';
    if (!baseMsg.poll.options.some((opt) => opt.id === optionId)) {
      return jsonResponse({ error: 'Valid poll option select karein.' }, 400);
    }

    const visitorRaw =
      typeof body.visitorId === 'string' && body.visitorId.trim()
        ? body.visitorId.trim().slice(0, 64)
        : request.headers.get('cf-connecting-ip') || 'anon';
    const vHash = (await sha256Hex(visitorRaw)).slice(0, 12);

    const pVoters = { ...(likesStore.pollVoters[msgId] ?? {}) };
    const pBase = { ...(likesStore.pollBaseCounts[msgId] ?? {}) };
    if (!pendingPollVoterOps[msgId]) pendingPollVoterOps[msgId] = {};

    if (!pVoters[vHash]) {
      const prevCompacted = await verifyEdgeReceipt(body.prevReceipt, 'vote', msgId, secret);
      if (prevCompacted && prevCompacted !== optionId && (pBase[prevCompacted] ?? 0) > 0) {
        pBase[prevCompacted] = Math.max(0, (pBase[prevCompacted] ?? 0) - 1);
        recordPollDelta(msgId, prevCompacted, -1);
      }
    }
    pVoters[vHash] = optionId;
    pendingPollVoterOps[msgId][vHash] = optionId;

    const entries = Object.entries(pVoters);
    if (entries.length > 5000) {
      for (const [key, votedOpt] of entries.slice(0, 2000)) {
        pBase[votedOpt] = (pBase[votedOpt] ?? 0) + 1;
        delete pVoters[key];
      }
    }

    likesStore.pollVoters[msgId] = pVoters;
    likesStore.pollBaseCounts[msgId] = pBase;
    await persistMessageEngagementStore(env, likesStore, waitUntilFn);

    const updatedMsg = toPublicMessage(overlayEdgeMessageEngagement(target, likesStore));
    return jsonResponse(
      {
        message: updatedMsg,
        userReactions: getUserReactionsFromStore(messagesList, likesStore, vHash),
        userVotes: getUserVotesFromStore(messagesList, likesStore, vHash),
        voteReceipt: await signEdgeReceipt('vote', msgId, optionId, secret),
      },
      200,
      { 'cache-control': 'no-store', 'cdn-cache-control': 'no-store' },
    );
  }

  if (path.startsWith('/api/public/messages/') && path.endsWith('/like') && method === 'POST') {
    const msgId = decodeURIComponent(
      path.slice('/api/public/messages/'.length, -'/like'.length),
    );
    const body = (await request.json().catch(() => ({}))) as {
      action?: string;
      visitorId?: string;
    };
    const [messagesList, likesStore] = await Promise.all([
      resolveActiveEdgeMessages(env, origin),
      readMessageLikes(env),
    ]);
    const target = messagesList.find((m) => m.id === msgId);
    if (!target) return jsonResponse({ error: 'Message nahi mila.' }, 404);
    const visitorRaw =
      typeof body.visitorId === 'string' && body.visitorId.trim()
        ? body.visitorId.trim().slice(0, 64)
        : request.headers.get('cf-connecting-ip') || 'anon';
    const vHash = (await sha256Hex(visitorRaw)).slice(0, 12);

    const voters = Array.isArray(likesStore.voters[msgId]) ? [...likesStore.voters[msgId]] : [];
    const base = typeof likesStore.baseCounts[msgId] === 'number' ? likesStore.baseCounts[msgId] : 0;
    const rVoters = { ...(likesStore.reactionVoters[msgId] ?? {}) };
    if (!pendingReactionVoterOps[msgId]) pendingReactionVoterOps[msgId] = {};

    const existingIdx = voters.indexOf(vHash);
    if (body.action === 'unlike') {
      if (existingIdx >= 0) voters.splice(existingIdx, 1);
      delete rVoters[vHash];
      pendingReactionVoterOps[msgId][vHash] = null;
    } else {
      if (existingIdx < 0) voters.push(vHash);
      rVoters[vHash] = '❤️';
      pendingReactionVoterOps[msgId][vHash] = '❤️';
    }

    likesStore.voters[msgId] = voters;
    likesStore.baseCounts[msgId] = base;
    likesStore.reactionVoters[msgId] = rVoters;
    await persistMessageEngagementStore(env, likesStore, waitUntilFn);

    const updatedMsg = toPublicMessage(overlayEdgeMessageEngagement(target, likesStore));
    return jsonResponse(
      {
        message: updatedMsg,
        liked: Boolean(rVoters[vHash]) || voters.includes(vHash),
        likedIds: getLikedIdsFromStore(messagesList, likesStore, vHash),
        userReactions: getUserReactionsFromStore(messagesList, likesStore, vHash),
        userVotes: getUserVotesFromStore(messagesList, likesStore, vHash),
      },
      200,
      { 'cache-control': 'no-store', 'cdn-cache-control': 'no-store' },
    );
  }

  // Admin auth
  if (path === '/api/admin/auth/status' && method === 'GET') {
    const db = await readDb(env, origin);
    const envPass = env.ADMIN_PASSWORD?.trim() || '';
    const authHeader = request.headers.get('authorization') || '';
    const admin = authHeader.startsWith('Bearer ')
      ? await verifyToken(authHeader.slice(7).trim(), secret)
      : null;
    return jsonResponse({
      authenticated: Boolean(admin),
      email: admin?.email ?? null,
      needsSetup: !envPass && !db.adminAuth,
      kvBound: Boolean(env.GB_STUDY_KV),
    });
  }

  if (path === '/api/admin/auth/setup' && method === 'POST') {
    const db = await readDb(env, origin);
    const envPass = env.ADMIN_PASSWORD?.trim() || '';
    if (envPass || db.adminAuth) {
      return jsonResponse({ error: 'Admin account pehle se set hai. Sign in karein.' }, 409);
    }
    const body = (await request.json().catch(() => ({}))) as { email?: string; password?: string };
    const email = (body.email || '').trim().toLowerCase();
    const password = body.password || '';
    if (!email || !email.includes('@') || password.length < 6) {
      return jsonResponse({ error: 'Valid email aur kam se kam 6 character password enter karein.' }, 400);
    }
    const salt = crypto.randomUUID().replace(/-/g, '');
    const passwordHash = await sha256Hex(`${salt}:${password}`);
    db.adminAuth = { email, salt, passwordHash };
    await writeDb(env, db);
    return jsonResponse({ token: await signToken(email, secret), email });
  }

  if (path === '/api/admin/auth/login' && method === 'POST') {
    const db = await readDb(env, origin);
    const body = (await request.json().catch(() => ({}))) as { email?: string; password?: string };
    const email = (body.email || '').trim().toLowerCase();
    const password = body.password || '';
    const envPass = env.ADMIN_PASSWORD?.trim() || '';
    const envEmail = env.ADMIN_EMAIL?.trim().toLowerCase() || '';

    if (envPass) {
      if ((envEmail && email !== envEmail) || password !== envPass) {
        return jsonResponse({ error: 'Email ya password sahi nahi hai.' }, 401);
      }
      return jsonResponse({ token: await signToken(email || envEmail || 'admin@gbstudy.local', secret), email });
    }
    if (!db.adminAuth) {
      return jsonResponse({ error: 'Pehle admin account setup karein.' }, 400);
    }
    const candidateHash = await sha256Hex(`${db.adminAuth.salt}:${password}`);
    if (email !== db.adminAuth.email || candidateHash !== db.adminAuth.passwordHash) {
      return jsonResponse({ error: 'Email ya password sahi nahi hai.' }, 401);
    }
    return jsonResponse({ token: await signToken(db.adminAuth.email, secret), email: db.adminAuth.email });
  }

  // Protected Admin Routes
  if (path.startsWith('/api/admin/')) {
    const authHeader = request.headers.get('authorization') || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const admin = bearer
      ? (await verifyToken(bearer, secret)) ?? (await verifyFirebaseAdminIdToken(bearer))
      : null;
    if (!admin) return jsonResponse({ error: 'Admin authentication required.' }, 401);

    const db = await readDb(env, origin);

    if (path === '/api/admin/workspace' && method === 'GET') {
      const [likesStore, stats, telegramStats] = await Promise.all([
        readMessageLikes(env),
        getEdgeStats(env),
        resolveEdgeTelegramStats(db),
      ]);
      return jsonResponse({
        apps: [...db.apps].sort((a, b) => a.sort_order - b.sort_order),
        streamApps: [...(db.streamApps ?? [])].sort((a, b) => a.sort_order - b.sort_order),
        linkCounters: db.linkCounters,
        headerTitle: db.siteBranding.header_title,
        socialLinks: db.socialLinks,
        telegramSubscribers: db.telegramSubscribers ?? '',
        telegramStats,
        sliderPhotos: [...db.sliderPhotos].sort((a, b) => a.sort_order - b.sort_order),
        messages: [],
        stats,
      });
    }

    if (path === '/api/admin/sync' && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Partial<DatabaseState> & {
        headerTitle?: string;
      };
      if (Array.isArray(body.apps) && body.apps.length > 0) {
        db.apps = body.apps;
      }
      if (Array.isArray(body.streamApps)) {
        db.streamApps = body.streamApps;
      }
      if (Array.isArray(body.sliderPhotos)) {
        db.sliderPhotos = body.sliderPhotos;
      }
      if (body.socialLinks && typeof body.socialLinks === 'object') {
        db.socialLinks = { ...db.socialLinks, ...body.socialLinks };
      }
      if (typeof body.headerTitle === 'string' && body.headerTitle.trim()) {
        db.siteBranding = {
          header_title: body.headerTitle.trim().slice(0, 64),
          updated_at: new Date().toISOString(),
        };
      }
      await writeDb(env, db);
      return jsonResponse({ ok: true });
    }

    if (path === '/api/admin/apps' && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const appUrl = sanitizeHttpUrl(body.app_url);
      if (!name) {
        return jsonResponse({ error: 'App name required hai.' }, 400);
      }
      const maxSort = db.apps.reduce((m, a) => Math.max(m, a.sort_order), -1);
      const requestedId = typeof body.id === 'string' ? body.id.trim() : '';
      const validRequestedId = /^[a-zA-Z0-9_-]{1,128}$/.test(requestedId) ? requestedId : '';
      const id =
        validRequestedId && !db.apps.some((a) => a.id === validRequestedId)
          ? validRequestedId
          : crypto.randomUUID();
      const newApp: AppItem = {
        id,
        name,
        label: '',
        description: '',
        logo_url: sanitizeImageSource(body.logo_url) ?? null,
        app_url: appUrl,
        app_url_2: sanitizeHttpUrl(body.app_url_2),
        app_url_3: sanitizeHttpUrl(body.app_url_3),
        app_url_4: sanitizeHttpUrl(body.app_url_4),
        tone: 'app-card-amber',
        ring_color: sanitizeCoverColor(body.ring_color),
        open_in_new_tab: Boolean(body.open_in_new_tab),
        sort_order: typeof body.sort_order === 'number' ? body.sort_order : maxSort + 1,
        vip_text: 'VIP',
        open_text: 'OPEN THIS APP',
        is_active: body.is_active === undefined ? true : Boolean(body.is_active),
        created_at:
          typeof body.created_at === 'string' && body.created_at
            ? body.created_at
            : new Date().toISOString(),
      };
      db.apps.push(newApp);
      db.linkCounters[id] = [0, 0, 0, 0];
      await writeDb(env, db);
      return jsonResponse({ app: newApp });
    }

    if (path.startsWith('/api/admin/apps/') && method === 'PUT') {
      const id = decodeURIComponent(path.slice('/api/admin/apps/'.length));
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
        return jsonResponse({ error: 'Invalid platform ID.' }, 400);
      }
      const idx = db.apps.findIndex((a) => a.id === id);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const appUrl = sanitizeHttpUrl(body.app_url);
      if (!name) {
        return jsonResponse({ error: 'App name required hai.' }, 400);
      }
      if (idx < 0) {
        const maxSort = db.apps.reduce((m, a) => Math.max(m, a.sort_order), -1);
        const upserted: AppItem = {
          id,
          name,
          label: '',
          description: '',
          logo_url: body.logo_url === null ? null : sanitizeImageSource(body.logo_url) ?? null,
          app_url: appUrl,
          app_url_2: sanitizeHttpUrl(body.app_url_2),
          app_url_3: sanitizeHttpUrl(body.app_url_3),
          app_url_4: sanitizeHttpUrl(body.app_url_4),
          tone: 'app-card-amber',
          ring_color: sanitizeCoverColor(body.ring_color),
          open_in_new_tab: Boolean(body.open_in_new_tab),
          sort_order: typeof body.sort_order === 'number' ? body.sort_order : maxSort + 1,
          vip_text: 'VIP',
          open_text: 'OPEN THIS APP',
          is_active: body.is_active === undefined ? true : Boolean(body.is_active),
          created_at:
            typeof body.created_at === 'string' && body.created_at
              ? body.created_at
              : new Date().toISOString(),
        };
        db.apps.push(upserted);
        if (!db.linkCounters[id]) db.linkCounters[id] = [0, 0, 0, 0];
        await writeDb(env, db);
        return jsonResponse({ app: upserted });
      }
      const cur = db.apps[idx];
      db.apps[idx] = {
        ...cur,
        name,
        logo_url: body.logo_url === null ? null : sanitizeImageSource(body.logo_url) ?? cur.logo_url,
        app_url: appUrl,
        app_url_2: sanitizeHttpUrl(body.app_url_2),
        app_url_3: sanitizeHttpUrl(body.app_url_3),
        app_url_4: sanitizeHttpUrl(body.app_url_4),
        ring_color:
          body.ring_color !== undefined
            ? sanitizeCoverColor(body.ring_color)
            : cur.ring_color ?? null,
        open_in_new_tab:
          body.open_in_new_tab !== undefined
            ? Boolean(body.open_in_new_tab)
            : Boolean(cur.open_in_new_tab),
        is_active: body.is_active !== undefined ? Boolean(body.is_active) : cur.is_active,
      };
      await writeDb(env, db);
      return jsonResponse({ app: db.apps[idx] });
    }

    if (path.startsWith('/api/admin/apps/') && method === 'DELETE') {
      return jsonResponse({ error: 'Platforms permanent hain — delete nahi kiye ja sakte.' }, 403);
    }

    if (path === '/api/admin/stream-apps' && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) return jsonResponse({ error: 'OTT platform name required hai.' }, 400);
      const list = Array.isArray(db.streamApps) ? db.streamApps : [];
      const maxSort = list.reduce((m, s) => Math.max(m, s.sort_order), -1);
      const id = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : crypto.randomUUID();
      const created: StreamPlatformItem = {
        id,
        name: name.slice(0, 120),
        category:
          (typeof body.category === 'string' && body.category.trim().toUpperCase()) || 'STREAMING',
        description:
          typeof body.description === 'string' ? body.description.trim().slice(0, 300) : '',
        icon_url: sanitizeImageSource(body.icon_url) ?? null,
        platform_url: sanitizeHttpUrl(body.platform_url),
        sort_order: typeof body.sort_order === 'number' ? body.sort_order : maxSort + 1,
        is_active: body.is_active === undefined ? true : Boolean(body.is_active),
        created_at:
          typeof body.created_at === 'string' && body.created_at
            ? body.created_at
            : new Date().toISOString(),
      };
      db.streamApps = [...list.filter((x) => x.id !== id), created];
      await writeDb(env, db);
      return jsonResponse({ streamApp: created });
    }

    if (path.startsWith('/api/admin/stream-apps/') && method === 'PUT') {
      const id = decodeURIComponent(path.slice('/api/admin/stream-apps/'.length));
      const list = Array.isArray(db.streamApps) ? db.streamApps : [];
      const idx = list.findIndex((s) => s.id === id);
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) return jsonResponse({ error: 'OTT platform name required hai.' }, 400);
      const cur = idx >= 0 ? list[idx] : null;
      const updated: StreamPlatformItem = {
        id,
        name: name.slice(0, 120),
        category:
          (typeof body.category === 'string' && body.category.trim().toUpperCase()) ||
          cur?.category ||
          'STREAMING',
        description:
          typeof body.description === 'string'
            ? body.description.trim().slice(0, 300)
            : cur?.description ?? '',
        icon_url:
          body.icon_url === null
            ? null
            : sanitizeImageSource(body.icon_url) ?? cur?.icon_url ?? null,
        platform_url:
          body.platform_url === null
            ? null
            : sanitizeHttpUrl(body.platform_url),
        sort_order:
          typeof body.sort_order === 'number' ? body.sort_order : cur?.sort_order ?? list.length,
        is_active: body.is_active !== undefined ? Boolean(body.is_active) : cur?.is_active ?? true,
        created_at: cur?.created_at ?? new Date().toISOString(),
      };
      if (idx >= 0) {
        list[idx] = updated;
      } else {
        list.push(updated);
      }
      db.streamApps = list;
      await writeDb(env, db);
      return jsonResponse({ streamApp: updated });
    }

    if (path.startsWith('/api/admin/stream-apps/') && method === 'DELETE') {
      const id = decodeURIComponent(path.slice('/api/admin/stream-apps/'.length));
      db.streamApps = (db.streamApps ?? []).filter((s) => s.id !== id);
      await writeDb(env, db);
      return jsonResponse({ ok: true });
    }

    if (path === '/api/admin/branding' && method === 'PUT') {
      const body = (await request.json().catch(() => ({}))) as { header_title?: string };
      const title = body.header_title?.trim() ? body.header_title.trim().slice(0, 64) : '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘';
      db.siteBranding = { header_title: title, updated_at: new Date().toISOString() };
      await writeDb(env, db);
      return jsonResponse({ header_title: title });
    }

    if (path === '/api/admin/social-links' && method === 'PUT') {
      const body = (await request.json().catch(() => ({}))) as {
        links?: Record<string, unknown>;
        telegramSubscribers?: unknown;
      };
      for (const key of ['telegram', 'youtube', 'whatsapp', 'instagram', 'apk'] as const) {
        const val = body.links?.[key];
        if (typeof val === 'string') {
          db.socialLinks[key] = val.trim() ? sanitizeHttpUrl(val) ?? '' : '';
        }
      }
      if (typeof body.telegramSubscribers === 'string') {
        db.telegramSubscribers = body.telegramSubscribers.trim().slice(0, 32);
      }
      isolateTelegramStats = null;
      const telegramStats = await resolveEdgeTelegramStats(db, true);
      await writeDb(env, db);
      return jsonResponse({
        socialLinks: db.socialLinks,
        telegramSubscribers: db.telegramSubscribers ?? '',
        telegramStats,
      });
    }

    if (path === '/api/admin/slider' && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { items?: Array<{ image_data?: unknown }> };
      const maxSort = db.sliderPhotos.reduce((m, s) => Math.max(m, s.sort_order), 0);
      const items = Array.isArray(body.items) ? body.items : [];
      items.forEach((item, i) => {
        const img = sanitizeImageSource(item?.image_data);
        if (img) {
          db.sliderPhotos.push({
            id: crypto.randomUUID(),
            image_data: img,
            sort_order: maxSort + i + 1,
            created_at: new Date().toISOString(),
          });
        }
      });
      await writeDb(env, db);
      return jsonResponse({ sliderPhotos: [...db.sliderPhotos].sort((a, b) => a.sort_order - b.sort_order) });
    }

    if (path === '/api/admin/slider/reorder' && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { id?: string; direction?: number };
      const sorted = [...db.sliderPhotos].sort((a, b) => a.sort_order - b.sort_order);
      const idx = sorted.findIndex((s) => s.id === body.id);
      const target = idx + (body.direction === -1 ? -1 : 1);
      if (idx >= 0 && target >= 0 && target < sorted.length) {
        const [moved] = sorted.splice(idx, 1);
        sorted.splice(target, 0, moved);
        sorted.forEach((s, i) => (s.sort_order = i + 1));
        db.sliderPhotos = sorted;
        await writeDb(env, db);
      }
      return jsonResponse({ sliderPhotos: db.sliderPhotos });
    }

    if (path.startsWith('/api/admin/slider/') && method === 'PUT') {
      const id = decodeURIComponent(path.slice('/api/admin/slider/'.length));
      const body = (await request.json().catch(() => ({}))) as { image_data?: unknown };
      const img = sanitizeImageSource(body.image_data);
      const idx = db.sliderPhotos.findIndex((s) => s.id === id);
      if (idx >= 0 && img) {
        db.sliderPhotos[idx] = { ...db.sliderPhotos[idx], image_data: img };
        await writeDb(env, db);
      }
      return jsonResponse({ sliderPhotos: [...db.sliderPhotos].sort((a, b) => a.sort_order - b.sort_order) });
    }

    if (path.startsWith('/api/admin/slider/') && method === 'DELETE') {
      const id = decodeURIComponent(path.slice('/api/admin/slider/'.length));
      db.sliderPhotos = db.sliderPhotos.filter((s) => s.id !== id);
      await writeDb(env, db);
      return jsonResponse({ sliderPhotos: [...db.sliderPhotos].sort((a, b) => a.sort_order - b.sort_order) });
    }

    if (path === '/api/admin/messages' && method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as {
        id?: string;
        title?: string;
        body?: string;
        image_data?: string | null;
        poll_question?: string | null;
        poll_options?: string[];
      };
      const title = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : '';
      const msgBody = typeof body.body === 'string' ? body.body.trim().slice(0, 2500) : '';
      const imageData = sanitizeImageSource(body.image_data) ?? null;
      const pollQuestionRaw =
        typeof body.poll_question === 'string' ? body.poll_question.trim().slice(0, 300) : '';
      const pollOptionsRaw = normalizeEdgePollOptions(body.poll_options);
      const pollQuestion = pollQuestionRaw && pollOptionsRaw.length >= 2 ? pollQuestionRaw : null;
      const pollOptions = pollQuestion ? pollOptionsRaw : [];

      if (!msgBody && !imageData && !pollQuestion) {
        return jsonResponse(
          { error: 'Message, photo, ya poll me se kam se kam ek cheez add karein.' },
          400,
        );
      }
      const now = new Date().toISOString();
      const id =
        typeof body.id === 'string' && body.id.trim() ? body.id.trim() : crypto.randomUUID();
      db.messages = ensurePermanentMessages([
        {
          id,
          title: title || 'GB STUDY Notice',
          body: msgBody,
          image_data: imageData,
          poll_question: pollQuestion,
          poll_options: pollOptions,
          poll: buildEdgeMessagePoll(pollQuestion, pollOptions),
          likes: 0,
          reactions: {},
          created_at: now,
          updated_at: now,
        },
        ...db.messages.filter((m) => m.id !== id),
      ]);
      const store = await readMessageLikes(env);
      store.reactionVoters[id] = {};
      store.reactionBaseCounts[id] = {};
      store.voters[id] = [];
      store.baseCounts[id] = 0;
      store.pollVoters[id] = {};
      store.pollBaseCounts[id] = {};
      await persistMessageEngagementStore(env, store, waitUntilFn);
      await writeDb(env, db);
      return jsonResponse({ messages: sortMessagesNewest(db.messages) });
    }

    if (path.startsWith('/api/admin/messages/') && method === 'PUT') {
      const id = decodeURIComponent(path.slice('/api/admin/messages/'.length));
      const idx = db.messages.findIndex((m) => m.id === id);
      if (idx < 0) return jsonResponse({ error: 'Message nahi mila.' }, 404);
      if (id === PERMANENT_MESSAGE_ID || db.messages[idx]?.is_permanent) {
        return jsonResponse(
          { error: 'Ye message permanent hai — ise edit ya delete nahi kiya ja sakta.' },
          403,
        );
      }
      const cur = db.messages[idx];
      const body = (await request.json().catch(() => ({}))) as {
        title?: string;
        body?: string;
        image_data?: string | null;
        poll_question?: string | null;
        poll_options?: string[];
      };
      const title = typeof body.title === 'string' ? body.title.trim().slice(0, 120) : '';
      const msgBody = typeof body.body === 'string' ? body.body.trim().slice(0, 2500) : '';
      const imageData =
        body.image_data === null
          ? null
          : body.image_data !== undefined
            ? sanitizeImageSource(body.image_data) ?? null
            : cur.image_data ?? null;
      const pollQuestionRaw =
        body.poll_question === null
          ? ''
          : typeof body.poll_question === 'string'
            ? body.poll_question.trim().slice(0, 300)
            : cur.poll_question ?? '';
      const pollOptionsRaw =
        body.poll_options !== undefined
          ? normalizeEdgePollOptions(body.poll_options)
          : cur.poll_options ?? [];
      const pollQuestion = pollQuestionRaw && pollOptionsRaw.length >= 2 ? pollQuestionRaw : null;
      const pollOptions = pollQuestion ? pollOptionsRaw : [];

      if (!msgBody && !imageData && !pollQuestion) {
        return jsonResponse(
          { error: 'Message, photo, ya poll me se kam se kam ek cheez zaroori hai.' },
          400,
        );
      }
      db.messages[idx] = {
        ...cur,
        title: title || 'GB STUDY Notice',
        body: msgBody,
        image_data: imageData,
        poll_question: pollQuestion,
        poll_options: pollOptions,
        poll: buildEdgeMessagePoll(pollQuestion, pollOptions, cur.poll),
        updated_at: new Date().toISOString(),
      };
      await writeDb(env, db);
      return jsonResponse({ messages: sortMessagesNewest(db.messages) });
    }

    if (path.startsWith('/api/admin/messages/') && method === 'DELETE') {
      const id = decodeURIComponent(path.slice('/api/admin/messages/'.length));
      const existing = db.messages.find((m) => m.id === id);
      if (id === PERMANENT_MESSAGE_ID || existing?.is_permanent) {
        return jsonResponse(
          { error: 'Ye message permanent hai — ise kabhi delete nahi kiya ja sakta.' },
          403,
        );
      }
      db.messages = ensurePermanentMessages(db.messages.filter((m) => m.id !== id));
      await writeDb(env, db);
      return jsonResponse({ messages: sortMessagesNewest(db.messages) });
    }
  }

  return jsonResponse({ error: 'API endpoint not found' }, 404);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Server error';
    return jsonResponse({ error: message, code: 'EDGE_ERROR' }, 500);
  }
}
