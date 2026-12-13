import { MESSAGE_REACTION_KEYS, type MessageReactionKey } from './types';

const memoryFallback = new Map<string, string>();

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    const ls = window.localStorage;
    if (!ls) return null;
    const probe = '__gb_probe__';
    ls.setItem(probe, '1');
    ls.removeItem(probe);
    return ls;
  } catch {
    return null;
  }
}

function getCookieFallback(name: string): string | null {
  try {
    if (typeof document === 'undefined') return null;
    const prefix = `gb_${encodeURIComponent(name)}=`;
    for (const part of document.cookie.split('; ')) {
      if (part.startsWith(prefix)) {
        return decodeURIComponent(part.slice(prefix.length));
      }
    }
  } catch {
    return null;
  }
  return null;
}

function setCookieFallback(name: string, value: string | null): void {
  try {
    if (typeof document === 'undefined') return;
    const key = `gb_${encodeURIComponent(name)}`;
    document.cookie =
      value === null
        ? `${key}=; path=/; max-age=0; SameSite=Lax`
        : `${key}=${encodeURIComponent(value)}; path=/; max-age=31536000; SameSite=Lax`;
  } catch {
    // ignore cookie errors in restricted contexts
  }
}

export const safeStorage = {
  getItem(key: string): string | null {
    const ls = getSafeLocalStorage();
    if (ls) {
      try {
        return ls.getItem(key);
      } catch {
        // fallback below
      }
    }
    return memoryFallback.get(key) ?? getCookieFallback(key);
  },
  setItem(key: string, value: string): void {
    const ls = getSafeLocalStorage();
    if (ls) {
      try {
        ls.setItem(key, value);
        return;
      } catch {
        // fallback below
      }
    }
    memoryFallback.set(key, value);
    setCookieFallback(key, value);
  },
  removeItem(key: string): void {
    const ls = getSafeLocalStorage();
    if (ls) {
      try {
        ls.removeItem(key);
        return;
      } catch {
        // fallback below
      }
    }
    memoryFallback.delete(key);
    setCookieFallback(key, null);
  },
};

export const LINK_SLOT_PREFIX = 'gbstudy-link-slot-';

export function normalizeExternalUrl(raw?: string | null): string | null {
  if (!raw || !raw.trim()) return null;
  const trimmed = raw.trim();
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

const VISITOR_ID_KEY = 'gb_study_visitor_id_v1';
const LIKED_MSGS_KEY = 'gb_study_liked_msgs_v1';
const MSG_REACTIONS_KEY = 'gb_study_msg_reactions_v1';
const MSG_POLL_VOTES_KEY = 'gb_study_msg_poll_votes_v1';
const LAST_SEEN_MSG_KEY = 'gb_study_last_seen_msg_v1';
const MSG_REACTION_RECEIPTS_KEY = 'gb_study_msg_reaction_receipts_v1';
const MSG_VOTE_RECEIPTS_KEY = 'gb_study_msg_vote_receipts_v1';

export function getOrCreateVisitorId(): string {
  const existing = safeStorage.getItem(VISITOR_ID_KEY);
  if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) {
    return existing;
  }
  let generated = '';
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      generated = crypto.randomUUID();
    }
  } catch {
    // fallback below
  }
  if (!generated) {
    generated = `v_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  }
  safeStorage.setItem(VISITOR_ID_KEY, generated);
  return generated;
}

export function getLikedMessageIds(): string[] {
  try {
    const raw = safeStorage.getItem(LIKED_MSGS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function setLikedMessageIds(ids: string[]): void {
  try {
    safeStorage.setItem(LIKED_MSGS_KEY, JSON.stringify(ids.slice(-200)));
  } catch {
    // ignore storage limits
  }
}

export function getMessageReactionsMap(): Record<string, MessageReactionKey> {
  try {
    const raw = safeStorage.getItem(MSG_REACTIONS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const result: Record<string, MessageReactionKey> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && (MESSAGE_REACTION_KEYS as string[]).includes(v)) {
        result[k] = v as MessageReactionKey;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function setMessageReactionsMap(map: Record<string, MessageReactionKey>): void {
  try {
    const entries = Object.entries(map).slice(-200);
    safeStorage.setItem(MSG_REACTIONS_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // ignore storage limits
  }
}

export function getMessagePollVotesMap(): Record<string, string> {
  try {
    const raw = safeStorage.getItem(MSG_POLL_VOTES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const result: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v.trim()) {
        result[k] = v;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function setMessagePollVotesMap(map: Record<string, string>): void {
  try {
    const entries = Object.entries(map).slice(-200);
    safeStorage.setItem(MSG_POLL_VOTES_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // ignore storage limits
  }
}

export function getMessageReactionReceiptsMap(): Record<string, string> {
  try {
    const raw = safeStorage.getItem(MSG_REACTION_RECEIPTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function setMessageReactionReceiptsMap(map: Record<string, string>): void {
  try {
    const entries = Object.entries(map).slice(-200);
    safeStorage.setItem(MSG_REACTION_RECEIPTS_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // ignore storage limits
  }
}

export function getMessageVoteReceiptsMap(): Record<string, string> {
  try {
    const raw = safeStorage.getItem(MSG_VOTE_RECEIPTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function setMessageVoteReceiptsMap(map: Record<string, string>): void {
  try {
    const entries = Object.entries(map).slice(-200);
    safeStorage.setItem(MSG_VOTE_RECEIPTS_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // ignore storage limits
  }
}

export function getLastSeenMessageId(): string | null {
  return safeStorage.getItem(LAST_SEEN_MSG_KEY);
}

export function setLastSeenMessageId(id: string): void {
  safeStorage.setItem(LAST_SEEN_MSG_KEY, id);
}

export type SocialGateStepKey = 'telegram' | 'whatsapp' | 'youtube';

const SOCIAL_GATE_STEPS_KEY = 'gb_study_social_gate_steps_v2';
const SOCIAL_GATE_PENDING_KEY = 'gb_study_social_gate_pending_v2';
const SOCIAL_GATE_UNLOCKED_KEY = 'gb_study_social_gate_unlocked_v2';

export function getSocialGateCompletedSteps(): SocialGateStepKey[] {
  try {
    const raw = safeStorage.getItem(SOCIAL_GATE_STEPS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is SocialGateStepKey =>
        x === 'telegram' || x === 'whatsapp' || x === 'youtube',
    );
  } catch {
    return [];
  }
}

export function saveSocialGateCompletedSteps(steps: SocialGateStepKey[]): void {
  try {
    const unique = Array.from(new Set(steps));
    safeStorage.setItem(SOCIAL_GATE_STEPS_KEY, JSON.stringify(unique));
  } catch {
    // ignore storage limits
  }
}

export function getSocialGatePending(): { key: SocialGateStepKey; startedAt: number } | null {
  try {
    const raw = safeStorage.getItem(SOCIAL_GATE_PENDING_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { key?: unknown; startedAt?: unknown };
    if (
      (parsed.key === 'telegram' || parsed.key === 'whatsapp' || parsed.key === 'youtube') &&
      typeof parsed.startedAt === 'number'
    ) {
      return { key: parsed.key, startedAt: parsed.startedAt };
    }
    return null;
  } catch {
    return null;
  }
}

export function setSocialGatePending(
  pending: { key: SocialGateStepKey; startedAt: number } | null,
): void {
  if (!pending) {
    safeStorage.removeItem(SOCIAL_GATE_PENDING_KEY);
    return;
  }
  try {
    safeStorage.setItem(SOCIAL_GATE_PENDING_KEY, JSON.stringify(pending));
  } catch {
    // ignore storage limits
  }
}

export function isSocialGateUnlocked(): boolean {
  if (safeStorage.getItem(SOCIAL_GATE_UNLOCKED_KEY) !== '1') return false;
  const steps = getSocialGateCompletedSteps();
  return steps.includes('telegram') && steps.includes('youtube');
}

export function setSocialGateUnlocked(unlocked: boolean): void {
  if (unlocked) {
    const steps = getSocialGateCompletedSteps();
    if (!steps.includes('telegram') || !steps.includes('youtube')) {
      return;
    }
    safeStorage.setItem(SOCIAL_GATE_UNLOCKED_KEY, '1');
  } else {
    safeStorage.removeItem(SOCIAL_GATE_UNLOCKED_KEY);
  }
}
