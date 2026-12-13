import type { TelegramStats } from './types';

const RESERVED_TG_SEGMENTS = new Set([
  's',
  'joinchat',
  'addstickers',
  'addemoji',
  'proxy',
  'socks',
  'iv',
  'share',
  'c',
  'bg',
  'login',
  'contact',
]);

export function extractTelegramUsername(telegramUrl: string | null | undefined): string | null {
  if (!telegramUrl || typeof telegramUrl !== 'string') return null;
  const trimmed = telegramUrl.trim();
  if (!trimmed) return null;
  try {
    const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const u = new URL(candidate);
    const host = u.hostname.toLowerCase();
    if (host !== 't.me' && host !== 'www.t.me' && host !== 'telegram.me' && host !== 'telegram.dog') {
      return null;
    }
    const segments = u.pathname.split('/').filter(Boolean);
    if (!segments.length) return null;
    const first = segments[0] === 's' && segments[1] ? segments[1] : segments[0];
    if (!first || first.startsWith('+') || RESERVED_TG_SEGMENTS.has(first.toLowerCase())) {
      return null;
    }
    return /^[a-zA-Z0-9_]{3,64}$/.test(first) ? first : null;
  } catch {
    return null;
  }
}

export function formatSubscriberDisplay(raw: string): { count: number | null; formatted: string | null } {
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (!cleaned) return { count: null, formatted: null };

  // Match compact numbers like "14.2K" or "9.01M"
  const compactMatch = cleaned.match(/^(\d+(?:\.\d+)?)\s*([kmb])\+?$/i);
  if (compactMatch) {
    const num = Number(compactMatch[1]);
    const suffix = compactMatch[2].toUpperCase();
    const mult = suffix === 'M' ? 1_000_000 : suffix === 'B' ? 1_000_000_000 : 1_000;
    const approx = Math.round(num * mult);
    return { count: approx, formatted: `${compactMatch[1]}${suffix}` };
  }

  // Match full integers like "12 345" or "12,345+"
  const digitsOnly = cleaned.replace(/[,\s+]/g, '');
  if (/^\d+$/.test(digitsOnly)) {
    const num = Number(digitsOnly);
    if (Number.isFinite(num) && num >= 0) {
      const plusSuffix = cleaned.endsWith('+') ? '+' : '';
      return { count: num, formatted: `${num.toLocaleString('en-US')}${plusSuffix}` };
    }
  }

  return { count: null, formatted: cleaned.slice(0, 24) };
}

export function parseTelegramSubscribersHtml(html: string): { count: number; formatted: string } | null {
  // 1. Check <div class="tgme_page_extra">12 345 subscribers</div>
  const extraMatch = html.match(/<div\s+class=["']tgme_page_extra["'][^>]*>([\s\S]*?)<\/div>/i);
  if (extraMatch?.[1]) {
    const text = extraMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const subMatch = text.match(/([\d\s.,]+[kmb]?)\s*(?:subscribers?|members?)/i);
    if (subMatch?.[1]) {
      const parsed = formatSubscriberDisplay(subMatch[1]);
      if (parsed.count !== null && parsed.count > 0 && parsed.formatted) {
        return { count: parsed.count, formatted: parsed.formatted };
      }
    }
  }

  // 2. Check <div class="tgme_channel_info_counter"><span class="counter_value">...</span><span class="counter_type">subscribers</span></div>
  const counterBlocks = html.matchAll(
    /<div\s+class=["']tgme_channel_info_counter["'][^>]*>([\s\S]*?)<\/div>/gi,
  );
  for (const block of counterBlocks) {
    const plain = block[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const subMatch = plain.match(/([\d\s.,]+[kmb]?)\s*(?:subscribers?|members?)/i);
    if (subMatch?.[1]) {
      const parsed = formatSubscriberDisplay(subMatch[1]);
      if (parsed.count !== null && parsed.count > 0 && parsed.formatted) {
        return { count: parsed.count, formatted: parsed.formatted };
      }
    }
  }

  return null;
}

export function buildManualTelegramStats(
  telegramUrl: string | null | undefined,
  manualValue: string | null | undefined,
): TelegramStats {
  const username = extractTelegramUsername(telegramUrl);
  if (manualValue && manualValue.trim()) {
    const parsed = formatSubscriberDisplay(manualValue);
    if (parsed.formatted) {
      return {
        subscribers: parsed.count,
        formatted: parsed.formatted,
        isLive: false,
        username,
      };
    }
  }
  return {
    subscribers: null,
    formatted: null,
    isLive: false,
    username,
  };
}
