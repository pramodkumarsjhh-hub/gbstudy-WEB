import { execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import dotenv from 'dotenv';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import {
  MESSAGE_REACTION_KEYS,
  type AdminMessage,
  type AppItem,
  type MessagePoll,
  type MessageReactionKey,
  type SiteStats,
  type SliderPhoto,
  type SocialLinksMap,
  type SocialPlatform,
  type StreamPlatformItem,
  type TelegramStats,
} from './src/lib/types.ts';
import {
  extractFrameAncestorsDirective,
  isOriginAllowedByEmbedPolicy,
  type EmbedPolicy,
} from './src/lib/embedPolicy.ts';
import {
  buildManualTelegramStats,
  extractTelegramUsername,
  parseTelegramSubscribersHtml,
} from './src/lib/telegramFormat.ts';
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
} from './src/lib/frameProxyRewriter.ts';
import { resolveUpgradedAppLogo } from './src/lib/appOpen.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'db.json');
const DB_BACKUP_PATH = path.join(DATA_DIR, 'db.backup.json');
const ENGAGEMENT_PATH = path.join(DATA_DIR, 'engagement.json');
const CATALOG_BACKUP_PATH = path.join(DATA_DIR, 'firestore-catalog-backup.json');
const PUBLIC_SNAPSHOT_PATH = path.resolve(__dirname, 'public', 'bootstrap-snapshot.json');
const DIST_DIR = path.resolve(__dirname, 'dist');
const DIST_SNAPSHOT_PATH = path.join(DIST_DIR, 'bootstrap-snapshot.json');

const FIRESTORE_PROJECT_ID = 'gen-lang-client-0602407109';
const FIRESTORE_DATABASE_ID = 'ai-studio-gbstudy-a5f47cf6-3cee-42c6-9fea-cebffdca5c5e';
const FIRESTORE_DOCS_BASE = `https://firestore.googleapis.com/v1/projects/${FIRESTORE_PROJECT_ID}/databases/${FIRESTORE_DATABASE_ID}/documents`;
const SERVER_CATALOG_TTL_MS = 300_000;
const SERVER_PURGE_COOLDOWN_MS = 8_000;
const FIRESTORE_QUOTA_BACKOFF_MS = 300_000;
const FIRESTORE_ERROR_BACKOFF_MS = 60_000;

interface ServerCatalogPayload {
  source: string;
  version: number;
  apps: AppItem[];
  streamApps: StreamPlatformItem[];
  sliderPhotos: SliderPhoto[];
  socialLinks: SocialLinksMap;
  headerTitle: string;
  messages: AdminMessage[];
  embedPolicies: Record<string, EmbedPolicy>;
  telegramStats: TelegramStats;
}

let cachedServerCatalog: {
  payload: ServerCatalogPayload;
  buffer: Buffer;
  etag: string;
  fetchedAt: number;
  fromBackup: boolean;
} | null = null;
let lastServerPurgeAt = 0;
let firestoreRestBackoffUntil = 0;

function decodeFirestoreRestValue(val: unknown): unknown {
  if (!val || typeof val !== 'object') return null;
  const v = val as Record<string, any>;
  if ('stringValue' in v) return String(v.stringValue);
  if ('booleanValue' in v) return Boolean(v.booleanValue);
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return String(v.timestampValue);
  if (v.arrayValue && Array.isArray(v.arrayValue.values)) {
    return v.arrayValue.values.map(decodeFirestoreRestValue);
  }
  if (v.mapValue && v.mapValue.fields && typeof v.mapValue.fields === 'object') {
    return decodeFirestoreRestFields(v.mapValue.fields as Record<string, unknown>);
  }
  return null;
}

function decodeFirestoreRestFields(fields: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!fields || typeof fields !== 'object') return out;
  for (const [k, v] of Object.entries(fields)) {
    out[k] = decodeFirestoreRestValue(v);
  }
  return out;
}

function firestoreDocId(name: unknown, fallback: string): string {
  if (typeof name !== 'string' || !name) return fallback;
  const parts = name.split('/');
  return parts[parts.length - 1] || fallback;
}

function normalizeServerRestApp(raw: Record<string, any>, fallbackId: string): AppItem {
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

function normalizeServerRestStreamApp(
  raw: Record<string, any>,
  fallbackId: string,
): StreamPlatformItem {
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

function normalizeServerRestSlide(raw: Record<string, any>, fallbackId: string): SliderPhoto {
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

function normalizeServerPollOptions(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim().slice(0, 120))
    .slice(0, 6);
}

function buildServerMessagePoll(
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

function normalizeServerRestMessage(raw: Record<string, any>, fallbackId: string): AdminMessage {
  const imageData =
    typeof raw.image_data === 'string' && raw.image_data.trim()
      ? raw.image_data.trim().slice(0, 450_000)
      : null;
  const pollQuestion =
    typeof raw.poll_question === 'string' && raw.poll_question.trim()
      ? raw.poll_question.trim().slice(0, 300)
      : null;
  const pollOptions = normalizeServerPollOptions(raw.poll_options);
  const finalQuestion = pollOptions.length >= 2 ? pollQuestion : null;
  const finalOptions = finalQuestion ? pollOptions : [];
  const poll = buildServerMessagePoll(finalQuestion, finalOptions, raw.poll);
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

async function hydrateServerRawAppLogos(rawApps: Record<string, any>[]): Promise<Record<string, any>[]> {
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
  let quotaHit = false;
  await Promise.allSettled(
    needsHydration.map(async (a) => {
      if (quotaHit) return;
      const id = String(a.id);
      try {
        const docRes = await fetch(`${FIRESTORE_DOCS_BASE}/apps/${encodeURIComponent(id)}`, {
          signal: AbortSignal.timeout(4500),
          headers: { Accept: 'application/json' },
        });
        if (docRes.status === 429) {
          quotaHit = true;
          firestoreRestBackoffUntil = Date.now() + FIRESTORE_QUOTA_BACKOFF_MS;
          return;
        }
        if (!docRes.ok) return;
        const docJson = (await docRes.json()) as { fields?: Record<string, unknown> };
        const fields = decodeFirestoreRestFields(docJson.fields);
        const logo = typeof fields.logo_url === 'string' ? fields.logo_url.trim() : '';
        if (logo) hydratedById.set(id, logo);
      } catch {
        // ignore single app logo lookup error
      }
    }),
  );

  return rawApps.map((a) => {
    const id = typeof a?.id === 'string' ? a.id : '';
    const hydratedLogo = id ? hydratedById.get(id) : undefined;
    return hydratedLogo ? { ...a, logo_url: hydratedLogo } : a;
  });
}

async function fetchServerFirestoreCatalogFromRest(forceBypassBackoff = false): Promise<Omit<
  ServerCatalogPayload,
  'embedPolicies' | 'telegramStats'
> | null> {
  if (!forceBypassBackoff && Date.now() < firestoreRestBackoffUntil) {
    return null;
  }
  try {
    const res = await fetch(`${FIRESTORE_DOCS_BASE}/public/catalog`, {
      signal: AbortSignal.timeout(4500),
      headers: { Accept: 'application/json' },
    });
    if (res.status === 429) {
      firestoreRestBackoffUntil = Date.now() + FIRESTORE_QUOTA_BACKOFF_MS;
      return null;
    }
    if (res.ok) {
      const docJson = (await res.json()) as { fields?: Record<string, unknown> };
      const fields = decodeFirestoreRestFields(docJson.fields);
      const rawApps =
        typeof fields.appsJson === 'string' ? (JSON.parse(fields.appsJson) as Record<string, any>[]) : [];
      const rawStreamApps =
        typeof fields.streamAppsJson === 'string'
          ? (JSON.parse(fields.streamAppsJson) as Record<string, any>[])
          : [];
      const rawSliders =
        typeof fields.slidersJson === 'string'
          ? (JSON.parse(fields.slidersJson) as Record<string, any>[])
          : [];

      const hydratedRawApps = await hydrateServerRawAppLogos(Array.isArray(rawApps) ? rawApps : []);
      const apps = hydratedRawApps
        .map((a, idx) => normalizeServerRestApp(a || {}, String(a?.id || `app-${idx}`)))
        .sort((a, b) => a.sort_order - b.sort_order);
      const streamApps = (Array.isArray(rawStreamApps) ? rawStreamApps : [])
        .map((s, idx) => normalizeServerRestStreamApp(s || {}, String(s?.id || `stream-${idx}`)))
        .sort((a, b) => a.sort_order - b.sort_order);

      if (apps.length > 0) {
        const sliderPhotos = (Array.isArray(rawSliders) ? rawSliders : [])
          .map((s, idx) => normalizeServerRestSlide(s || {}, String(s?.id || `slide-${idx}`)))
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
      firestoreRestBackoffUntil = Date.now() + FIRESTORE_ERROR_BACKOFF_MS;
      return null;
    }
  } catch {
    firestoreRestBackoffUntil = Date.now() + FIRESTORE_ERROR_BACKOFF_MS;
    return null;
  }

  try {
    const [appsRes, streamRes, cfgRes, slidersRes] = await Promise.all([
      fetch(`${FIRESTORE_DOCS_BASE}:runQuery`, {
        method: 'POST',
        signal: AbortSignal.timeout(4500),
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
        signal: AbortSignal.timeout(4500),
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
      fetch(`${FIRESTORE_DOCS_BASE}/config/site`, { signal: AbortSignal.timeout(4500) }),
      fetch(`${FIRESTORE_DOCS_BASE}/sliders?pageSize=30`, { signal: AbortSignal.timeout(4500) }),
    ]);

    if (appsRes.status === 429) {
      firestoreRestBackoffUntil = Date.now() + FIRESTORE_QUOTA_BACKOFF_MS;
      return null;
    }
    if (!appsRes.ok) {
      firestoreRestBackoffUntil = Date.now() + FIRESTORE_ERROR_BACKOFF_MS;
      return null;
    }
    const appsRunRows = (await appsRes.json()) as Array<{
      document?: { name?: string; fields?: Record<string, unknown> };
    }>;
    const apps = appsRunRows
      .filter((r) => r.document)
      .map((r, i) =>
        normalizeServerRestApp(
          decodeFirestoreRestFields(r.document?.fields),
          firestoreDocId(r.document?.name, `app-${i}`),
        ),
      )
      .sort((a, b) => a.sort_order - b.sort_order);

    if (apps.length === 0) return null;

    let streamApps: StreamPlatformItem[] = [];
    if (streamRes.ok) {
      const streamRunRows = (await streamRes.json()) as Array<{
        document?: { name?: string; fields?: Record<string, unknown> };
      }>;
      streamApps = streamRunRows
        .filter((r) => r.document)
        .map((r, i) =>
          normalizeServerRestStreamApp(
            decodeFirestoreRestFields(r.document?.fields),
            firestoreDocId(r.document?.name, `stream-${i}`),
          ),
        )
        .sort((a, b) => a.sort_order - b.sort_order);
    }

    let headerTitle = '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘';
    const socialLinks: SocialLinksMap = {};
    if (cfgRes.ok) {
      const cfgDoc = (await cfgRes.json()) as { fields?: Record<string, unknown> };
      const cfg = decodeFirestoreRestFields(cfgDoc.fields);
      if (typeof cfg.headerTitle === 'string' && cfg.headerTitle.trim()) {
        headerTitle = cfg.headerTitle.trim();
      }
      for (const k of ['telegram', 'youtube', 'whatsapp', 'instagram', 'apk'] as const) {
        if (typeof cfg[k] === 'string' && cfg[k].trim()) socialLinks[k] = cfg[k].trim();
      }
    }

    let sliderPhotos: SliderPhoto[] = [];
    if (slidersRes.ok) {
      const slJson = (await slidersRes.json()) as {
        documents?: Array<{ name?: string; fields?: Record<string, unknown> }>;
      };
      sliderPhotos = (slJson.documents ?? [])
        .map((d, i) =>
          normalizeServerRestSlide(decodeFirestoreRestFields(d.fields), firestoreDocId(d.name, `slide-${i}`)),
        )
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

const SESSION_SECRET =
  process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

interface AdminAuthRecord {
  email: string;
  salt: string;
  passwordHash: string;
}

interface AnalyticsRecord {
  totalVisits: number;
  uniqueBaseCount: number;
  recentVisitorHashes: string[];
  todayDate: string;
  todayVisitorHashes: string[];
}

interface DatabaseState {
  apps: AppItem[];
  streamApps?: StreamPlatformItem[];
  linkCounters: Record<string, [number, number, number, number]>;
  sliderPhotos: SliderPhoto[];
  socialLinks: Record<SocialPlatform, string>;
  telegramSubscribers?: string;
  siteBranding: {
    header_title: string;
    updated_at: string;
  };
  messages: AdminMessage[];
  messageLikes: Record<string, string[]>;
  messageLikeBaseCounts: Record<string, number>;
  messageReactions: Record<string, Record<string, MessageReactionKey>>;
  messageReactionBaseCounts: Record<string, Partial<Record<MessageReactionKey, number>>>;
  messagePollVotes: Record<string, Record<string, string>>;
  messagePollBaseCounts: Record<string, Record<string, number>>;
  analytics: AnalyticsRecord;
  adminAuth: AdminAuthRecord | null;
  lastAdminMutationAt?: number;
}

function getIstDateKey(): string {
  return new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
}

function createDefaultAnalytics(): AnalyticsRecord {
  return {
    totalVisits: 0,
    uniqueBaseCount: 0,
    recentVisitorHashes: [],
    todayDate: getIstDateKey(),
    todayVisitorHashes: [],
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

function createInitialState(): DatabaseState {
  const now = new Date().toISOString();
  const apps: AppItem[] = [
    {
      id: 'dc17d565-e07c-4aaa-aef7-2b8c198190dd',
      name: 'PHYSICS W',
      label: '',
      description: '',
      logo_url: '/logos/physics-w-logo.jpg',
      app_url: 'https://bat.pw1.workers.dev/',
      app_url_2: 'https://bat.pww2.workers.dev/',
      app_url_3: 'https://bat.pww3.workers.dev/',
      app_url_4: 'https://bat.pw4.workers.dev/',
      tone: 'app-card-amber',
      sort_order: 0,
      vip_text: 'VIP',
      open_text: 'OPEN THIS APP',
      is_active: true,
      created_at: now,
    },
  ];

  const linkCounters: Record<string, [number, number, number, number]> = {};
  for (const app of apps) {
    linkCounters[app.id] = [0, 0, 0, 0];
  }

  return {
    apps,
    streamApps: [],
    linkCounters,
    sliderPhotos: [
      {
        id: 'f77e7a3e-0181-4042-8fd4-9ad8e4accdd9',
        image_data: '/src/assets/images/gb_slide_1_1795404472463.jpg',
        sort_order: 1,
        created_at: now,
      },
      {
        id: 'd4b2d202-5002-4dc0-98c8-0d8496bf92b2',
        image_data: '/src/assets/images/gb_slide_2_1795404472938.jpg',
        sort_order: 2,
        created_at: now,
      },
      {
        id: 'bd29c42a-7bd1-4030-af83-2eaf1f60ae6a',
        image_data: '/src/assets/images/gb_slide_3_1795404472484.jpg',
        sort_order: 3,
        created_at: now,
      },
    ],
    socialLinks: {
      telegram: 'https://t.me/gbstudy',
      youtube: 'https://youtube.com/@gbstudy',
      whatsapp: 'https://whatsapp.com/',
      instagram: 'https://instagram.com/gbstudy',
      apk: '',
    },
    siteBranding: {
      header_title: '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘',
      updated_at: now,
    },
    messages: [],
    messageLikes: {},
    messageLikeBaseCounts: {},
    messageReactions: {},
    messageReactionBaseCounts: {},
    messagePollVotes: {},
    messagePollBaseCounts: {},
    analytics: createDefaultAnalytics(),
    adminAuth: null,
  };
}

function overlayMessageEngagement(msg: AdminMessage, state: DatabaseState): AdminMessage {
  const normalized = normalizeServerRestMessage(msg as unknown as Record<string, any>, msg.id);
  const hasReactionTracking =
    state.messageReactions?.[msg.id] !== undefined ||
    state.messageReactionBaseCounts?.[msg.id] !== undefined;
  const reactionMap = state.messageReactions?.[msg.id] ?? {};
  const reactionBase = state.messageReactionBaseCounts?.[msg.id] ?? {};
  const reactions: Partial<Record<MessageReactionKey, number>> = {};

  for (const key of MESSAGE_REACTION_KEYS) {
    const baseVal = typeof reactionBase[key] === 'number' ? Math.max(0, reactionBase[key] ?? 0) : 0;
    if (baseVal > 0) reactions[key] = baseVal;
  }
  for (const emoji of Object.values(reactionMap)) {
    if ((MESSAGE_REACTION_KEYS as string[]).includes(emoji)) {
      reactions[emoji] = (reactions[emoji] ?? 0) + 1;
    }
  }

  if (!hasReactionTracking) {
    const legacyLikes = Math.max(
      0,
      (typeof state.messageLikeBaseCounts?.[msg.id] === 'number' ? state.messageLikeBaseCounts[msg.id] : 0) +
        (Array.isArray(state.messageLikes?.[msg.id]) ? state.messageLikes[msg.id].length : 0),
    );
    if (legacyLikes > 0) {
      reactions['❤️'] = legacyLikes;
    }
  }

  const totalReactions = Object.values(reactions).reduce((sum, n) => sum + (n ?? 0), 0);
  const pollVoters = state.messagePollVotes?.[msg.id] ?? {};
  const pollBase = state.messagePollBaseCounts?.[msg.id] ?? {};

  let poll: MessagePoll | null = normalized.poll ?? null;
  if (poll) {
    const voteCounts = new Map<string, number>();
    for (const opt of poll.options) {
      voteCounts.set(opt.id, typeof pollBase[opt.id] === 'number' ? Math.max(0, pollBase[opt.id]) : 0);
    }
    for (const votedOpt of Object.values(pollVoters)) {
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

function normalizeState(parsed: Partial<DatabaseState>): DatabaseState {
  const fallback = createInitialState();
  const rawAnalytics = parsed.analytics;
  const today = getIstDateKey();
  const sameDay = rawAnalytics?.todayDate === today;
  const analytics: AnalyticsRecord = {
    totalVisits: typeof rawAnalytics?.totalVisits === 'number' ? rawAnalytics.totalVisits : 0,
    uniqueBaseCount:
      typeof rawAnalytics?.uniqueBaseCount === 'number' ? rawAnalytics.uniqueBaseCount : 0,
    recentVisitorHashes: Array.isArray(rawAnalytics?.recentVisitorHashes)
      ? rawAnalytics.recentVisitorHashes
      : [],
    todayDate: today,
    todayVisitorHashes:
      sameDay && Array.isArray(rawAnalytics?.todayVisitorHashes)
        ? rawAnalytics.todayVisitorHashes
        : [],
  };

  const messages: AdminMessage[] = [];
  const rawLikes =
    parsed.messageLikes && typeof parsed.messageLikes === 'object' ? parsed.messageLikes : {};
  const rawBase =
    parsed.messageLikeBaseCounts && typeof parsed.messageLikeBaseCounts === 'object'
      ? parsed.messageLikeBaseCounts
      : {};
  const rawReactions =
    parsed.messageReactions && typeof parsed.messageReactions === 'object'
      ? parsed.messageReactions
      : {};
  const rawReactionBase =
    parsed.messageReactionBaseCounts && typeof parsed.messageReactionBaseCounts === 'object'
      ? parsed.messageReactionBaseCounts
      : {};
  const rawPollVotes =
    parsed.messagePollVotes && typeof parsed.messagePollVotes === 'object'
      ? parsed.messagePollVotes
      : {};
  const rawPollBase =
    parsed.messagePollBaseCounts && typeof parsed.messagePollBaseCounts === 'object'
      ? parsed.messagePollBaseCounts
      : {};

  const messageLikes: Record<string, string[]> = {};
  const messageLikeBaseCounts: Record<string, number> = {};
  const messageReactions: Record<string, Record<string, MessageReactionKey>> = {};
  const messageReactionBaseCounts: Record<string, Partial<Record<MessageReactionKey, number>>> = {};
  const messagePollVotes: Record<string, Record<string, string>> = {};
  const messagePollBaseCounts: Record<string, Record<string, number>> = {};

  for (const m of messages) {
    const voters = Array.isArray(rawLikes[m.id])
      ? rawLikes[m.id].filter((v): v is string => typeof v === 'string')
      : [];
    const base = typeof rawBase[m.id] === 'number' ? Math.max(0, rawBase[m.id]) : 0;
    messageLikes[m.id] = voters;
    messageLikeBaseCounts[m.id] = base;

    const rVotersRaw = rawReactions[m.id];
    const cleanRVoters: Record<string, MessageReactionKey> = {};
    if (rVotersRaw && typeof rVotersRaw === 'object') {
      for (const [k, v] of Object.entries(rVotersRaw)) {
        if (typeof v === 'string' && (MESSAGE_REACTION_KEYS as string[]).includes(v)) {
          cleanRVoters[k] = v as MessageReactionKey;
        }
      }
    }
    messageReactions[m.id] = cleanRVoters;

    const rBaseRaw = rawReactionBase[m.id];
    const cleanRBase: Partial<Record<MessageReactionKey, number>> = {};
    if (rBaseRaw && typeof rBaseRaw === 'object') {
      for (const key of MESSAGE_REACTION_KEYS) {
        const val = (rBaseRaw as Record<string, unknown>)[key];
        if (typeof val === 'number' && val > 0) cleanRBase[key] = Math.floor(val);
      }
    }
    messageReactionBaseCounts[m.id] = cleanRBase;

    const pVotersRaw = rawPollVotes[m.id];
    const cleanPVoters: Record<string, string> = {};
    if (pVotersRaw && typeof pVotersRaw === 'object') {
      for (const [k, v] of Object.entries(pVotersRaw)) {
        if (typeof v === 'string' && v) cleanPVoters[k] = v;
      }
    }
    messagePollVotes[m.id] = cleanPVoters;

    const pBaseRaw = rawPollBase[m.id];
    const cleanPBase: Record<string, number> = {};
    if (pBaseRaw && typeof pBaseRaw === 'object') {
      for (const [k, v] of Object.entries(pBaseRaw)) {
        if (typeof v === 'number' && v > 0) cleanPBase[k] = Math.floor(v);
      }
    }
    messagePollBaseCounts[m.id] = cleanPBase;
  }

  for (const [mid, rVoters] of Object.entries(rawReactions)) {
    if (!messageReactions[mid] && rVoters && typeof rVoters === 'object') {
      const clean: Record<string, MessageReactionKey> = {};
      for (const [k, v] of Object.entries(rVoters)) {
        if (typeof v === 'string' && (MESSAGE_REACTION_KEYS as string[]).includes(v)) {
          clean[k] = v as MessageReactionKey;
        }
      }
      messageReactions[mid] = clean;
    }
  }
  for (const [mid, rBase] of Object.entries(rawReactionBase)) {
    if (!messageReactionBaseCounts[mid] && rBase && typeof rBase === 'object') {
      const clean: Partial<Record<MessageReactionKey, number>> = {};
      for (const key of MESSAGE_REACTION_KEYS) {
        const val = (rBase as Record<string, unknown>)[key];
        if (typeof val === 'number' && val > 0) clean[key] = Math.floor(val);
      }
      messageReactionBaseCounts[mid] = clean;
    }
  }
  for (const [mid, pVoters] of Object.entries(rawPollVotes)) {
    if (!messagePollVotes[mid] && pVoters && typeof pVoters === 'object') {
      const clean: Record<string, string> = {};
      for (const [k, v] of Object.entries(pVoters)) {
        if (typeof v === 'string' && v) clean[k] = v;
      }
      messagePollVotes[mid] = clean;
    }
  }
  for (const [mid, pBase] of Object.entries(rawPollBase)) {
    if (!messagePollBaseCounts[mid] && pBase && typeof pBase === 'object') {
      const clean: Record<string, number> = {};
      for (const [k, v] of Object.entries(pBase)) {
        if (typeof v === 'number' && v > 0) clean[k] = Math.floor(v);
      }
      messagePollBaseCounts[mid] = clean;
    }
  }

  const nextState: DatabaseState = {
    apps: Array.isArray(parsed.apps) ? parsed.apps : fallback.apps,
    streamApps: Array.isArray(parsed.streamApps) ? parsed.streamApps : [],
    linkCounters:
      parsed.linkCounters && typeof parsed.linkCounters === 'object'
        ? parsed.linkCounters
        : fallback.linkCounters,
    sliderPhotos: Array.isArray(parsed.sliderPhotos)
      ? parsed.sliderPhotos
      : fallback.sliderPhotos,
    socialLinks: {
      ...fallback.socialLinks,
      ...(parsed.socialLinks ?? {}),
    },
    telegramSubscribers:
      typeof parsed.telegramSubscribers === 'string' ? parsed.telegramSubscribers.trim() : '',
    siteBranding: parsed.siteBranding ?? fallback.siteBranding,
    messages,
    messageLikes,
    messageLikeBaseCounts,
    messageReactions,
    messageReactionBaseCounts,
    messagePollVotes,
    messagePollBaseCounts,
    analytics,
    adminAuth: parsed.adminAuth ?? null,
    lastAdminMutationAt:
      typeof parsed.lastAdminMutationAt === 'number' ? parsed.lastAdminMutationAt : 0,
  };
  nextState.messages = nextState.messages.map((m) => overlayMessageEngagement(m, nextState));
  return nextState;
}

function getPublicSocialLinksFromState(state: DatabaseState): SocialLinksMap {
  const out: SocialLinksMap = {};
  for (const key of ['telegram', 'youtube', 'whatsapp', 'instagram', 'apk'] as const) {
    const v = state.socialLinks[key]?.trim();
    if (v) out[key] = v;
  }
  return out;
}

// High-throughput RAM cache for 500k+ concurrent reads without disk I/O
let cachedBootstrapBuffer = Buffer.alloc(0);
let cachedBootstrapEtag = '';
let cachedAppsById = new Map<string, AppItem>();
const embedPolicyCache = new Map<string, { policy: EmbedPolicy; checkedAt: number }>();
const EMBED_POLICY_TTL_MS = 30 * 60 * 1000;
let telegramStatsCache: { key: string; stats: TelegramStats; fetchedAt: number } | null = null;
const TELEGRAM_STATS_TTL_MS = 60 * 1000;

function getCurrentTelegramStats(state: DatabaseState): TelegramStats {
  const tgUrl = state.socialLinks.telegram?.trim() || '';
  const manual = state.telegramSubscribers?.trim() || '';
  const cacheKey = `${tgUrl}|${manual}`;
  if (telegramStatsCache && telegramStatsCache.key === cacheKey) {
    return telegramStatsCache.stats;
  }
  return buildManualTelegramStats(tgUrl, manual);
}

async function resolveTelegramStats(state: DatabaseState, forceFresh = false): Promise<TelegramStats> {
  const tgUrl = state.socialLinks.telegram?.trim() || '';
  const manual = state.telegramSubscribers?.trim() || '';
  const cacheKey = `${tgUrl}|${manual}`;

  if (
    !forceFresh &&
    telegramStatsCache &&
    telegramStatsCache.key === cacheKey &&
    Date.now() - telegramStatsCache.fetchedAt < TELEGRAM_STATS_TTL_MS
  ) {
    return telegramStatsCache.stats;
  }

  const username = extractTelegramUsername(tgUrl);
  let resolved: TelegramStats | null = null;

  if (username) {
    for (const target of [`https://t.me/${username}`, `https://t.me/s/${username}`]) {
      try {
        const res = await fetch(target, {
          signal: AbortSignal.timeout(3000),
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          },
        });
        if (res.ok) {
          const html = await res.text();
          const parsed = parseTelegramSubscribersHtml(html);
          if (parsed) {
            resolved = {
              subscribers: parsed.count,
              formatted: parsed.formatted,
              isLive: true,
              username,
            };
            break;
          }
        }
      } catch {
        // fallback below
      }
    }
  }

  if (!resolved) {
    resolved = buildManualTelegramStats(tgUrl, manual);
  }

  const changed =
    !telegramStatsCache ||
    telegramStatsCache.key !== cacheKey ||
    telegramStatsCache.stats.formatted !== resolved.formatted ||
    telegramStatsCache.stats.isLive !== resolved.isLive;

  telegramStatsCache = { key: cacheKey, stats: resolved, fetchedAt: Date.now() };
  if (changed) {
    refreshMemoryCache(state);
  }
  return resolved;
}

function isPrivateHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '::1' ||
    h === '0.0.0.0' ||
    h.endsWith('.local') ||
    h.endsWith('.internal')
  ) {
    return true;
  }
  if (/^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) {
    return true;
  }
  return false;
}

async function probeEmbedPolicy(rawUrl: string): Promise<EmbedPolicy | null> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || isPrivateHostname(parsed.hostname)) {
    return null;
  }
  const normalized = parsed.href;
  const cached = embedPolicyCache.get(normalized);
  if (cached && Date.now() - cached.checkedAt < EMBED_POLICY_TTL_MS) {
    return cached.policy;
  }

  try {
    let res = await fetch(normalized, {
      method: 'HEAD',
      redirect: 'follow',
      signal: AbortSignal.timeout(3000),
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
      },
    });
    if (res.status === 405 || res.status === 501) {
      res = await fetch(normalized, {
        method: 'GET',
        redirect: 'follow',
        signal: AbortSignal.timeout(3000),
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
        },
      });
      await res.body?.cancel().catch(() => undefined);
    }
    const xfo = res.headers.get('x-frame-options');
    const rawCsp = res.headers.get('content-security-policy');
    const faTokens = extractFrameAncestorsDirective(rawCsp);
    const compactCsp = faTokens ? `frame-ancestors ${faTokens.join(' ')}` : null;
    const policy: EmbedPolicy = { xfo, csp: compactCsp };
    embedPolicyCache.set(normalized, { policy, checkedAt: Date.now() });
    return policy;
  } catch {
    return cached?.policy ?? null;
  }
}

async function probeAllAppUrls(state: DatabaseState): Promise<void> {
  const urls = new Set<string>(['https://gbstream.pages.dev/']);
  for (const app of state.apps) {
    for (const u of [app.app_url, app.app_url_2, app.app_url_3, app.app_url_4]) {
      if (typeof u === 'string' && u.trim()) {
        urls.add(u.trim());
      }
    }
  }
  let changed = false;
  await Promise.allSettled(
    Array.from(urls).map(async (u) => {
      const before = embedPolicyCache.get(u)?.checkedAt ?? 0;
      await probeEmbedPolicy(u);
      const after = embedPolicyCache.get(u)?.checkedAt ?? 0;
      if (after !== before) changed = true;
    }),
  );
  if (changed) {
    refreshMemoryCache(state);
  }
}

function getEmbedPoliciesSnapshot(state: DatabaseState): Record<string, EmbedPolicy> {
  const out: Record<string, EmbedPolicy> = {};
  const gbStreamEntry = embedPolicyCache.get('https://gbstream.pages.dev/');
  if (gbStreamEntry) {
    out['https://gbstream.pages.dev/'] = gbStreamEntry.policy;
  }
  for (const app of state.apps) {
    for (const u of [app.app_url, app.app_url_2, app.app_url_3, app.app_url_4]) {
      if (typeof u === 'string' && u.trim()) {
        const key = u.trim();
        const entry = embedPolicyCache.get(key);
        if (entry) {
          out[key] = entry.policy;
        }
      }
    }
  }
  return out;
}

function sortMessagesNewest(messages: AdminMessage[]): AdminMessage[] {
  return [...messages].sort((a, b) => {
    const pinDiff = (b.is_permanent ? 1 : 0) - (a.is_permanent ? 1 : 0);
    if (pinDiff !== 0) return pinDiff;
    return b.created_at.localeCompare(a.created_at);
  });
}

function shortMediaHash(value: string): string {
  return crypto.createHash('sha1').update(value).digest('hex').slice(0, 12);
}

function decodeDataImageUrl(value: string | null | undefined): { contentType: string; data: Buffer } | null {
  if (!value || !value.startsWith('data:image/')) return null;
  const commaIdx = value.indexOf(',');
  if (commaIdx < 0) return null;
  const header = value.slice(5, commaIdx);
  const semiIdx = header.indexOf(';');
  const contentType = semiIdx >= 0 ? header.slice(0, semiIdx) : header;
  if (!contentType.startsWith('image/')) return null;
  try {
    return {
      contentType,
      data: Buffer.from(value.slice(commaIdx + 1), 'base64'),
    };
  } catch {
    return null;
  }
}

function toPublicApp(app: AppItem): AppItem {
  const resolvedLogo = resolveUpgradedAppLogo(app.id, app.logo_url);
  if (resolvedLogo && resolvedLogo.startsWith('data:image/')) {
    return {
      ...app,
      logo_url: `/api/public/media/app/${encodeURIComponent(app.id)}?v=${shortMediaHash(resolvedLogo)}`,
    };
  }
  return resolvedLogo !== app.logo_url ? { ...app, logo_url: resolvedLogo } : app;
}

function toPublicStreamApp(item: StreamPlatformItem): StreamPlatformItem {
  if (item.icon_url && item.icon_url.startsWith('data:image/')) {
    return {
      ...item,
      icon_url: `/api/public/media/stream/${encodeURIComponent(item.id)}?v=${shortMediaHash(item.icon_url)}`,
    };
  }
  return item;
}

function toPublicSlide(slide: SliderPhoto): SliderPhoto {
  if (slide.image_data && slide.image_data.startsWith('data:image/')) {
    return {
      ...slide,
      image_data: `/api/public/media/slide/${encodeURIComponent(slide.id)}?v=${shortMediaHash(slide.image_data)}`,
    };
  }
  return slide;
}

function toPublicMessage(msg: AdminMessage): AdminMessage {
  if (msg.image_data && msg.image_data.startsWith('data:image/')) {
    return {
      ...msg,
      image_data: `/api/public/media/message/${encodeURIComponent(msg.id)}?v=${shortMediaHash(msg.image_data)}`,
    };
  }
  return msg;
}

let cachedPublicAppsById = new Map<string, AppItem>();
let cachedStreamAppsById = new Map<string, StreamPlatformItem>();
let cachedSlidesById = new Map<string, SliderPhoto>();
let cachedMessagesById = new Map<string, AdminMessage>();

function refreshMemoryCache(state: DatabaseState): void {
  const sortedApps = [...state.apps].sort((a, b) => a.sort_order - b.sort_order);
  const sortedStreamApps = [...(state.streamApps ?? [])].sort((a, b) => a.sort_order - b.sort_order);
  const sortedSlides = [...state.sliderPhotos].sort((a, b) => a.sort_order - b.sort_order);
  const publicApps = sortedApps.map(toPublicApp);
  const publicStreamApps = sortedStreamApps.map(toPublicStreamApp);
  const publicSlides = sortedSlides.map(toPublicSlide);
  const policies = getEmbedPoliciesSnapshot(state);
  const telegramStats = getCurrentTelegramStats(state);
  const fastPayload = {
    apps: publicApps,
    streamApps: publicStreamApps,
    sliderPhotos: publicSlides,
    socialLinks: getPublicSocialLinksFromState(state),
    headerTitle: state.siteBranding.header_title || '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘',
    messages: [] as AdminMessage[],
    embedPolicies: policies,
    telegramStats,
  };
  const jsonStr = JSON.stringify(fastPayload);
  cachedBootstrapBuffer = Buffer.from(jsonStr, 'utf8');
  cachedBootstrapEtag = `"${crypto.createHash('sha1').update(cachedBootstrapBuffer).digest('hex')}"`;
  cachedAppsById = new Map(sortedApps.map((app) => [app.id, app]));
  cachedPublicAppsById = new Map(publicApps.map((app) => [app.id, app]));
  cachedStreamAppsById = new Map(sortedStreamApps.map((s) => [s.id, s]));
  cachedSlidesById = new Map(sortedSlides.map((slide) => [slide.id, slide]));
  cachedMessagesById = new Map();

  try {
    const snapshotStr = JSON.stringify({
      apps: sortedApps,
      streamApps: sortedStreamApps,
      sliderPhotos: sortedSlides,
      socialLinks: fastPayload.socialLinks,
      headerTitle: fastPayload.headerTitle,
      messages: [],
      embedPolicies: policies,
      telegramStats,
    });
    fs.mkdirSync(path.dirname(PUBLIC_SNAPSHOT_PATH), { recursive: true });
    fs.writeFileSync(PUBLIC_SNAPSHOT_PATH, snapshotStr, 'utf8');
    if (fs.existsSync(DIST_DIR)) {
      fs.writeFileSync(DIST_SNAPSHOT_PATH, snapshotStr, 'utf8');
    }
  } catch {
    // non-fatal if filesystem snapshot write fails
  }
}

const sseClients = new Set<Response>();

function notifyLiveSubscribers(): void {
  if (sseClients.size === 0) return;
  const payload = `event: update\ndata: ${JSON.stringify({ v: cachedBootstrapEtag })}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

function saveEngagementFile(state: DatabaseState): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const engPayload = {
      updatedAt: Date.now(),
      messageLikes: state.messageLikes,
      messageLikeBaseCounts: state.messageLikeBaseCounts,
      messageReactions: state.messageReactions,
      messageReactionBaseCounts: state.messageReactionBaseCounts,
      messagePollVotes: state.messagePollVotes,
      messagePollBaseCounts: state.messagePollBaseCounts,
    };
    const tmpEng = `${ENGAGEMENT_PATH}.${process.pid}.tmp`;
    fs.writeFileSync(tmpEng, JSON.stringify(engPayload), 'utf8');
    fs.renameSync(tmpEng, ENGAGEMENT_PATH);
  } catch {
    // non-fatal disk flush error
  }
}

function mergeEngagementFileIntoState(state: DatabaseState): void {
  try {
    if (!fs.existsSync(ENGAGEMENT_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(ENGAGEMENT_PATH, 'utf8')) as Partial<DatabaseState>;
    const normalized = normalizeState({
      ...state,
      messageLikes: raw.messageLikes ?? state.messageLikes,
      messageLikeBaseCounts: raw.messageLikeBaseCounts ?? state.messageLikeBaseCounts,
      messageReactions: raw.messageReactions ?? state.messageReactions,
      messageReactionBaseCounts: raw.messageReactionBaseCounts ?? state.messageReactionBaseCounts,
      messagePollVotes: raw.messagePollVotes ?? state.messagePollVotes,
      messagePollBaseCounts: raw.messagePollBaseCounts ?? state.messagePollBaseCounts,
    });
    state.messageLikes = normalized.messageLikes;
    state.messageLikeBaseCounts = normalized.messageLikeBaseCounts;
    state.messageReactions = normalized.messageReactions;
    state.messageReactionBaseCounts = normalized.messageReactionBaseCounts;
    state.messagePollVotes = normalized.messagePollVotes;
    state.messagePollBaseCounts = normalized.messagePollBaseCounts;
    state.messages = state.messages.map((m) => overlayMessageEngagement(m, state));
  } catch {
    // ignore corrupt engagement cache
  }
}

function saveDatabase(state: DatabaseState, broadcastUpdate = true): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const serialized = JSON.stringify(state, null, 2);
  const tmpMain = `${DB_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmpMain, serialized, 'utf8');
  fs.renameSync(tmpMain, DB_PATH);

  const tmpBackup = `${DB_BACKUP_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmpBackup, serialized, 'utf8');
  fs.renameSync(tmpBackup, DB_BACKUP_PATH);

  saveEngagementFile(state);
  refreshMemoryCache(state);
  if (broadcastUpdate) {
    notifyLiveSubscribers();
  }
}

function tryReadStateFile(filePath: string): DatabaseState | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return normalizeState(JSON.parse(raw) as Partial<DatabaseState>);
  } catch {
    return null;
  }
}

function tryReadSnapshotRecovery(): DatabaseState | null {
  if (!fs.existsSync(PUBLIC_SNAPSHOT_PATH)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(PUBLIC_SNAPSHOT_PATH, 'utf8')) as {
      apps?: AppItem[];
      streamApps?: StreamPlatformItem[];
      sliderPhotos?: SliderPhoto[];
      socialLinks?: SocialLinksMap;
      headerTitle?: string;
      messages?: AdminMessage[];
    };
    const base = createInitialState();
    const recoveredApps = Array.isArray(raw.apps) && raw.apps.length > 0 ? raw.apps : base.apps;
    const linkCounters: Record<string, [number, number, number, number]> = {};
    for (const app of recoveredApps) {
      linkCounters[app.id] = [0, 0, 0, 0];
    }
    return normalizeState({
      ...base,
      apps: recoveredApps,
      streamApps: Array.isArray(raw.streamApps) ? raw.streamApps : [],
      linkCounters,
      sliderPhotos: Array.isArray(raw.sliderPhotos) ? raw.sliderPhotos : base.sliderPhotos,
      socialLinks: {
        ...base.socialLinks,
        ...(raw.socialLinks ?? {}),
      },
      messages: Array.isArray(raw.messages) ? raw.messages : [],
      siteBranding: {
        header_title:
          typeof raw.headerTitle === 'string' && raw.headerTitle.trim()
            ? raw.headerTitle.trim()
            : base.siteBranding.header_title,
        updated_at: new Date().toISOString(),
      },
    });
  } catch {
    return null;
  }
}

function loadDatabase(): DatabaseState {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const fromMain = tryReadStateFile(DB_PATH);
  if (fromMain) {
    mergeEngagementFileIntoState(fromMain);
    refreshMemoryCache(fromMain);
    return fromMain;
  }
  const fromBackup = tryReadStateFile(DB_BACKUP_PATH);
  if (fromBackup) {
    mergeEngagementFileIntoState(fromBackup);
    saveDatabase(fromBackup, false);
    return fromBackup;
  }
  const fromSnapshot = tryReadSnapshotRecovery();
  if (fromSnapshot) {
    mergeEngagementFileIntoState(fromSnapshot);
    saveDatabase(fromSnapshot, false);
    return fromSnapshot;
  }
  const initial = createInitialState();
  saveDatabase(initial, false);
  return initial;
}

const db: DatabaseState = loadDatabase();

// Pure Node CRC32 & ZIP archive builder (no external zip binary required)
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function collectFilesRecursive(
  dir: string,
  baseDir: string,
  ignoreNames: Set<string>,
  ignoreRelPaths: Set<string> = new Set(),
  skipAssetSubdirs = false,
): Array<{ zipPath: string; fullPath: string }> {
  const results: Array<{ zipPath: string; fullPath: string }> = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ignoreNames.has(entry.name)) continue;
    if (entry.isDirectory() && entry.name.startsWith('.') && entry.name !== '.well-known') continue;
    if (entry.name.startsWith('.env') && entry.name !== '.env.example') continue;
    const fullPath = path.join(dir, entry.name);
    const relPath = path.relative(baseDir, fullPath).split(path.sep).join('/');
    if (ignoreRelPaths.has(relPath)) continue;
    if (skipAssetSubdirs && entry.isDirectory() && relPath.startsWith('assets/')) continue;
    if (entry.isDirectory()) {
      results.push(
        ...collectFilesRecursive(fullPath, baseDir, ignoreNames, ignoreRelPaths, skipAssetSubdirs),
      );
    } else if (entry.isFile()) {
      results.push({ zipPath: relPath, fullPath });
    }
  }
  return results;
}

function buildZipBuffer(entries: Array<{ zipPath: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.zipPath, 'utf8');
    const raw = entry.data;
    const compressed = zlib.deflateRawSync(raw, { level: 6 });
    const useDeflate = compressed.length < raw.length;
    const payload = useDeflate ? compressed : raw;
    const method = useDeflate ? 8 : 0;
    const checksum = crc32(raw);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0x5421, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function ensureBuiltDist(): void {
  const indexHtml = path.join(DIST_DIR, 'index.html');
  const workerJs = path.join(DIST_DIR, '_worker.js');
  if (!fs.existsSync(indexHtml) || !fs.existsSync(workerJs)) {
    execSync('npm run build', { cwd: __dirname, stdio: 'inherit' });
  }
  refreshMemoryCache(db);
}

function sanitizeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed.replace(/^\/+/, '')}`;
  try {
    const u = new URL(candidate);
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      return u.href;
    }
    return null;
  } catch {
    return null;
  }
}

function sanitizeImageSource(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (
    trimmed.startsWith('/logos/') ||
    trimmed.startsWith('/src/assets/') ||
    trimmed.startsWith('/assets/')
  ) {
    return trimmed;
  }
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return trimmed;
  }
  try {
    const u = new URL(trimmed);
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      return u.href;
    }
  } catch {
    return null;
  }
  return null;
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

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function timingSafeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function signSessionToken(email: string): string {
  const exp = Date.now() + 7 * 24 * 60 * 60 * 1000;
  const payload = Buffer.from(JSON.stringify({ email, exp })).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token: string): { email: string } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url');
  if (!timingSafeCompare(sig, expectedSig)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      email?: string;
      exp?: number;
    };
    if (!decoded.email || typeof decoded.exp !== 'number' || decoded.exp <= Date.now()) {
      return null;
    }
    return { email: decoded.email };
  } catch {
    return null;
  }
}

const PRIMARY_ADMIN_EMAILS = new Set([
  'pwgb98936@gmail.com',
  'sarvottamyadav789@gmail.com',
]);

let cachedFirebaseWebApiKey: string | null = null;
function getFirebaseWebApiKey(): string {
  if (cachedFirebaseWebApiKey !== null) return cachedFirebaseWebApiKey;
  const fromEnv = process.env.FIREBASE_WEB_API_KEY?.trim();
  if (fromEnv) {
    cachedFirebaseWebApiKey = fromEnv;
    return cachedFirebaseWebApiKey;
  }
  try {
    const raw = fs.readFileSync(path.resolve(__dirname, 'firebase-applet-config.json'), 'utf8');
    const parsed = JSON.parse(raw) as { apiKey?: string };
    cachedFirebaseWebApiKey = typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '';
  } catch {
    cachedFirebaseWebApiKey = '';
  }
  return cachedFirebaseWebApiKey;
}

const verifiedFirebaseAdminCache = new Map<string, { email: string; expiresAt: number }>();

function decodeJwtExpMs(token: string): number {
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[1]) return Date.now() + 300_000;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      exp?: number;
    };
    if (typeof payload.exp === 'number' && Number.isFinite(payload.exp)) {
      return payload.exp * 1000;
    }
  } catch {
    // ignore malformed JWT payload
  }
  return Date.now() + 300_000;
}

async function verifyFirebaseAdminIdToken(token: string): Promise<{ email: string } | null> {
  if (!token || token.length < 40 || token.length > 8192 || token.split('.').length !== 3) {
    return null;
  }
  const cacheKey = crypto.createHash('sha256').update(token).digest('hex');
  const now = Date.now();
  const cached = verifiedFirebaseAdminCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return { email: cached.email };
  }
  if (cached) {
    verifiedFirebaseAdminCache.delete(cacheKey);
  }

  const apiKey = getFirebaseWebApiKey();
  if (!apiKey) return null;

  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: token }),
        signal: AbortSignal.timeout(5000),
      },
    );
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

    const expMs = decodeJwtExpMs(token);
    const cacheUntil = Math.min(now + 300_000, expMs - 10_000);
    if (cacheUntil > now) {
      if (verifiedFirebaseAdminCache.size >= 100) {
        const oldestKey = verifiedFirebaseAdminCache.keys().next().value;
        if (oldestKey) verifiedFirebaseAdminCache.delete(oldestKey);
      }
      verifiedFirebaseAdminCache.set(cacheKey, { email, expiresAt: cacheUntil });
    }
    return { email };
  } catch {
    return null;
  }
}

async function getBearerAdmin(req: Request): Promise<{ email: string } | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  const sessionAdmin = verifySessionToken(token);
  if (sessionAdmin) return sessionAdmin;
  return await verifyFirebaseAdminIdToken(token);
}

async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const admin = await getBearerAdmin(req);
    if (!admin) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    next();
  } catch {
    res.status(401).json({ error: 'Admin authentication required.' });
  }
}

// === Cloudflare-Style Bot & Flood Shield ===
const BAD_BOT_UA_RE =
  /(^$|curl\/|wget\/|python-requests|python-urllib|aiohttp|httpx|scrapy|go-http-client|java\/|okhttp|ruby|perl|php\/|nikto|sqlmap|nmap|masscan|headlesschrome|phantomjs|puppeteer|playwright|selenium|zgrab|censys|shodan)/i;

const SCANNER_PATH_RE =
  /^\/(\.env|\.git|wp-admin|wp-login\.php|xmlrpc\.php|phpmyadmin|pma|cgi-bin|\.htaccess|\.aws)/i;

interface RateEntry {
  count: number;
  resetAt: number;
  blockedUntil: number;
}

const rateBuckets = new Map<string, RateEntry>();

function getClientIp(req: Request): string {
  const cfIp = req.headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim()) return cfIp.trim();
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
  return req.socket.remoteAddress || 'unknown';
}

function checkRateLimit(bucketKey: string, maxRequests: number, windowMs: number, blockMs: number): {
  allowed: boolean;
  retryAfterSec: number;
} {
  const now = Date.now();
  if (rateBuckets.size > 20000) {
    for (const [k, v] of rateBuckets) {
      if (v.resetAt < now && v.blockedUntil < now) rateBuckets.delete(k);
    }
  }
  let entry = rateBuckets.get(bucketKey);
  if (!entry) {
    entry = { count: 1, resetAt: now + windowMs, blockedUntil: 0 };
    rateBuckets.set(bucketKey, entry);
    return { allowed: true, retryAfterSec: 0 };
  }
  if (entry.blockedUntil > now) {
    return { allowed: false, retryAfterSec: Math.ceil((entry.blockedUntil - now) / 1000) };
  }
  if (now > entry.resetAt) {
    entry.count = 1;
    entry.resetAt = now + windowMs;
    return { allowed: true, retryAfterSec: 0 };
  }
  entry.count += 1;
  if (entry.count > maxRequests) {
    entry.blockedUntil = now + blockMs;
    return { allowed: false, retryAfterSec: Math.ceil(blockMs / 1000) };
  }
  return { allowed: true, retryAfterSec: 0 };
}

function signShieldToken(ip: string): string {
  const exp = Date.now() + 12 * 60 * 60 * 1000;
  const payload = Buffer.from(JSON.stringify({ ip, exp, v: 1 })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(`shield:${payload}`).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyShieldToken(token: string | undefined): boolean {
  if (!token) return false;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return false;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(`shield:${payload}`).digest('base64url');
  if (!timingSafeCompare(sig, expected)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { exp?: number };
    return typeof parsed.exp === 'number' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}

function verifyBrowserProofHeader(headerVal: unknown): boolean {
  if (typeof headerVal !== 'string') return false;
  const [tsStr, sig] = headerVal.split('.');
  const ts = Number(tsStr);
  if (!Number.isFinite(ts) || !sig) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  return Math.abs(nowSec - ts) <= 300;
}

function botProtectionMiddleware(req: Request, res: Response, next: NextFunction): void {
  // Security hardening headers on every response
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

  if (SCANNER_PATH_RE.test(req.path)) {
    res.status(403).json({ error: 'Blocked by Cloudflare Security Shield.' });
    return;
  }

  const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : '';
  const ip = getClientIp(req);
  const isProtectedPath = req.path.startsWith('/api/') || req.path.startsWith('/download/');

  if (isProtectedPath) {
    if (BAD_BOT_UA_RE.test(ua)) {
      res.status(403).json({
        error: 'Automated bot traffic blocked by GB STUDY Bot Shield.',
        challengeRequired: true,
      });
      return;
    }

    if (req.path.startsWith('/api/admin/auth/')) {
      const rl = checkRateLimit(`auth:${ip}`, 10, 15 * 60_000, 15 * 60_000);
      if (!rl.allowed) {
        res.setHeader('Retry-After', String(rl.retryAfterSec));
        res.status(429).json({
          error: `Too many attempts. ${rl.retryAfterSec}s baad try karein.`,
        });
        return;
      }
    } else if (req.path.startsWith('/download/')) {
      const rl = checkRateLimit(`dl:${ip}`, 15, 5 * 60_000, 5 * 60_000);
      if (!rl.allowed) {
        res.setHeader('Retry-After', String(rl.retryAfterSec));
        res.status(429).json({ error: 'Download rate limit exceeded.' });
        return;
      }
    } else if (req.path === '/api/public/events') {
      const rl = checkRateLimit(`sse:${ip}`, 30, 60_000, 30_000);
      if (!rl.allowed) {
        res.setHeader('Retry-After', String(rl.retryAfterSec));
        res.status(429).json({
          error: 'Live stream rate limit exceeded. Thodi der baad retry karein.',
        });
        return;
      }
    } else if (req.path.startsWith('/api/app-frame/')) {
      const rl = checkRateLimit(`frame:${ip}`, 2000, 10_000, 10_000);
      if (!rl.allowed) {
        res.setHeader('Retry-After', String(rl.retryAfterSec));
        res.status(429).json({
          error: 'Too many frame requests. Thodi der baad retry karein.',
        });
        return;
      }
    } else {
      const rl = checkRateLimit(`pub:${ip}`, 90, 10_000, 30_000);
      if (!rl.allowed) {
        res.setHeader('Retry-After', String(rl.retryAfterSec));
        res.status(429).json({
          error: 'Flood protection active. Thodi der baad retry karein.',
        });
        return;
      }
    }
  }

  next();
}

async function startServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', true);
  app.use(botProtectionMiddleware);

  // Same-origin reverse proxy for study apps that block cross-origin iframes
  app.all(
    ['/api/app-frame/:appId/:slot', '/api/app-frame/:appId/:slot/*'],
    express.raw({ type: '*/*', limit: '25mb' }),
    async (req, res) => {
      const qIdx = req.originalUrl.indexOf('?');
      const rawPath = qIdx >= 0 ? req.originalUrl.slice(0, qIdx) : req.originalUrl;
      const rawSearch = qIdx >= 0 ? req.originalUrl.slice(qIdx) : '';
      const match = rawPath.match(/^\/api\/app-frame\/([^/]+)\/(\d+)(\/.*)?$/);
      if (!match) {
        res.status(400).json({ error: 'Invalid app frame route.' });
        return;
      }

      let appId = '';
      try {
        appId = decodeURIComponent(match[1]);
      } catch {
        res.status(400).json({ error: 'Invalid app id.' });
        return;
      }
      const slotParam = match[2];
      const hasTrailingSubpath = Boolean(match[3]);
      const subPath = match[3] || '/';

      let matchedApp = cachedAppsById.get(appId) ?? db.apps.find((a) => a.id === appId);
      if (!matchedApp) {
        try {
          const catalog = await resolveServerCatalog(false);
          matchedApp = catalog.payload.apps.find((a) => a.id === appId);
        } catch {
          // ignore catalog lookup failure
        }
      }

      const resolved = resolveAppFrameTarget(matchedApp, slotParam);
      if (!resolved) {
        res.status(404).send('App frame unavailable.');
        return;
      }

      const framePrefix = `/api/app-frame/${encodeURIComponent(appId)}/${resolved.slot}`;
      if (!hasTrailingSubpath && req.method.toUpperCase() === 'GET') {
        res.redirect(302, `${framePrefix}/${rawSearch}`);
        return;
      }

      if (req.method.toUpperCase() === 'OPTIONS') {
        res.status(204).end();
        return;
      }

      const upstreamUrl = buildUpstreamFrameTargetUrl(resolved.baseUrl, subPath, rawSearch);
      const upstreamOrigin = resolved.baseUrl.origin;
      const forwardHeaders: Record<string, string> = {
        origin: upstreamOrigin,
        referer: `${upstreamOrigin}/`,
        'user-agent':
          typeof req.headers['user-agent'] === 'string' && req.headers['user-agent']
            ? req.headers['user-agent']
            : 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
      };

      const passthroughNames = [
        'accept',
        'accept-language',
        'content-type',
        'range',
        'if-none-match',
        'if-modified-since',
        'authorization',
      ];
      for (const name of passthroughNames) {
        const v = req.headers[name];
        if (typeof v === 'string' && v) forwardHeaders[name] = v;
      }
      for (const [k, v] of Object.entries(req.headers)) {
        const low = k.toLowerCase();
        if (
          low.startsWith('x-') &&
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
          low !== 'x-requested-with' &&
          typeof v === 'string' &&
          v
        ) {
          forwardHeaders[k] = v;
        }
      }
      const filteredCookie = filterInboundFrameCookies(
        typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined,
      );
      if (filteredCookie) forwardHeaders.cookie = filteredCookie;

      const method = req.method.toUpperCase();
      const hasBody = method !== 'GET' && method !== 'HEAD';
      const rawBody =
        hasBody && Buffer.isBuffer(req.body) && req.body.length > 0
          ? new Uint8Array(req.body)
          : undefined;

      try {
        const upstreamRes = await fetch(upstreamUrl.href, {
          method,
          headers: forwardHeaders,
          body: rawBody,
          redirect: 'manual',
          signal: AbortSignal.timeout(25_000),
        });

        res.status(upstreamRes.status);

        upstreamRes.headers.forEach((val, key) => {
          if (shouldCopyFrameResponseHeader(key)) {
            res.setHeader(key, val);
          }
        });

        const locationHeader = upstreamRes.headers.get('location');
        if (locationHeader) {
          res.setHeader(
            'location',
            rewriteUpstreamRedirectLocation(locationHeader, upstreamOrigin, framePrefix),
          );
        }

        const setCookies =
          typeof upstreamRes.headers.getSetCookie === 'function'
            ? upstreamRes.headers.getSetCookie()
            : [];
        if (setCookies.length > 0) {
          const isHttps =
            req.protocol === 'https' || req.headers['x-forwarded-proto'] === 'https';
          res.setHeader(
            'set-cookie',
            setCookies.map((c) => rewriteFrameSetCookie(c, framePrefix, isHttps)),
          );
        }

        if (method === 'HEAD' || upstreamRes.status === 204 || upstreamRes.status === 304) {
          await upstreamRes.body?.cancel().catch(() => undefined);
          res.end();
          return;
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
          res.setHeader('content-type', 'text/html; charset=utf-8');
          res.setHeader('cache-control', 'no-store');
          res.send(rewriteHtmlForFrame(html, framePrefix, upstreamOrigin));
          return;
        }

        if (isCss) {
          const css = await upstreamRes.text();
          res.setHeader('content-type', 'text/css; charset=utf-8');
          res.send(rewriteCssForFrame(css, framePrefix));
          return;
        }

        if (isJs) {
          const js = await upstreamRes.text();
          res.setHeader('content-type', 'application/javascript; charset=utf-8');
          res.send(rewriteJsForFrame(js, upstreamUrl));
          return;
        }

        const buf = Buffer.from(await upstreamRes.arrayBuffer());
        res.send(buf);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Frame proxy failed';
        if (!res.headersSent) {
          res.status(502).json({ error: message });
        }
      }
    },
  );

  app.use(express.json({ limit: '12mb' }));

  app.post('/api/public/shield-handshake', (req, res) => {
    const proof = req.headers['x-gb-shield'];
    const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : '';
    if (!verifyBrowserProofHeader(proof) || BAD_BOT_UA_RE.test(ua)) {
      res.status(403).json({ error: 'Bot verification failed.', challengeRequired: true });
      return;
    }
    const token = signShieldToken(getClientIp(req));
    res.setHeader(
      'Set-Cookie',
      `__gb_cf_shield=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200`,
    );
    res.json({ ok: true, token });
  });

  // Real-time Server-Sent Events stream for instant multi-device updates
  app.get('/api/public/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write(`retry: 3000\nevent: connected\ndata: ${JSON.stringify({ v: cachedBootstrapEtag })}\n\n`);

    sseClients.add(res);
    const heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(heartbeat);
        sseClients.delete(res);
      }
    }, 25_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
  });

  function syncServerCatalogFromState(state: DatabaseState): void {
    const now = Date.now();
    const sortedApps = [...state.apps].sort((a, b) => a.sort_order - b.sort_order).map(toPublicApp);
    const sortedStreamApps = [...(state.streamApps ?? [])]
      .sort((a, b) => a.sort_order - b.sort_order)
      .map(toPublicStreamApp);
    const sortedSlides = [...state.sliderPhotos]
      .sort((a, b) => a.sort_order - b.sort_order)
      .map(toPublicSlide);

    const payload: ServerCatalogPayload = {
      source: 'server-db',
      version: now,
      apps: sortedApps,
      streamApps: sortedStreamApps,
      sliderPhotos: sortedSlides,
      socialLinks: getPublicSocialLinksFromState(state),
      headerTitle: state.siteBranding.header_title || '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘',
      messages: [],
      embedPolicies: getEmbedPoliciesSnapshot(state),
      telegramStats: getCurrentTelegramStats(state),
    };
    const buffer = Buffer.from(JSON.stringify(payload), 'utf8');
    const etag = `"cat-${crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 20)}"`;
    cachedServerCatalog = {
      payload,
      buffer,
      etag,
      fetchedAt: now,
      fromBackup: false,
    };

    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmpBackup = `${CATALOG_BACKUP_PATH}.${process.pid}.tmp`;
      fs.writeFileSync(tmpBackup, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmpBackup, CATALOG_BACKUP_PATH);
    } catch {
      // non-fatal disk backup error
    }
  }

  syncServerCatalogFromState(db);

  async function resolveServerCatalog(forceRefresh = false) {
    const now = Date.now();
    if (
      !forceRefresh &&
      cachedServerCatalog &&
      now - cachedServerCatalog.fetchedAt < SERVER_CATALOG_TTL_MS
    ) {
      return cachedServerCatalog;
    }

    const restCatalog = await fetchServerFirestoreCatalogFromRest(false);
    if (restCatalog && restCatalog.apps.length > 0) {
      firestoreRestBackoffUntil = 0;
      const localMutationAt = db.lastAdminMutationAt ?? 0;
      const restVersion = typeof restCatalog.version === 'number' ? restCatalog.version : 0;
      if (localMutationAt > restVersion) {
        syncServerCatalogFromState(db);
        if (cachedServerCatalog) {
          return cachedServerCatalog;
        }
      }

      const mergedSliders =
        restCatalog.sliderPhotos.length > 0
          ? [...restCatalog.sliderPhotos].sort((a, b) => a.sort_order - b.sort_order).map(toPublicSlide)
          : [...db.sliderPhotos].sort((a, b) => a.sort_order - b.sort_order).map(toPublicSlide);

      const restIds = new Set(restCatalog.apps.map((a) => a.id));
      const newerLocalApps = db.apps.filter((localApp) => {
        if (restIds.has(localApp.id)) return false;
        const createdMs = Date.parse(localApp.created_at || '');
        return Number.isFinite(createdMs) && createdMs > restVersion - 30_000;
      });
      const sortedRawApps = [...restCatalog.apps, ...newerLocalApps].sort(
        (a, b) => a.sort_order - b.sort_order,
      );
      const publicApps = sortedRawApps.map(toPublicApp);

      const payload: ServerCatalogPayload = {
        source: newerLocalApps.length > 0 ? 'server-db' : 'firestore',
        version: newerLocalApps.length > 0 ? Math.max(restVersion, localMutationAt, now) : restVersion,
        apps: publicApps,
        streamApps: [...restCatalog.streamApps].sort((a, b) => a.sort_order - b.sort_order).map(toPublicStreamApp),
        sliderPhotos: mergedSliders,
        socialLinks: {
          ...getPublicSocialLinksFromState(db),
          ...restCatalog.socialLinks,
        },
        headerTitle: restCatalog.headerTitle || db.siteBranding.header_title || '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘',
        messages: [],
        embedPolicies: getEmbedPoliciesSnapshot(db),
        telegramStats: getCurrentTelegramStats(db),
      };
      const buffer = Buffer.from(JSON.stringify(payload), 'utf8');
      const etag = `"cat-${crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 20)}"`;
      cachedServerCatalog = { payload, buffer, etag, fetchedAt: now, fromBackup: false };

      try {
        db.apps = sortedRawApps;
        db.streamApps = restCatalog.streamApps;
        for (const app of db.apps) {
          if (!db.linkCounters[app.id]) db.linkCounters[app.id] = [0, 0, 0, 0];
        }
        if (restCatalog.sliderPhotos.length > 0) db.sliderPhotos = restCatalog.sliderPhotos;
        if (restCatalog.headerTitle) {
          db.siteBranding = { header_title: restCatalog.headerTitle, updated_at: new Date().toISOString() };
        }
        db.socialLinks = { ...db.socialLinks, ...restCatalog.socialLinks };
        db.messages = [];
        saveDatabase(db, false);
        refreshMemoryCache(db);

        fs.mkdirSync(DATA_DIR, { recursive: true });
        const tmpBackup = `${CATALOG_BACKUP_PATH}.${process.pid}.tmp`;
        fs.writeFileSync(tmpBackup, JSON.stringify(payload), 'utf8');
        fs.renameSync(tmpBackup, CATALOG_BACKUP_PATH);
      } catch {
        // non-fatal disk backup error
      }
      return cachedServerCatalog;
    }

    if (db.apps.length > 0) {
      if (
        !cachedServerCatalog ||
        (db.lastAdminMutationAt ?? 0) > (cachedServerCatalog.payload.version ?? 0) ||
        cachedServerCatalog.payload.apps.length !== db.apps.length
      ) {
        syncServerCatalogFromState(db);
      }
      if (cachedServerCatalog && cachedServerCatalog.payload.apps.length > 0) {
        return { ...cachedServerCatalog, fromBackup: true };
      }
    }

    try {
      if (fs.existsSync(CATALOG_BACKUP_PATH)) {
        const parsed = JSON.parse(fs.readFileSync(CATALOG_BACKUP_PATH, 'utf8')) as ServerCatalogPayload;
        if (
          parsed &&
          Array.isArray(parsed.apps) &&
          parsed.apps.length > 0 &&
          (db.lastAdminMutationAt ?? 0) <= (parsed.version ?? 0)
        ) {
          const recovered: ServerCatalogPayload = {
            ...parsed,
            streamApps: Array.isArray(parsed.streamApps) ? parsed.streamApps : [],
            messages: [],
            source: 'server-backup',
          };
          const buffer = Buffer.from(JSON.stringify(recovered), 'utf8');
          const etag = `"cat-${crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 20)}"`;
          cachedServerCatalog = { payload: recovered, buffer, etag, fetchedAt: now, fromBackup: true };
          return cachedServerCatalog;
        }
      }
    } catch {
      // ignore corrupt disk backup
    }

    syncServerCatalogFromState(db);
    return cachedServerCatalog!;
  }

  app.get('/api/public/catalog', async (req, res) => {
    const forceFresh = req.query?.fresh === '1' || Boolean(req.query?._ts);
    const resolved = await resolveServerCatalog(forceFresh);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('ETag', resolved.etag);
    res.setHeader('X-GB-Catalog-Source', resolved.payload.source);
    if (!forceFresh && req.headers['if-none-match'] === resolved.etag) {
      res.status(304).end();
      return;
    }
    res.status(200).send(resolved.buffer);
  });

  app.post('/api/public/catalog-purge', async (req, res) => {
    const now = Date.now();
    const force = req.body?.force === true;
    if (!force && now - lastServerPurgeAt < SERVER_PURGE_COOLDOWN_MS && cachedServerCatalog) {
      res.json({
        ok: true,
        refreshed: false,
        cooldown: true,
        appsCount: cachedServerCatalog.payload.apps.length,
      });
      return;
    }
    lastServerPurgeAt = now;
    const recentLocalMutation =
      (db.lastAdminMutationAt ?? 0) > 0 && now - (db.lastAdminMutationAt ?? 0) < 60_000;
    if (now < firestoreRestBackoffUntil || recentLocalMutation) {
      syncServerCatalogFromState(db);
      notifyLiveSubscribers();
      res.json({
        ok: true,
        refreshed: true,
        appsCount: cachedServerCatalog?.payload.apps.length ?? db.apps.length,
        source: cachedServerCatalog?.payload.source ?? 'server-db',
      });
      return;
    }
    const resolved = await resolveServerCatalog(true);
    notifyLiveSubscribers();
    res.json({
      ok: true,
      refreshed: !resolved.fromBackup,
      appsCount: resolved.payload.apps.length,
      source: resolved.payload.source,
    });
  });

  // High-throughput public bootstrap served from RAM cache with ETag validation
  app.get('/api/public/bootstrap', (req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    res.setHeader('ETag', cachedBootstrapEtag);
    if (req.headers['if-none-match'] === cachedBootstrapEtag) {
      res.status(304).end();
      return;
    }
    res.status(200).send(cachedBootstrapBuffer);
  });

  app.get('/api/public/apps/:id', (req, res) => {
    const item = cachedPublicAppsById.get(req.params.id);
    if (!item) {
      res.status(404).json({ error: 'App nahi mila.' });
      return;
    }
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    res.json({ app: item });
  });

  // Optional live Telegram Bot getChatMember verification (enabled when TELEGRAM_BOT_TOKEN is set)
  const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
  let cachedTelegramBotInfo: { username: string; fetchedAt: number } | null = null;
  let lastTelegramUpdateOffset = 0;
  const telegramVerifyCodes = new Map<string, { userId: number; seenAt: number }>();

  async function resolveTelegramBotInfo(): Promise<{ username: string } | null> {
    if (!TELEGRAM_BOT_TOKEN) return null;
    const now = Date.now();
    if (cachedTelegramBotInfo && now - cachedTelegramBotInfo.fetchedAt < 3_600_000) {
      return { username: cachedTelegramBotInfo.username };
    }
    try {
      const r = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getMe`, {
        signal: AbortSignal.timeout(4500),
      });
      if (!r.ok) return null;
      const data = (await r.json()) as { ok?: boolean; result?: { username?: string } };
      const username = data.ok ? data.result?.username?.trim() : '';
      if (!username) return null;
      cachedTelegramBotInfo = { username, fetchedAt: now };
      return { username };
    } catch {
      return null;
    }
  }

  async function syncTelegramBotStartCodes(): Promise<void> {
    if (!TELEGRAM_BOT_TOKEN) return;
    const now = Date.now();
    for (const [k, v] of telegramVerifyCodes) {
      if (now - v.seenAt > 30 * 60_000) telegramVerifyCodes.delete(k);
    }
    try {
      const url = new URL(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getUpdates`);
      url.searchParams.set('limit', '100');
      url.searchParams.set('timeout', '0');
      url.searchParams.set('allowed_updates', JSON.stringify(['message']));
      if (lastTelegramUpdateOffset > 0) {
        url.searchParams.set('offset', String(lastTelegramUpdateOffset));
      }
      const r = await fetch(url.toString(), { signal: AbortSignal.timeout(5000) });
      if (!r.ok) return;
      const data = (await r.json()) as {
        ok?: boolean;
        result?: Array<{
          update_id?: number;
          message?: {
            text?: string;
            from?: { id?: number; is_bot?: boolean };
          };
        }>;
      };
      if (!data.ok || !Array.isArray(data.result)) return;
      for (const upd of data.result) {
        if (typeof upd.update_id === 'number' && upd.update_id >= lastTelegramUpdateOffset) {
          lastTelegramUpdateOffset = upd.update_id + 1;
        }
        const text = upd.message?.text?.trim() || '';
        const uid = upd.message?.from?.id;
        if (!uid || upd.message?.from?.is_bot) continue;
        const match = /^\/start(?:@\w+)?\s+verify_([a-zA-Z0-9_-]{6,64})$/.exec(text);
        if (match) {
          telegramVerifyCodes.set(match[1], { userId: uid, seenAt: now });
        }
      }
    } catch {
      // ignore transient Telegram API errors
    }
  }

  app.get('/api/public/social-gate/config', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const bot = await resolveTelegramBotInfo();
    res.json({
      telegramBotVerification: Boolean(bot?.username),
      botUsername: bot?.username || null,
    });
  });

  app.post('/api/public/social-gate/verify-telegram', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!TELEGRAM_BOT_TOKEN) {
      res.json({ mode: 'client', verified: false, reason: 'bot_not_configured' });
      return;
    }
    const rawCode = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    if (!/^[a-zA-Z0-9_-]{6,64}$/.test(rawCode)) {
      res.status(400).json({ verified: false, error: 'Invalid verification code.' });
      return;
    }

    await syncTelegramBotStartCodes();
    const record = telegramVerifyCodes.get(rawCode);
    if (!record) {
      res.json({
        mode: 'bot',
        verified: false,
        reason: 'bot_not_started',
        message: 'Pehle Telegram Channel Join karke Bot me "Start" dabayein, phir Verify karein.',
      });
      return;
    }

    const channelSlug = extractTelegramUsername(db.socialLinks.telegram) || 'GBFreestudy';
    try {
      const r = await fetch(
        `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getChatMember?chat_id=${encodeURIComponent(`@${channelSlug}`)}&user_id=${record.userId}`,
        { signal: AbortSignal.timeout(5000) },
      );
      const data = (await r.json()) as {
        ok?: boolean;
        result?: { status?: string };
        description?: string;
      };
      const status = data.ok ? data.result?.status : '';
      const isMember = status === 'member' || status === 'administrator' || status === 'creator';
      if (isMember) {
        res.json({ mode: 'bot', verified: true, status });
        return;
      }
      res.json({
        mode: 'bot',
        verified: false,
        reason: 'not_joined',
        status: status || 'left',
        message:
          'Aapne abhi Telegram channel join nahi kiya hai! Pehle Channel Join karein, phir Verify dabayein.',
      });
    } catch {
      res.status(502).json({
        mode: 'bot',
        verified: false,
        reason: 'telegram_unreachable',
        message: 'Telegram server se verification nahi ho paayi. Dobara try karein.',
      });
    }
  });

  app.get('/api/public/media/app/:id', async (req, res) => {
    const id = req.params.id;
    const reqVersion = typeof req.query?.v === 'string' ? req.query.v.trim() : '';
    let item = cachedAppsById.get(id);
    let resolved = item ? resolveUpgradedAppLogo(item.id, item.logo_url) : null;

    const needsLiveFetch =
      !resolved ||
      (resolved === '/logos/physics-w-logo.jpg' && id !== 'dc17d565-e07c-4aaa-aef7-2b8c198190dd') ||
      (reqVersion && resolved.startsWith('data:image/') && shortMediaHash(resolved) !== reqVersion) ||
      (!resolved.startsWith('data:image/') && !resolved.startsWith('/'));

    if (needsLiveFetch) {
      try {
        const docRes = await fetch(`${FIRESTORE_DOCS_BASE}/apps/${encodeURIComponent(id)}`, {
          signal: AbortSignal.timeout(4500),
          headers: { Accept: 'application/json' },
        });
        if (docRes.ok) {
          const docJson = (await docRes.json()) as { fields?: Record<string, unknown> };
          const fields = decodeFirestoreRestFields(docJson.fields);
          const freshApp = normalizeServerRestApp(fields, id);
          if (freshApp.logo_url) {
            cachedAppsById.set(id, freshApp);
            item = freshApp;
            resolved = resolveUpgradedAppLogo(freshApp.id, freshApp.logo_url);
          }
        }
      } catch {
        // fallback to cached entry
      }
    }

    if (resolved && resolved.startsWith('/')) {
      res.setHeader('Cache-Control', 'no-store');
      res.redirect(302, resolved);
      return;
    }
    const decoded = decodeDataImageUrl(resolved);
    if (!decoded) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', decoded.contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.status(200).send(decoded.data);
  });

  app.get('/api/public/media/stream/:id', (req, res) => {
    const item = cachedStreamAppsById.get(req.params.id);
    const decoded = decodeDataImageUrl(item?.icon_url);
    if (!decoded) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', decoded.contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.status(200).send(decoded.data);
  });

  app.get('/api/public/media/slide/:id', (req, res) => {
    const slide = cachedSlidesById.get(req.params.id);
    const decoded = decodeDataImageUrl(slide?.image_data);
    if (!decoded) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', decoded.contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.status(200).send(decoded.data);
  });

  app.get('/api/public/media/message/:id', async (req, res) => {
    let msg = cachedMessagesById.get(req.params.id);
    if (!msg || !msg.image_data?.startsWith('data:image/')) {
      try {
        const restRes = await fetch(`${FIRESTORE_DOCS_BASE}/messages/${encodeURIComponent(req.params.id)}`, {
          signal: AbortSignal.timeout(4500),
          headers: { Accept: 'application/json' },
        });
        if (restRes.ok) {
          const docJson = (await restRes.json()) as { fields?: Record<string, unknown> };
          const fields = decodeFirestoreRestFields(docJson.fields);
          msg = normalizeServerRestMessage(fields, req.params.id);
        }
      } catch {
        // ignore fallback lookup error
      }
    }
    const decoded = decodeDataImageUrl(msg?.image_data);
    if (!decoded) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', decoded.contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.status(200).send(decoded.data);
  });

  app.get('/api/public/telegram-stats', async (_req, res) => {
    const telegramStats = await resolveTelegramStats(db);
    res.setHeader('Cache-Control', 'public, max-age=30');
    res.json({ telegramStats });
  });

  app.get('/api/public/embed-check', async (req, res) => {
    const targetUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const currentOrigin =
      typeof req.query.origin === 'string' && req.query.origin.trim()
        ? req.query.origin.trim()
        : `${req.protocol}://${req.get('host') || 'localhost'}`;
    if (!targetUrl) {
      res.json({ embeddable: true });
      return;
    }
    const policy = await probeEmbedPolicy(targetUrl);
    const embeddable = isOriginAllowedByEmbedPolicy(policy, targetUrl, currentOrigin);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json({ embeddable });
  });

  let pendingCounterSave = false;
  app.post('/api/public/assign-link', (req, res) => {
    const shieldHeader =
      typeof req.headers['x-gb-shield-token'] === 'string'
        ? req.headers['x-gb-shield-token']
        : undefined;
    if (!verifyShieldToken(shieldHeader) && !verifyBrowserProofHeader(req.headers['x-gb-shield'])) {
      res.status(403).json({ error: 'Security check required.', challengeRequired: true });
      return;
    }
    const appId = typeof req.body?.appId === 'string' ? req.body.appId.trim() : '';
    const item = cachedAppsById.get(appId);
    if (!item) {
      res.status(404).json({ error: 'App not found' });
      return;
    }
    const availableSlots: number[] = [];
    if (item.app_url?.trim()) availableSlots.push(1);
    if (item.app_url_2?.trim()) availableSlots.push(2);
    if (item.app_url_3?.trim()) availableSlots.push(3);
    if (item.app_url_4?.trim()) availableSlots.push(4);

    if (availableSlots.length === 0) {
      res.json({ slot: 1 });
      return;
    }

    const counts = db.linkCounters[item.id] ?? [0, 0, 0, 0];
    let chosenSlot = availableSlots[0];
    let minCount = counts[chosenSlot - 1] ?? 0;
    for (const s of availableSlots) {
      const c = counts[s - 1] ?? 0;
      if (c < minCount) {
        minCount = c;
        chosenSlot = s;
      }
    }
    counts[chosenSlot - 1] = (counts[chosenSlot - 1] ?? 0) + 1;
    db.linkCounters[item.id] = counts;

    // Batch disk writes for counters to handle 500k+ traffic smoothly
    if (!pendingCounterSave) {
      pendingCounterSave = true;
      setTimeout(() => {
        pendingCounterSave = false;
        saveDatabase(db, false);
      }, 2000);
    }

    res.json({ slot: chosenSlot });
  });

  // Visitor & active user tracking (500k+ scalable)
  const activeVisitors = new Map<string, number>();
  let pendingAnalyticsSave = false;

  function hashVisitor(visitorId: string): string {
    return crypto.createHash('sha256').update(visitorId).digest('hex').slice(0, 12);
  }

  function getLikedIdsForVisitor(visitorHash: string): string[] {
    const liked: string[] = [];
    for (const msg of db.messages) {
      const voters = db.messageLikes[msg.id];
      if (Array.isArray(voters) && voters.includes(visitorHash)) {
        liked.push(msg.id);
      }
    }
    return liked;
  }

  function recordVisit(visitorId: string): void {
    const cleanId = visitorId.trim().slice(0, 64);
    if (!cleanId) return;
    const vHash = hashVisitor(cleanId);
    const now = Date.now();
    activeVisitors.set(vHash, now);

    const today = getIstDateKey();
    if (db.analytics.todayDate !== today) {
      db.analytics.todayDate = today;
      db.analytics.todayVisitorHashes = [];
    }

    db.analytics.totalVisits += 1;
    if (!db.analytics.recentVisitorHashes.includes(vHash)) {
      db.analytics.recentVisitorHashes.push(vHash);
      if (db.analytics.recentVisitorHashes.length > 25000) {
        db.analytics.recentVisitorHashes.splice(0, 12500);
        db.analytics.uniqueBaseCount += 12500;
      }
    }
    if (!db.analytics.todayVisitorHashes.includes(vHash) && db.analytics.todayVisitorHashes.length < 50000) {
      db.analytics.todayVisitorHashes.push(vHash);
    }

    if (!pendingAnalyticsSave) {
      pendingAnalyticsSave = true;
      setTimeout(() => {
        pendingAnalyticsSave = false;
        saveDatabase(db, false);
      }, 6000);
    }
  }

  function getSiteStats(): SiteStats {
    const cutoff = Date.now() - 5 * 60_000;
    for (const [k, ts] of activeVisitors) {
      if (ts < cutoff) activeVisitors.delete(k);
    }
    const today = getIstDateKey();
    const todayUnique =
      db.analytics.todayDate === today ? db.analytics.todayVisitorHashes.length : 0;
    return {
      totalUniqueUsers: db.analytics.uniqueBaseCount + db.analytics.recentVisitorHashes.length,
      todayUniqueUsers: todayUnique,
      activeNow: Math.max(activeVisitors.size, sseClients.size),
      totalVisits: db.analytics.totalVisits,
    };
  }

  app.post('/api/public/visit', (req, res) => {
    const visitorId =
      typeof req.body?.visitorId === 'string' && req.body.visitorId.trim()
        ? req.body.visitorId.trim()
        : getClientIp(req);
    recordVisit(visitorId);
    res.json({ ok: true });
  });

  function getUserReactionMap(visitorHash: string): Record<string, MessageReactionKey> {
    const out: Record<string, MessageReactionKey> = {};
    for (const [mid, map] of Object.entries(db.messageReactions)) {
      const val = map?.[visitorHash];
      if (val && (MESSAGE_REACTION_KEYS as string[]).includes(val)) {
        out[mid] = val;
      }
    }
    return out;
  }

  function getUserPollVoteMap(visitorHash: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [mid, map] of Object.entries(db.messagePollVotes)) {
      const val = map?.[visitorHash];
      if (typeof val === 'string' && val) {
        out[mid] = val;
      }
    }
    return out;
  }

  let pendingEngagementFlush: ReturnType<typeof setTimeout> | null = null;
  let pendingCatalogMsgRefresh: ReturnType<typeof setTimeout> | null = null;
  let cachedStatsJson = '';
  let cachedStatsAt = 0;

  function scheduleEngagementSave(): void {
    cachedStatsAt = 0;
    if (!pendingCatalogMsgRefresh) {
      pendingCatalogMsgRefresh = setTimeout(() => {
        pendingCatalogMsgRefresh = null;
        refreshCachedCatalogMessagesBuffer();
      }, 2000);
    }
    if (!pendingEngagementFlush) {
      pendingEngagementFlush = setTimeout(() => {
        pendingEngagementFlush = null;
        saveEngagementFile(db);
      }, 1200);
    }
  }

  function signEngagementReceipt(kind: 'react' | 'vote', msgId: string, value: string): string {
    const payload = Buffer.from(JSON.stringify({ k: kind, m: msgId, v: value })).toString('base64url');
    const sig = crypto
      .createHmac('sha256', SESSION_SECRET)
      .update(`eng:${payload}`)
      .digest('base64url')
      .slice(0, 22);
    return `${payload}.${sig}`;
  }

  function verifyEngagementReceipt(
    token: unknown,
    expectedKind: 'react' | 'vote',
    expectedMsgId: string,
  ): string | null {
    if (typeof token !== 'string' || !token) return null;
    const [payload, sig] = token.split('.');
    if (!payload || !sig) return null;
    const expectedSig = crypto
      .createHmac('sha256', SESSION_SECRET)
      .update(`eng:${payload}`)
      .digest('base64url')
      .slice(0, 22);
    if (!timingSafeCompare(sig, expectedSig)) return null;
    try {
      const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
        k?: string;
        m?: string;
        v?: string;
      };
      if (parsed.k !== expectedKind || parsed.m !== expectedMsgId || typeof parsed.v !== 'string') {
        return null;
      }
      return parsed.v;
    } catch {
      return null;
    }
  }

  function refreshCachedCatalogMessagesBuffer(): void {
    if (!cachedServerCatalog) return;
    const updatedPayload: ServerCatalogPayload = {
      ...cachedServerCatalog.payload,
      messages: sortMessagesNewest(db.messages).map((m) =>
        toPublicMessage(overlayMessageEngagement(m, db)),
      ),
    };
    const buffer = Buffer.from(JSON.stringify(updatedPayload), 'utf8');
    const etag = `"cat-${crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 20)}"`;
    cachedServerCatalog = {
      ...cachedServerCatalog,
      payload: updatedPayload,
      buffer,
      etag,
    };
  }

  async function ensureMessageExistsInDb(messageId: string): Promise<number> {
    let idx = db.messages.findIndex((m) => m.id === messageId);
    if (idx >= 0) return idx;
    await resolveServerCatalog(true);
    idx = db.messages.findIndex((m) => m.id === messageId);
    return idx;
  }

  app.get('/api/public/messages/stats', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ stats: {} });
  });

  app.get('/api/public/messages', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      messages: [],
      likedIds: [],
      userReactions: {},
      userVotes: {},
    });
  });

  app.post('/api/public/messages/:id/react', async (req, res) => {
    const msgId = req.params.id;
    const idx = await ensureMessageExistsInDb(msgId);
    if (idx < 0) {
      res.status(404).json({ error: 'Message nahi mila.' });
      return;
    }
    const visitorId =
      typeof req.body?.visitorId === 'string' && req.body.visitorId.trim()
        ? req.body.visitorId.trim()
        : getClientIp(req);
    const vHash = hashVisitor(visitorId);
    const requested = typeof req.body?.reaction === 'string' ? req.body.reaction : null;
    if (requested !== null && !(MESSAGE_REACTION_KEYS as string[]).includes(requested)) {
      res.status(400).json({ error: 'Invalid reaction emoji.' });
      return;
    }

    const rVoters = { ...(db.messageReactions[msgId] ?? {}) };
    const rBase: Partial<Record<MessageReactionKey, number>> = {
      ...(db.messageReactionBaseCounts[msgId] ?? {}),
    };
    const current = rVoters[vHash];
    if (current) {
      if (!requested || current === requested) {
        delete rVoters[vHash];
      } else {
        rVoters[vHash] = requested as MessageReactionKey;
      }
    } else {
      const prevCompacted = verifyEngagementReceipt(req.body?.prevReceipt, 'react', msgId);
      if (prevCompacted && (MESSAGE_REACTION_KEYS as string[]).includes(prevCompacted)) {
        const prevKey = prevCompacted as MessageReactionKey;
        if ((rBase[prevKey] ?? 0) > 0) {
          rBase[prevKey] = Math.max(0, (rBase[prevKey] ?? 0) - 1);
          if (rBase[prevKey] === 0) delete rBase[prevKey];
        }
        if (requested && requested !== prevCompacted) {
          rVoters[vHash] = requested as MessageReactionKey;
        }
      } else if (requested) {
        rVoters[vHash] = requested as MessageReactionKey;
      }
    }

    const entries = Object.entries(rVoters);
    if (entries.length > 15000) {
      const compactSlice = entries.slice(0, 5000);
      for (const [key, emoji] of compactSlice) {
        rBase[emoji] = (rBase[emoji] ?? 0) + 1;
        delete rVoters[key];
      }
    }

    db.messageReactions[msgId] = rVoters;
    db.messageReactionBaseCounts[msgId] = rBase;

    const legacyVoters = [...(db.messageLikes[msgId] ?? [])];
    if (rVoters[vHash]) {
      if (!legacyVoters.includes(vHash)) legacyVoters.push(vHash);
    } else {
      const pos = legacyVoters.indexOf(vHash);
      if (pos >= 0) legacyVoters.splice(pos, 1);
    }
    db.messageLikes[msgId] = legacyVoters;

    const updatedMsg = overlayMessageEngagement(db.messages[idx], db);
    db.messages[idx] = updatedMsg;
    scheduleEngagementSave();

    const activeReaction = rVoters[vHash] ?? null;
    res.json({
      message: toPublicMessage(updatedMsg),
      likedIds: getLikedIdsForVisitor(vHash),
      userReactions: getUserReactionMap(vHash),
      userVotes: getUserPollVoteMap(vHash),
      reactionReceipt: activeReaction
        ? signEngagementReceipt('react', msgId, activeReaction)
        : null,
    });
  });

  app.post('/api/public/messages/:id/vote', async (req, res) => {
    const msgId = req.params.id;
    const idx = await ensureMessageExistsInDb(msgId);
    if (idx < 0) {
      res.status(404).json({ error: 'Poll post nahi mila.' });
      return;
    }
    const baseMsg = overlayMessageEngagement(db.messages[idx], db);
    if (!baseMsg.poll || baseMsg.poll.options.length < 2) {
      res.status(400).json({ error: 'Is post par koi active poll nahi hai.' });
      return;
    }
    const optionId = typeof req.body?.optionId === 'string' ? req.body.optionId.trim() : '';
    if (!baseMsg.poll.options.some((opt) => opt.id === optionId)) {
      res.status(400).json({ error: 'Valid poll option select karein.' });
      return;
    }
    const visitorId =
      typeof req.body?.visitorId === 'string' && req.body.visitorId.trim()
        ? req.body.visitorId.trim()
        : getClientIp(req);
    const vHash = hashVisitor(visitorId);

    const pVoters = { ...(db.messagePollVotes[msgId] ?? {}) };
    const pBase = { ...(db.messagePollBaseCounts[msgId] ?? {}) };
    if (!pVoters[vHash]) {
      const prevCompacted = verifyEngagementReceipt(req.body?.prevReceipt, 'vote', msgId);
      if (prevCompacted && prevCompacted !== optionId && (pBase[prevCompacted] ?? 0) > 0) {
        pBase[prevCompacted] = Math.max(0, (pBase[prevCompacted] ?? 0) - 1);
      }
    }
    pVoters[vHash] = optionId;

    const entries = Object.entries(pVoters);
    if (entries.length > 15000) {
      const compactSlice = entries.slice(0, 5000);
      for (const [key, votedOpt] of compactSlice) {
        pBase[votedOpt] = (pBase[votedOpt] ?? 0) + 1;
        delete pVoters[key];
      }
    }

    db.messagePollVotes[msgId] = pVoters;
    db.messagePollBaseCounts[msgId] = pBase;
    const updatedMsg = overlayMessageEngagement(db.messages[idx], db);
    db.messages[idx] = updatedMsg;
    scheduleEngagementSave();

    res.json({
      message: toPublicMessage(updatedMsg),
      userReactions: getUserReactionMap(vHash),
      userVotes: getUserPollVoteMap(vHash),
      voteReceipt: signEngagementReceipt('vote', msgId, optionId),
    });
  });

  app.post('/api/public/messages/:id/like', async (req, res) => {
    const msgId = req.params.id;
    const idx = await ensureMessageExistsInDb(msgId);
    if (idx < 0) {
      res.status(404).json({ error: 'Message nahi mila.' });
      return;
    }
    const visitorId =
      typeof req.body?.visitorId === 'string' && req.body.visitorId.trim()
        ? req.body.visitorId.trim()
        : getClientIp(req);
    const vHash = hashVisitor(visitorId);
    const action = req.body?.action === 'unlike' ? 'unlike' : 'like';
    const msg = db.messages[idx];
    const voters = db.messageLikes[msg.id] ?? [];
    const base = typeof db.messageLikeBaseCounts[msg.id] === 'number' ? db.messageLikeBaseCounts[msg.id] : 0;

    const rVoters = { ...(db.messageReactions[msg.id] ?? {}) };
    const existingIdx = voters.indexOf(vHash);
    if (action === 'unlike') {
      if (existingIdx >= 0) voters.splice(existingIdx, 1);
      delete rVoters[vHash];
    } else {
      if (existingIdx < 0) voters.push(vHash);
      rVoters[vHash] = '❤️';
    }

    db.messageLikes[msg.id] = voters;
    db.messageLikeBaseCounts[msg.id] = base;
    db.messageReactions[msg.id] = rVoters;
    const updatedMsg = overlayMessageEngagement(msg, db);
    db.messages[idx] = updatedMsg;
    scheduleEngagementSave();
    res.json({
      message: toPublicMessage(updatedMsg),
      liked: Boolean(rVoters[vHash]) || voters.includes(vHash),
      likedIds: getLikedIdsForVisitor(vHash),
      userReactions: getUserReactionMap(vHash),
      userVotes: getUserPollVoteMap(vHash),
    });
  });

  function transformViteConfigForExport(raw: string): string {
    const assetPluginIdx = raw.indexOf("      {\n        name: 'copy-unbundled-src-assets'");
    const commentStartIdx = raw.indexOf('      // Copies src/assets');
    const resolveIdx = raw.indexOf('    resolve: {');
    const serverIdx = raw.indexOf('    server: {');
    if (commentStartIdx >= 0 && assetPluginIdx > commentStartIdx && resolveIdx > assetPluginIdx && serverIdx > resolveIdx) {
      return [
        raw.slice(0, commentStartIdx),
        '      // Copy src/assets into dist/ and bundle Cloudflare Pages _worker.js.\n',
        raw.slice(assetPluginIdx, resolveIdx),
        raw.slice(resolveIdx, serverIdx),
        '    server: {\n',
        '      port: 3000,\n',
        '    },\n',
        '  };\n',
        '});\n',
      ].join('');
    }
    return raw;
  }

  function transformServerForExport(raw: string): string {
    const startMarker = '  function transformViteConfigForExport(';
    const endMarker = '\n  // Download ready-to-deploy Cloudflare Pages Direct Upload ZIP';
    const startIdx = raw.indexOf(startMarker);
    const endIdx = raw.indexOf(endMarker);
    let cleaned = raw;
    if (startIdx >= 0 && endIdx > startIdx) {
      const simpleHelper = [
        '  async function buildCleanProjectZipBuffer(rootFolderName: string): Promise<Buffer> {\n',
        '    await probeAllAppUrls(db);\n',
        '    refreshMemoryCache(db);\n\n',
        '    const ignoreNames = new Set([\n',
        "      'node_modules',\n",
        "      'dist',\n",
        "      'dev-dist',\n",
        "      'build',\n",
        "      'data',\n",
        "      '.DS_Store',\n",
        "      'workspace',\n",
        "      'bun.lock',\n",
        '    ]);\n',
        '    const files = collectFilesRecursive(__dirname, __dirname, ignoreNames);\n',
        "    const prefix = rootFolderName ? `${rootFolderName.replace(/\\/+$/, '')}/` : '';\n",
        '    const entries = files.map((f) => ({\n',
        '      zipPath: `${prefix}${f.zipPath}`,\n',
        '      data: fs.readFileSync(f.fullPath),\n',
        '    }));\n',
        '    return buildZipBuffer(entries);\n',
        '  }\n',
      ].join('');
      cleaned = raw.slice(0, startIdx) + simpleHelper + raw.slice(endIdx);
    }
    return cleaned.replace(
      /hmr:\s*process\.env\.[A-Z_]+\s*===\s*'true'\s*\?\s*false\s*:\s*\{\s*server:\s*httpServer\s*\},/,
      'hmr: { server: httpServer },',
    );
  }

  async function buildCleanProjectZipBuffer(rootFolderName: string): Promise<Buffer> {
    await probeAllAppUrls(db);
    refreshMemoryCache(db);

    const ignoreNames = new Set([
      'node_modules',
      'dist',
      'dev-dist',
      'build',
      'data',
      '.DS_Store',
      'workspace',
      'metadata.json',
      'bun.lock',
      'DRAFT_firestore.rules',
      'security_spec.md',
      'firestore.rules.test.ts',
    ]);
    const ignoreRelPaths = new Set(['public/assets']);
    const files = collectFilesRecursive(__dirname, __dirname, ignoreNames, ignoreRelPaths);
    const prefix = rootFolderName ? `${rootFolderName.replace(/\/+$/, '')}/` : '';

    const entries: Array<{ zipPath: string; data: Buffer }> = files.map((f) => {
      if (f.zipPath === 'package.json') {
        const pkg = JSON.parse(fs.readFileSync(f.fullPath, 'utf8')) as {
          name?: string;
          version?: string;
          dependencies?: Record<string, string>;
          [key: string]: unknown;
        };
        pkg.name = 'gb-study-web';
        pkg.version = '1.0.0';
        if (pkg.dependencies) {
          for (const depName of Object.keys(pkg.dependencies)) {
            if (depName.startsWith('@google/')) {
              delete pkg.dependencies[depName];
            }
          }
        }
        return {
          zipPath: `${prefix}${f.zipPath}`,
          data: Buffer.from(`${JSON.stringify(pkg, null, 2)}\n`, 'utf8'),
        };
      }

      if (f.zipPath === '.env.example') {
        const cleanEnv = [
          'PORT=3000',
          'SESSION_SECRET=replace-with-a-random-32-char-secret',
          '',
          '# Optional Admin Panel credentials (if omitted, first visitor to /admin creates them)',
          'ADMIN_EMAIL=',
          'ADMIN_PASSWORD=',
          '',
        ].join('\n');
        return {
          zipPath: `${prefix}${f.zipPath}`,
          data: Buffer.from(cleanEnv, 'utf8'),
        };
      }

      if (f.zipPath === 'vite.config.ts') {
        const rawVite = fs.readFileSync(f.fullPath, 'utf8');
        return {
          zipPath: `${prefix}${f.zipPath}`,
          data: Buffer.from(transformViteConfigForExport(rawVite), 'utf8'),
        };
      }

      if (f.zipPath === 'server.ts') {
        const rawServer = fs.readFileSync(f.fullPath, 'utf8');
        return {
          zipPath: `${prefix}${f.zipPath}`,
          data: Buffer.from(transformServerForExport(rawServer), 'utf8'),
        };
      }

      return {
        zipPath: `${prefix}${f.zipPath}`,
        data: fs.readFileSync(f.fullPath),
      };
    });

    const hasReadme = entries.some((e) => e.zipPath === `${prefix}README.md`);
    if (!hasReadme) {
      const readme = [
        '# GB STUDY',
        '',
        'Full-stack React + Express + Cloudflare Pages study portal.',
        '',
        '## Local Development',
        '',
        '```bash',
        'npm install',
        'npm run dev',
        '```',
        '',
        'The app runs on `http://localhost:3000`.',
        '',
        '## Production Build',
        '',
        '```bash',
        'npm run build',
        'npm start',
        '```',
        '',
        '## Cloudflare Pages Deployment',
        '',
        '- Build command: `npm run build`',
        '- Output directory: `dist`',
        '- Optional KV binding for Admin persistence: `GB_STUDY_KV`',
        '',
      ].join('\n');
      entries.push({
        zipPath: `${prefix}README.md`,
        data: Buffer.from(readme, 'utf8'),
      });
    }

    return buildZipBuffer(entries);
  }

  // Download ready-to-deploy Cloudflare Pages Direct Upload ZIP
  app.get('/download/gb-study-cloudpages.zip', async (_req, res) => {
    try {
      await resolveServerCatalog(true).catch(() => undefined);
      await probeAllAppUrls(db);
      ensureBuiltDist();
      const files = collectFilesRecursive(
        DIST_DIR,
        DIST_DIR,
        new Set(['.DS_Store']),
        new Set(),
        true,
      );
      const entries = files.map((f) => ({
        zipPath: f.zipPath,
        data: fs.readFileSync(f.fullPath),
      }));
      const zipBuffer = buildZipBuffer(entries);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="gb-study-cloudpages.zip"');
      res.setHeader('Content-Length', String(zipBuffer.length));
      res.setHeader('Cache-Control', 'no-store');
      res.send(zipBuffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'ZIP create failed',
      });
    }
  });

  // Download clean full project source archive named "GB STUDY WEB.zip"
  app.get(
    ['/download/GB%20STUDY%20WEB.zip', '/download/GB STUDY WEB.zip', '/download/gb-study-web.zip'],
    async (_req, res) => {
    try {
      const zipBuffer = await buildCleanProjectZipBuffer('GB STUDY WEB');
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="GB STUDY WEB.zip"');
      res.setHeader('Content-Length', String(zipBuffer.length));
      res.setHeader('Cache-Control', 'no-store');
      res.send(zipBuffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'ZIP create failed',
      });
    }
  });

  // Download full-stack + Cloudflare Pages Functions project source ZIP
  app.get('/download/gb-study-source.zip', async (_req, res) => {
    try {
      const zipBuffer = await buildCleanProjectZipBuffer('');
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="gb-study-source.zip"');
      res.setHeader('Content-Length', String(zipBuffer.length));
      res.setHeader('Cache-Control', 'no-store');
      res.send(zipBuffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'ZIP create failed',
      });
    }
  });

  // Admin Auth
  app.get('/api/admin/auth/status', async (req, res) => {
    const envPassword = process.env.ADMIN_PASSWORD?.trim() || '';
    const admin = await getBearerAdmin(req);
    res.json({
      authenticated: Boolean(admin),
      email: admin?.email ?? null,
      needsSetup: !envPassword && !db.adminAuth,
    });
  });

  app.post('/api/admin/auth/setup', (req, res) => {
    const envPassword = process.env.ADMIN_PASSWORD?.trim() || '';
    if (envPassword || db.adminAuth) {
      res.status(409).json({ error: 'Admin account pehle se set hai. Sign in karein.' });
      return;
    }
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!email || !email.includes('@')) {
      res.status(400).json({ error: 'Valid email enter karein.' });
      return;
    }
    if (password.length < 6) {
      res.status(400).json({ error: 'Password kam se kam 6 characters ka hona chahiye.' });
      return;
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = hashPassword(password, salt);
    db.adminAuth = { email, salt, passwordHash };
    saveDatabase(db);
    const token = signSessionToken(email);
    res.json({ token, email });
  });

  app.post('/api/admin/auth/login', (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    const envPassword = process.env.ADMIN_PASSWORD?.trim() || '';
    const envEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase() || '';

    if (envPassword) {
      const emailOk = !envEmail || timingSafeCompare(email, envEmail);
      const passOk = timingSafeCompare(password, envPassword);
      if (!emailOk || !passOk) {
        res.status(401).json({ error: 'Email ya password sahi nahi hai. Dobara try karein.' });
        return;
      }
      const token = signSessionToken(email || envEmail || 'admin@gbstudy.local');
      res.json({ token, email: email || envEmail });
      return;
    }

    if (!db.adminAuth) {
      res.status(400).json({ error: 'Pehle admin account setup karein.' });
      return;
    }

    const emailMatch = timingSafeCompare(email, db.adminAuth.email);
    const candidateHash = hashPassword(password, db.adminAuth.salt);
    const passMatch = timingSafeCompare(candidateHash, db.adminAuth.passwordHash);
    if (!emailMatch || !passMatch) {
      res.status(401).json({ error: 'Email ya password sahi nahi hai. Dobara try karein.' });
      return;
    }

    const token = signSessionToken(db.adminAuth.email);
    res.json({ token, email: db.adminAuth.email });
  });

  // Protected Admin Workspace
  app.get('/api/admin/workspace', requireAdmin, async (_req, res) => {
    const sortedApps = [...db.apps].sort((a, b) => a.sort_order - b.sort_order);
    const sortedStreamApps = [...(db.streamApps ?? [])].sort((a, b) => a.sort_order - b.sort_order);
    const sortedSlides = [...db.sliderPhotos].sort((a, b) => a.sort_order - b.sort_order);
    const telegramStats = await resolveTelegramStats(db);
    res.json({
      apps: sortedApps,
      streamApps: sortedStreamApps,
      linkCounters: db.linkCounters,
      headerTitle: db.siteBranding.header_title,
      socialLinks: db.socialLinks,
      telegramSubscribers: db.telegramSubscribers ?? '',
      telegramStats,
      sliderPhotos: sortedSlides,
      messages: [],
      stats: getSiteStats(),
    });
  });

  app.post('/api/admin/apps', requireAdmin, (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const appUrl = sanitizeHttpUrl(req.body?.app_url);
    if (!name) {
      res.status(400).json({ error: 'App name required hai.' });
      return;
    }
    const maxSort = db.apps.reduce((m, a) => Math.max(m, a.sort_order), -1);
    const requestedId = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    const validRequestedId = /^[a-zA-Z0-9_-]{1,128}$/.test(requestedId) ? requestedId : '';
    const id = validRequestedId && !db.apps.some((a) => a.id === validRequestedId)
      ? validRequestedId
      : crypto.randomUUID();
    const newApp: AppItem = {
      id,
      name,
      label: typeof req.body?.label === 'string' ? req.body.label.trim() : '',
      description: typeof req.body?.description === 'string' ? req.body.description.trim() : '',
      logo_url: sanitizeImageSource(req.body?.logo_url) ?? null,
      app_url: appUrl,
      app_url_2: sanitizeHttpUrl(req.body?.app_url_2),
      app_url_3: sanitizeHttpUrl(req.body?.app_url_3),
      app_url_4: sanitizeHttpUrl(req.body?.app_url_4),
      tone: 'app-card-amber',
      ring_color: sanitizeCoverColor(req.body?.ring_color),
      open_in_new_tab: Boolean(req.body?.open_in_new_tab),
      sort_order: typeof req.body?.sort_order === 'number' ? req.body.sort_order : maxSort + 1,
      vip_text: 'VIP',
      open_text: 'OPEN THIS APP',
      is_active: req.body?.is_active === undefined ? true : Boolean(req.body?.is_active),
      created_at:
        typeof req.body?.created_at === 'string' && req.body.created_at
          ? req.body.created_at
          : new Date().toISOString(),
    };
    db.apps.push(newApp);
    db.linkCounters[id] = [0, 0, 0, 0];
    db.lastAdminMutationAt = Date.now();
    syncServerCatalogFromState(db);
    saveDatabase(db);
    res.json({ app: newApp });
  });

  app.put('/api/admin/apps/:id', requireAdmin, (req, res) => {
    const id = req.params.id;
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
      res.status(400).json({ error: 'Invalid platform ID.' });
      return;
    }
    const idx = db.apps.findIndex((a) => a.id === id);
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const appUrl = sanitizeHttpUrl(req.body?.app_url);
    if (!name) {
      res.status(400).json({ error: 'App name required hai.' });
      return;
    }
    if (idx < 0) {
      const maxSort = db.apps.reduce((m, a) => Math.max(m, a.sort_order), -1);
      const upserted: AppItem = {
        id,
        name,
        label: typeof req.body?.label === 'string' ? req.body.label.trim() : '',
        description: typeof req.body?.description === 'string' ? req.body.description.trim() : '',
        logo_url: req.body?.logo_url === null ? null : sanitizeImageSource(req.body?.logo_url) ?? null,
        app_url: appUrl,
        app_url_2: sanitizeHttpUrl(req.body?.app_url_2),
        app_url_3: sanitizeHttpUrl(req.body?.app_url_3),
        app_url_4: sanitizeHttpUrl(req.body?.app_url_4),
        tone: typeof req.body?.tone === 'string' && req.body.tone ? req.body.tone : 'app-card-amber',
        ring_color: sanitizeCoverColor(req.body?.ring_color),
        open_in_new_tab: Boolean(req.body?.open_in_new_tab),
        sort_order: typeof req.body?.sort_order === 'number' ? req.body.sort_order : maxSort + 1,
        vip_text: typeof req.body?.vip_text === 'string' && req.body.vip_text ? req.body.vip_text : 'VIP',
        open_text: typeof req.body?.open_text === 'string' && req.body.open_text ? req.body.open_text : 'OPEN THIS APP',
        is_active: req.body?.is_active === undefined ? true : Boolean(req.body?.is_active),
        created_at:
          typeof req.body?.created_at === 'string' && req.body.created_at
            ? req.body.created_at
            : new Date().toISOString(),
      };
      db.apps.push(upserted);
      if (!db.linkCounters[id]) db.linkCounters[id] = [0, 0, 0, 0];
      db.lastAdminMutationAt = Date.now();
      syncServerCatalogFromState(db);
      saveDatabase(db);
      res.json({ app: upserted });
      return;
    }
    const current = db.apps[idx];
    const updated: AppItem = {
      ...current,
      name,
      logo_url:
        req.body?.logo_url === null
          ? null
          : sanitizeImageSource(req.body?.logo_url) ?? current.logo_url,
      app_url: appUrl,
      app_url_2: sanitizeHttpUrl(req.body?.app_url_2),
      app_url_3: sanitizeHttpUrl(req.body?.app_url_3),
      app_url_4: sanitizeHttpUrl(req.body?.app_url_4),
      ring_color:
        req.body?.ring_color !== undefined
          ? sanitizeCoverColor(req.body.ring_color)
          : current.ring_color ?? null,
      open_in_new_tab:
        req.body?.open_in_new_tab !== undefined
          ? Boolean(req.body.open_in_new_tab)
          : Boolean(current.open_in_new_tab),
      sort_order:
        typeof req.body?.sort_order === 'number' ? req.body.sort_order : current.sort_order,
      is_active:
        req.body?.is_active !== undefined ? Boolean(req.body.is_active) : current.is_active,
    };
    db.apps[idx] = updated;
    db.lastAdminMutationAt = Date.now();
    syncServerCatalogFromState(db);
    saveDatabase(db);
    res.json({ app: updated });
  });

  app.delete('/api/admin/apps/:id', requireAdmin, (_req, res) => {
    res.status(403).json({
      error: 'Platforms permanent hain — delete nahi kiye ja sakte. Edit ya OFF kar sakte hain.',
    });
  });

  app.post('/api/admin/stream-apps', requireAdmin, (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name) {
      res.status(400).json({ error: 'OTT platform name required hai.' });
      return;
    }
    const list = Array.isArray(db.streamApps) ? db.streamApps : [];
    const maxSort = list.reduce((m, s) => Math.max(m, s.sort_order), -1);
    const id =
      typeof req.body?.id === 'string' && req.body.id.trim()
        ? req.body.id.trim()
        : crypto.randomUUID();
    const created: StreamPlatformItem = {
      id,
      name: name.slice(0, 120),
      category:
        (typeof req.body?.category === 'string' && req.body.category.trim().toUpperCase()) ||
        'STREAMING',
      description:
        typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 300) : '',
      icon_url: sanitizeImageSource(req.body?.icon_url) ?? null,
      platform_url: sanitizeHttpUrl(req.body?.platform_url),
      sort_order: typeof req.body?.sort_order === 'number' ? req.body.sort_order : maxSort + 1,
      is_active: req.body?.is_active === undefined ? true : Boolean(req.body?.is_active),
      created_at:
        typeof req.body?.created_at === 'string' && req.body.created_at
          ? req.body.created_at
          : new Date().toISOString(),
    };
    db.streamApps = [...list.filter((s) => s.id !== id), created];
    db.lastAdminMutationAt = Date.now();
    syncServerCatalogFromState(db);
    saveDatabase(db);
    res.json({ streamApp: created });
  });

  app.put('/api/admin/stream-apps/:id', requireAdmin, (req, res) => {
    const id = req.params.id;
    const list = Array.isArray(db.streamApps) ? db.streamApps : [];
    const idx = list.findIndex((s) => s.id === id);
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name) {
      res.status(400).json({ error: 'OTT platform name required hai.' });
      return;
    }
    const cur = idx >= 0 ? list[idx] : null;
    const updated: StreamPlatformItem = {
      id,
      name: name.slice(0, 120),
      category:
        (typeof req.body?.category === 'string' && req.body.category.trim().toUpperCase()) ||
        cur?.category ||
        'STREAMING',
      description:
        typeof req.body?.description === 'string'
          ? req.body.description.trim().slice(0, 300)
          : cur?.description ?? '',
      icon_url:
        req.body?.icon_url === null
          ? null
          : sanitizeImageSource(req.body?.icon_url) ?? cur?.icon_url ?? null,
      platform_url:
        req.body?.platform_url === null
          ? null
          : sanitizeHttpUrl(req.body?.platform_url),
      sort_order:
        typeof req.body?.sort_order === 'number'
          ? req.body.sort_order
          : cur?.sort_order ?? list.length,
      is_active: req.body?.is_active !== undefined ? Boolean(req.body.is_active) : cur?.is_active ?? true,
      created_at: cur?.created_at ?? new Date().toISOString(),
    };
    if (idx >= 0) {
      list[idx] = updated;
    } else {
      list.push(updated);
    }
    db.streamApps = list;
    db.lastAdminMutationAt = Date.now();
    syncServerCatalogFromState(db);
    saveDatabase(db);
    res.json({ streamApp: updated });
  });

  app.delete('/api/admin/stream-apps/:id', requireAdmin, (req, res) => {
    db.streamApps = (db.streamApps ?? []).filter((s) => s.id !== req.params.id);
    db.lastAdminMutationAt = Date.now();
    syncServerCatalogFromState(db);
    saveDatabase(db);
    res.json({ ok: true });
  });

  app.put('/api/admin/branding', requireAdmin, (req, res) => {
    const headerTitle =
      typeof req.body?.header_title === 'string' && req.body.header_title.trim()
        ? req.body.header_title.trim().slice(0, 64)
        : '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘';
    db.siteBranding = {
      header_title: headerTitle,
      updated_at: new Date().toISOString(),
    };
    db.lastAdminMutationAt = Date.now();
    syncServerCatalogFromState(db);
    saveDatabase(db);
    res.json({ header_title: headerTitle });
  });

  app.put('/api/admin/social-links', requireAdmin, async (req, res) => {
    const incoming = req.body?.links as Record<string, unknown> | undefined;
    if (!incoming || typeof incoming !== 'object') {
      res.status(400).json({ error: 'Invalid social links payload.' });
      return;
    }
    for (const key of ['telegram', 'youtube', 'whatsapp', 'instagram', 'apk'] as const) {
      const val = incoming[key];
      if (typeof val === 'string') {
        const trimmed = val.trim();
        db.socialLinks[key] = trimmed ? sanitizeHttpUrl(trimmed) ?? '' : '';
      }
    }
    if (typeof req.body?.telegramSubscribers === 'string') {
      db.telegramSubscribers = req.body.telegramSubscribers.trim().slice(0, 32);
    }
    telegramStatsCache = null;
    const telegramStats = await resolveTelegramStats(db, true);
    db.lastAdminMutationAt = Date.now();
    syncServerCatalogFromState(db);
    saveDatabase(db);
    res.json({
      socialLinks: db.socialLinks,
      telegramSubscribers: db.telegramSubscribers ?? '',
      telegramStats,
    });
  });

  app.post('/api/admin/slider', requireAdmin, (req, res) => {
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const maxSort = db.sliderPhotos.reduce((m, s) => Math.max(m, s.sort_order), 0);
    const added: SliderPhoto[] = [];
    items.forEach((item: { id?: unknown; sort_order?: unknown; image_data?: unknown }, idx: number) => {
      const safeImg = sanitizeImageSource(item?.image_data);
      if (safeImg) {
        const reqId = typeof item?.id === 'string' ? item.id.trim() : '';
        const slideId =
          /^[a-zA-Z0-9_-]{1,128}$/.test(reqId) && !db.sliderPhotos.some((s) => s.id === reqId)
            ? reqId
            : crypto.randomUUID();
        const slide: SliderPhoto = {
          id: slideId,
          image_data: safeImg,
          sort_order: typeof item?.sort_order === 'number' ? item.sort_order : maxSort + idx + 1,
          created_at: new Date().toISOString(),
        };
        db.sliderPhotos.push(slide);
        added.push(slide);
      }
    });
    if (!added.length) {
      res.status(400).json({ error: 'Valid image file upload karein.' });
      return;
    }
    db.lastAdminMutationAt = Date.now();
    syncServerCatalogFromState(db);
    saveDatabase(db);
    res.json({ sliderPhotos: [...db.sliderPhotos].sort((a, b) => a.sort_order - b.sort_order) });
  });

  app.put('/api/admin/slider/:id', requireAdmin, (req, res) => {
    const safeImg = sanitizeImageSource(req.body?.image_data);
    if (!safeImg) {
      res.status(400).json({ error: 'Valid image file upload karein.' });
      return;
    }
    const idx = db.sliderPhotos.findIndex((s) => s.id === req.params.id);
    if (idx < 0) {
      const slide: SliderPhoto = {
        id: req.params.id,
        image_data: safeImg,
        sort_order: db.sliderPhotos.length + 1,
        created_at: new Date().toISOString(),
      };
      db.sliderPhotos.push(slide);
    } else {
      db.sliderPhotos[idx] = { ...db.sliderPhotos[idx], image_data: safeImg };
    }
    db.lastAdminMutationAt = Date.now();
    syncServerCatalogFromState(db);
    saveDatabase(db);
    res.json({ sliderPhotos: [...db.sliderPhotos].sort((a, b) => a.sort_order - b.sort_order) });
  });

  app.post('/api/admin/slider/reorder', requireAdmin, (req, res) => {
    const id = typeof req.body?.id === 'string' ? req.body.id : '';
    const direction = req.body?.direction === -1 ? -1 : 1;
    const sorted = [...db.sliderPhotos].sort((a, b) => a.sort_order - b.sort_order);
    const index = sorted.findIndex((s) => s.id === id);
    const targetIndex = index + direction;
    if (index < 0 || targetIndex < 0 || targetIndex >= sorted.length) {
      res.json({ sliderPhotos: sorted });
      return;
    }
    const [moved] = sorted.splice(index, 1);
    sorted.splice(targetIndex, 0, moved);
    sorted.forEach((s, i) => {
      s.sort_order = i + 1;
    });
    db.sliderPhotos = sorted;
    db.lastAdminMutationAt = Date.now();
    syncServerCatalogFromState(db);
    saveDatabase(db);
    res.json({ sliderPhotos: sorted });
  });

  app.delete('/api/admin/slider/:id', requireAdmin, (req, res) => {
    db.sliderPhotos = db.sliderPhotos.filter((s) => s.id !== req.params.id);
    db.lastAdminMutationAt = Date.now();
    syncServerCatalogFromState(db);
    saveDatabase(db);
    res.json({ sliderPhotos: [...db.sliderPhotos].sort((a, b) => a.sort_order - b.sort_order) });
  });

  app.post('/api/admin/messages', requireAdmin, (req, res) => {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 120) : '';
    const body = typeof req.body?.body === 'string' ? req.body.body.trim().slice(0, 2500) : '';
    const imageData = sanitizeImageSource(req.body?.image_data) ?? null;
    const pollQuestionRaw =
      typeof req.body?.poll_question === 'string'
        ? req.body.poll_question.trim().slice(0, 300)
        : '';
    const pollOptionsRaw = normalizeServerPollOptions(req.body?.poll_options);
    const pollQuestion = pollQuestionRaw && pollOptionsRaw.length >= 2 ? pollQuestionRaw : null;
    const pollOptions = pollQuestion ? pollOptionsRaw : [];

    if (!body && !imageData && !pollQuestion) {
      res.status(400).json({
        error: 'Message, photo, ya poll me se kam se kam ek cheez add karein.',
      });
      return;
    }
    const now = new Date().toISOString();
    const id =
      typeof req.body?.id === 'string' && req.body.id.trim()
        ? req.body.id.trim()
        : crypto.randomUUID();
    const msg: AdminMessage = {
      id,
      title: title || 'GB STUDY Notice',
      body,
      image_data: imageData,
      poll_question: pollQuestion,
      poll_options: pollOptions,
      poll: buildServerMessagePoll(pollQuestion, pollOptions),
      likes: 0,
      reactions: {},
      created_at: now,
      updated_at: now,
    };
    db.messageReactions[id] = {};
    db.messageReactionBaseCounts[id] = {};
    db.messageLikes[id] = [];
    db.messageLikeBaseCounts[id] = 0;
    db.messagePollVotes[id] = {};
    db.messagePollBaseCounts[id] = {};
    db.messages = ensurePermanentMessages([
      msg,
      ...db.messages.filter((m) => m.id !== id),
    ]);
    saveDatabase(db, true);
    refreshCachedCatalogMessagesBuffer();
    res.json({
      messages: sortMessagesNewest(db.messages).map((m) => overlayMessageEngagement(m, db)),
    });
  });

  app.put('/api/admin/messages/:id', requireAdmin, (req, res) => {
    const idx = db.messages.findIndex((m) => m.id === req.params.id);
    if (idx < 0) {
      res.status(404).json({ error: 'Message nahi mila.' });
      return;
    }
    if (req.params.id === PERMANENT_MESSAGE_ID || db.messages[idx].is_permanent) {
      res.status(403).json({
        error: 'Ye message permanent hai — ise edit ya delete nahi kiya ja sakta.',
      });
      return;
    }
    const cur = db.messages[idx];
    const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 120) : '';
    const body = typeof req.body?.body === 'string' ? req.body.body.trim().slice(0, 2500) : '';
    const imageData =
      req.body?.image_data === null
        ? null
        : req.body?.image_data !== undefined
          ? sanitizeImageSource(req.body.image_data) ?? null
          : cur.image_data ?? null;
    const pollQuestionRaw =
      req.body?.poll_question === null
        ? ''
        : typeof req.body?.poll_question === 'string'
          ? req.body.poll_question.trim().slice(0, 300)
          : cur.poll_question ?? '';
    const pollOptionsRaw =
      req.body?.poll_options !== undefined
        ? normalizeServerPollOptions(req.body.poll_options)
        : cur.poll_options ?? [];
    const pollQuestion = pollQuestionRaw && pollOptionsRaw.length >= 2 ? pollQuestionRaw : null;
    const pollOptions = pollQuestion ? pollOptionsRaw : [];

    if (!body && !imageData && !pollQuestion) {
      res.status(400).json({
        error: 'Message, photo, ya poll me se kam se kam ek cheez zaroori hai.',
      });
      return;
    }
    if (!pollQuestion) {
      db.messagePollVotes[cur.id] = {};
      db.messagePollBaseCounts[cur.id] = {};
    }
    db.messages[idx] = overlayMessageEngagement(
      {
        ...cur,
        title: title || 'GB STUDY Notice',
        body,
        image_data: imageData,
        poll_question: pollQuestion,
        poll_options: pollOptions,
        poll: buildServerMessagePoll(pollQuestion, pollOptions, cur.poll),
        updated_at: new Date().toISOString(),
      },
      db,
    );
    saveDatabase(db, true);
    refreshCachedCatalogMessagesBuffer();
    res.json({
      messages: sortMessagesNewest(db.messages).map((m) => overlayMessageEngagement(m, db)),
    });
  });

  app.delete('/api/admin/messages/:id', requireAdmin, (req, res) => {
    const existing = db.messages.find((m) => m.id === req.params.id);
    if (req.params.id === PERMANENT_MESSAGE_ID || existing?.is_permanent) {
      res.status(403).json({
        error: 'Ye message permanent hai — ise kabhi delete nahi kiya ja sakta.',
      });
      return;
    }
    db.messages = ensurePermanentMessages(db.messages.filter((m) => m.id !== req.params.id));
    saveDatabase(db, true);
    res.json({ messages: sortMessagesNewest(db.messages) });
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  const httpServer = http.createServer(app);

  // Vite or Static Dist
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(DIST_DIR));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(DIST_DIR, 'index.html'));
    });
  }

  void probeAllAppUrls(db);
  void resolveTelegramStats(db, true);

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`GB STUDY server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
