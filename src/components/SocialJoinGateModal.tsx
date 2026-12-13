import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertCircle,
  ArrowRight,
  Bot,
  CheckCircle2,
  ExternalLink,
  LoaderCircle,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import {
  getOrCreateVisitorId,
  getSocialGateCompletedSteps,
  getSocialGatePending,
  isSocialGateUnlocked,
  normalizeExternalUrl,
  saveSocialGateCompletedSteps,
  setSocialGatePending,
  setSocialGateUnlocked,
  type SocialGateStepKey,
} from '../lib/storage';
import type { SocialLinksMap } from '../lib/types';
import { GB_EMBLEM_URL } from './BrandLogo';
import { useSecretAdminTrigger } from './SecretAdminBrand';
import { TelegramIcon, YouTubeIcon } from './SocialIcons';

type RequiredChannelKey = 'telegram' | 'youtube';
type StepStatus = 'idle' | 'opened' | 'checking' | 'failed' | 'verified';

const REQUIRED_JOIN_WAIT_MS = 4000;

interface OpenedActionState {
  key: RequiredChannelKey;
  startedAt: number;
}

interface BotVerifyConfig {
  telegramBotVerification: boolean;
  botUsername: string | null;
}

export function SocialJoinGateModal({
  socialLinks,
  ready = true,
}: {
  socialLinks: SocialLinksMap;
  ready?: boolean;
}) {
  const { triggerTap } = useSecretAdminTrigger();
  const [unlocked, setUnlocked] = useState<boolean>(() => isSocialGateUnlocked());
  const [completedSteps, setCompletedSteps] = useState<SocialGateStepKey[]>(() => {
    const initial = getSocialGateCompletedSteps();
    const savedPending = getSocialGatePending();
    if (
      savedPending &&
      (savedPending.key === 'telegram' || savedPending.key === 'youtube') &&
      Date.now() - savedPending.startedAt >= REQUIRED_JOIN_WAIT_MS &&
      !initial.includes(savedPending.key)
    ) {
      const upgraded: SocialGateStepKey[] = [...initial, savedPending.key];
      saveSocialGateCompletedSteps(upgraded);
      setSocialGatePending(null);
      return upgraded;
    }
    return initial;
  });
  const [openedAction, setOpenedAction] = useState<OpenedActionState | null>(() => {
    const saved = getSocialGatePending();
    if (
      saved &&
      (saved.key === 'telegram' || saved.key === 'youtube') &&
      Date.now() - saved.startedAt < REQUIRED_JOIN_WAIT_MS
    ) {
      return { key: saved.key, startedAt: saved.startedAt };
    }
    return null;
  });
  const [checkingKey, setCheckingKey] = useState<RequiredChannelKey | null>(null);
  const [failedMap, setFailedMap] = useState<Partial<Record<RequiredChannelKey, string>>>({});
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [gateHint, setGateHint] = useState<string>('');
  const [botConfig, setBotConfig] = useState<BotVerifyConfig>({
    telegramBotVerification: false,
    botUsername: null,
  });
  const [visitorCode] = useState<string>(() =>
    getOrCreateVisitorId().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'gbstudent',
  );

  const openedActionRef = useRef<OpenedActionState | null>(openedAction);
  const checkingTimerRef = useRef<number | null>(null);

  openedActionRef.current = openedAction;

  const telegramUrl =
    normalizeExternalUrl(socialLinks.telegram) || 'https://t.me/GBFreestudy';
  const youtubeUrl =
    normalizeExternalUrl(socialLinks.youtube) ||
    'https://youtube.com/@gbstudy2012?si=Ijsort_omsPjw08R';

  const telegramVerified = completedSteps.includes('telegram');
  const youtubeVerified = completedSteps.includes('youtube');
  const bothVerified = telegramVerified && youtubeVerified;
  const verifiedCount = (telegramVerified ? 1 : 0) + (youtubeVerified ? 1 : 0);

  const shouldShow = ready && !unlocked;

  useEffect(() => {
    return () => {
      if (checkingTimerRef.current !== null) {
        window.clearTimeout(checkingTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!shouldShow) return;
    let active = true;
    fetch('/api/public/social-gate/config', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: BotVerifyConfig | null) => {
        if (active && data && typeof data.telegramBotVerification === 'boolean') {
          setBotConfig({
            telegramBotVerification: data.telegramBotVerification,
            botUsername: data.botUsername || null,
          });
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [shouldShow]);

  useEffect(() => {
    if (!shouldShow) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [shouldShow]);

  useEffect(() => {
    if (!openedAction) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 200);
    return () => window.clearInterval(timer);
  }, [openedAction]);

  const markStepVerified = useCallback((key: RequiredChannelKey) => {
    setCheckingKey(null);
    setOpenedAction((prev) => (prev?.key === key ? null : prev));
    const currentPending = getSocialGatePending();
    if (currentPending?.key === key) {
      setSocialGatePending(null);
    }
    setFailedMap((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setGateHint('');
    setCompletedSteps((prev) => {
      if (prev.includes(key)) return prev;
      const next: SocialGateStepKey[] = [...prev, key];
      saveSocialGateCompletedSteps(next);
      return next;
    });
  }, []);

  const failStepVerification = useCallback((key: RequiredChannelKey, message: string) => {
    setCheckingKey(null);
    setFailedMap((prev) => ({
      ...prev,
      [key]: message,
    }));
  }, []);

  const verifyTelegramWithServerBot = useCallback(async (): Promise<boolean> => {
    setCheckingKey('telegram');
    setFailedMap((prev) => {
      const next = { ...prev };
      delete next.telegram;
      return next;
    });
    try {
      const res = await fetch('/api/public/social-gate/verify-telegram', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: visitorCode }),
      });
      const data = (await res.json()) as {
        verified?: boolean;
        message?: string;
        error?: string;
      };
      if (data.verified) {
        markStepVerified('telegram');
        return true;
      }
      failStepVerification(
        'telegram',
        data.message ||
          data.error ||
          'Aapne abhi Telegram channel join nahi kiya hai! Pehle Join karke Bot me Start dabayein.',
      );
      return false;
    } catch {
      failStepVerification(
        'telegram',
        'Telegram verification check fail hua. Pehle channel join karein aur dobara Verify dabayein.',
      );
      return false;
    }
  }, [failStepVerification, markStepVerified, visitorCode]);

  const handleVerifyClick = useCallback(
    (key: RequiredChannelKey, triggeredByReturn = false) => {
      if (completedSteps.includes(key) || checkingKey === key) return;

      if (key === 'telegram' && botConfig.telegramBotVerification) {
        void verifyTelegramWithServerBot();
        return;
      }

      let active = openedActionRef.current;
      if (!active || active.key !== key) {
        const saved = getSocialGatePending();
        if (saved && saved.key === key) {
          active = { key: saved.key, startedAt: saved.startedAt };
          setOpenedAction(active);
        }
      }

      if (!active || active.key !== key) {
        if (!triggeredByReturn) {
          setFailedMap((prev) => ({
            ...prev,
            [key]:
              key === 'telegram'
                ? 'Pehle Telegram channel khol kar Join karein, phir 4 second baad Verify karein.'
                : 'Pehle YouTube channel khol kar Subscribe karein, phir 4 second baad Verify karein.',
          }));
        }
        return;
      }

      const now = Date.now();
      setNowMs(now);
      const elapsed = now - active.startedAt;
      const remainingSec = Math.max(1, Math.ceil((REQUIRED_JOIN_WAIT_MS - elapsed) / 1000));

      if (elapsed < REQUIRED_JOIN_WAIT_MS) {
        // Keep openedAction active so mobile OS chooser / focus flickers never wipe progress!
        if (!triggeredByReturn) {
          setFailedMap((prev) => ({
            ...prev,
            [key]:
              key === 'telegram'
                ? `Abhi ${remainingSec}s baaki hain — channel me Join karke ${remainingSec}s baad Verify dabayein.`
                : `Abhi ${remainingSec}s baaki hain — channel me Subscribe karke ${remainingSec}s baad Verify dabayein.`,
          }));
        }
        return;
      }

      setCheckingKey(key);
      setFailedMap((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });

      if (checkingTimerRef.current !== null) {
        window.clearTimeout(checkingTimerRef.current);
      }
      checkingTimerRef.current = window.setTimeout(() => {
        markStepVerified(key);
      }, 500);
    },
    [
      botConfig.telegramBotVerification,
      checkingKey,
      completedSteps,
      markStepVerified,
      verifyTelegramWithServerBot,
    ],
  );

  useEffect(() => {
    if (!shouldShow) return;

    const handleReturn = () => {
      if (document.hidden) return;
      const now = Date.now();
      setNowMs(now);
      let active = openedActionRef.current;
      if (!active) {
        const saved = getSocialGatePending();
        if (saved && (saved.key === 'telegram' || saved.key === 'youtube')) {
          active = { key: saved.key, startedAt: saved.startedAt };
          setOpenedAction(active);
        }
      }
      if (!active) return;
      if (active.key === 'telegram' && botConfig.telegramBotVerification) {
        return;
      }
      if (now - active.startedAt >= REQUIRED_JOIN_WAIT_MS) {
        handleVerifyClick(active.key, true);
      }
    };

    window.addEventListener('focus', handleReturn);
    window.addEventListener('pageshow', handleReturn);
    document.addEventListener('visibilitychange', handleReturn);

    return () => {
      window.removeEventListener('focus', handleReturn);
      window.removeEventListener('pageshow', handleReturn);
      document.removeEventListener('visibilitychange', handleReturn);
    };
  }, [shouldShow, botConfig.telegramBotVerification, handleVerifyClick]);

  function handleOpenChannel(key: RequiredChannelKey) {
    if (completedSteps.includes(key) || checkingKey === key) return;
    const startedAt = Date.now();
    const next: OpenedActionState = {
      key,
      startedAt,
    };
    setOpenedAction(next);
    setSocialGatePending({ key, startedAt });
    setNowMs(startedAt);
    setGateHint('');
    setFailedMap((prev) => {
      const nextMap = { ...prev };
      delete nextMap[key];
      return nextMap;
    });
  }

  function handleEnterWebsite() {
    if (!bothVerified) {
      setGateHint(
        'Website me enter karne ke liye Telegram Join aur YouTube Subscribe dono verify karna zaroori hai.',
      );
      return;
    }
    setSocialGateUnlocked(true);
    setUnlocked(true);
  }

  function getStepStatus(key: RequiredChannelKey): StepStatus {
    if (completedSteps.includes(key)) return 'verified';
    if (checkingKey === key) return 'checking';
    if (openedAction?.key === key) return 'opened';
    if (failedMap[key]) return 'failed';
    return 'idle';
  }

  const botStartUrl = botConfig.botUsername
    ? `https://t.me/${botConfig.botUsername}?start=verify_${visitorCode}`
    : null;

  const channels: Array<{
    key: RequiredChannelKey;
    title: string;
    subtitle: string;
    openLabel: string;
    verifyLabel: string;
    verifiedLabel: string;
    href: string;
  }> = [
    {
      key: 'telegram',
      title: 'Official Telegram Channel',
      subtitle: 'Batches, PDFs & live backup links',
      openLabel: 'Join Channel',
      verifyLabel: 'Verify Join',
      verifiedLabel: 'Joined',
      href: telegramUrl,
    },
    {
      key: 'youtube',
      title: 'Official YouTube Channel',
      subtitle: 'Video guides & important updates',
      openLabel: 'Subscribe',
      verifyLabel: 'Verify Subscribe',
      verifiedLabel: 'Subscribed',
      href: youtubeUrl,
    },
  ];

  return (
    <AnimatePresence>
      {shouldShow && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/92 p-4 backdrop-blur-xl"
          role="dialog"
          aria-modal="true"
          aria-labelledby="social-gate-title"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            onClick={(e) => e.stopPropagation()}
            className="relative max-h-[92dvh] w-full max-w-[430px] overflow-y-auto rounded-3xl border border-white/15 bg-[#070b11] px-5 py-6 sm:px-6 sm:py-7 text-white shadow-[0_28px_80px_rgba(0,0,0,0.95)]"
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  'radial-gradient(circle at 50% -10%, rgba(16, 185, 129, 0.16) 0%, rgba(42, 171, 238, 0.08) 40%, transparent 72%)',
              }}
            />

            <div className="relative z-10 flex flex-col items-center text-center">
              <button
                type="button"
                onClick={triggerTap}
                aria-label="GB STUDY"
                className="relative flex h-14 w-14 cursor-pointer items-center justify-center overflow-hidden rounded-2xl border border-white/15 bg-zinc-950 shadow-lg"
              >
                <img
                  src={GB_EMBLEM_URL}
                  alt="GB STUDY"
                  className="h-full w-full object-cover"
                />
              </button>

              <div className="mt-4 flex items-center justify-center gap-2 text-xs font-medium text-zinc-400">
                <Lock size={13} className="text-emerald-400" />
                <span>Join Verification Required</span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums font-semibold text-zinc-200">
                  {verifiedCount} / 2 Verified
                </span>
              </div>

              <h2
                id="social-gate-title"
                className="mt-2 font-display text-2xl font-bold tracking-tight text-white"
              >
                Join &amp; Subscribe to Enter
              </h2>

              <p className="mt-2 max-w-[35ch] text-xs leading-relaxed text-zinc-400">
                Website kholne ke liye Telegram join aur YouTube subscribe dono verify karna zaroori
                hai.
              </p>

              {/* Mandatory Verification Rows */}
              <div className="mt-6 w-full divide-y divide-white/[0.08] border-y border-white/[0.08] text-left">
                {channels.map((ch) => {
                  const status = getStepStatus(ch.key);
                  const isTelegram = ch.key === 'telegram';
                  const elapsed = openedAction?.key === ch.key ? nowMs - openedAction.startedAt : 0;
                  const remainingSec = Math.max(
                    0,
                    Math.ceil((REQUIRED_JOIN_WAIT_MS - elapsed) / 1000),
                  );
                  const waitDone = status === 'opened' && remainingSec === 0;
                  const failMessage = failedMap[ch.key];

                  return (
                    <div key={ch.key} className="py-4">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <div
                            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border ${
                              status === 'verified'
                                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-400'
                                : isTelegram
                                  ? 'border-[#2AABEE]/35 bg-[#2AABEE]/12 text-[#38BDF8]'
                                  : 'border-red-500/35 bg-red-500/12 text-red-400'
                            }`}
                          >
                            {isTelegram ? (
                              <TelegramIcon className="h-5 w-5" />
                            ) : (
                              <YouTubeIcon className="h-5 w-5" />
                            )}
                          </div>

                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-white">
                              {ch.title}
                            </p>
                            <p className="mt-0.5 truncate text-xs text-zinc-400">
                              {status === 'verified'
                                ? `${ch.verifiedLabel} — Verified`
                                : status === 'checking'
                                  ? 'Verifying status...'
                                  : status === 'opened'
                                    ? isTelegram && botStartUrl
                                      ? 'Join karke Bot Start karein, phir Verify dabayein'
                                      : remainingSec > 0
                                        ? `Checking (${remainingSec}s) — channel me join karein`
                                        : 'Ab Verify dabayein'
                                    : ch.subtitle}
                            </p>
                          </div>
                        </div>

                        <div className="shrink-0">
                          {status === 'verified' ? (
                            <span className="inline-flex min-h-[40px] items-center gap-1.5 px-2.5 text-xs font-bold text-emerald-400">
                              <CheckCircle2 size={16} />
                              <span>{ch.verifiedLabel}</span>
                            </span>
                          ) : status === 'checking' ? (
                            <span className="inline-flex min-h-[40px] items-center gap-1.5 px-2.5 text-xs font-semibold text-zinc-300">
                              <LoaderCircle size={15} className="animate-spin text-emerald-400" />
                              <span>Verifying</span>
                            </span>
                          ) : status === 'opened' ? (
                            <div className="flex items-center gap-1.5">
                              {isTelegram && botStartUrl && (
                                <a
                                  href={botStartUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex min-h-[42px] items-center gap-1 rounded-xl border border-[#2AABEE]/40 bg-[#2AABEE]/15 px-3 py-2 text-xs font-bold text-[#38BDF8] transition hover:bg-[#2AABEE]/25"
                                >
                                  <Bot size={14} />
                                  <span>Bot</span>
                                </a>
                              )}
                              <button
                                type="button"
                                onClick={() => handleVerifyClick(ch.key, false)}
                                className={`inline-flex min-h-[42px] cursor-pointer items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition active:scale-[0.98] ${
                                  waitDone || (isTelegram && Boolean(botStartUrl))
                                    ? 'bg-emerald-500 text-black hover:bg-emerald-400'
                                    : 'border border-white/15 bg-white/[0.06] text-zinc-200 hover:bg-white/10'
                                }`}
                              >
                                <ShieldCheck size={14} />
                                <span className="tabular-nums">
                                  {!(isTelegram && botStartUrl) && remainingSec > 0
                                    ? `${ch.verifyLabel} (${remainingSec}s)`
                                    : ch.verifyLabel}
                                </span>
                              </button>
                            </div>
                          ) : (
                            <a
                              href={ch.href}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={() => handleOpenChannel(ch.key)}
                              className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white transition active:scale-[0.98] ${
                                isTelegram
                                  ? 'bg-[#239ce0] hover:bg-[#2eb4f5]'
                                  : 'bg-red-600 hover:bg-red-500'
                              }`}
                            >
                              <span>{ch.openLabel}</span>
                              <ExternalLink size={13} />
                            </a>
                          )}
                        </div>
                      </div>

                      {status === 'opened' && (
                        <div className="mt-2 flex items-center justify-between text-[11px] text-zinc-400">
                          <a
                            href={ch.href}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => handleOpenChannel(ch.key)}
                            className="inline-flex items-center gap-1 text-zinc-300 underline decoration-white/25 underline-offset-2 hover:text-white"
                          >
                            <span>Channel dobara kholein</span>
                            <ExternalLink size={11} />
                          </a>
                          {isTelegram && botStartUrl && (
                            <a
                              href={botStartUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[#58c4f6] underline decoration-[#58c4f6]/30 underline-offset-2 hover:text-sky-200"
                            >
                              <span>Start Bot for Check</span>
                              <ExternalLink size={11} />
                            </a>
                          )}
                        </div>
                      )}

                      {failMessage && (
                        <div className="mt-2.5 flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                          <AlertCircle size={14} className="mt-0.5 shrink-0 text-rose-400" />
                          <span>{failMessage}</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {gateHint && (
                <div className="mt-4 flex w-full items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-left text-xs text-amber-200">
                  <AlertCircle size={14} className="mt-0.5 shrink-0 text-amber-400" />
                  <span>{gateHint}</span>
                </div>
              )}

              <button
                type="button"
                onClick={handleEnterWebsite}
                aria-disabled={!bothVerified}
                className={`mt-6 flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-2xl px-5 py-3 text-sm font-bold transition ${
                  bothVerified
                    ? 'bg-emerald-500 text-black shadow-[0_8px_28px_rgba(16,185,129,0.35)] hover:bg-emerald-400 active:scale-[0.98]'
                    : 'border border-white/10 bg-white/[0.04] text-zinc-400 hover:bg-white/[0.06]'
                }`}
              >
                {bothVerified ? (
                  <>
                    <span>Enter GB STUDY Website</span>
                    <ArrowRight size={16} />
                  </>
                ) : (
                  <>
                    <Lock size={15} />
                    <span>Join &amp; Verify Both to Enter</span>
                  </>
                )}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
