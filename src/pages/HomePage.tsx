import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowRight,
  ArrowUpRight,
  Clapperboard,
  Clock3,
  History,
  Search,
  Send,
  X,
} from 'lucide-react';
import { Link } from '../lib/router';
import type { PublicBootstrapResponse } from '../lib/api';
import { api, isCatalogDirty, subscribeLiveUpdates } from '../lib/api';
import { normalizeExternalUrl } from '../lib/storage';
import type { AppItem, SocialLinksMap, StreamPlatformItem, TelegramStats } from '../lib/types';
import { getDirectAppUrl, shouldOpenDirectlyInNewTab } from '../lib/appOpen';
import { GB_EMBLEM_URL, SafeAppLogo } from '../components/BrandLogo';
import { useSecretAdminTrigger } from '../components/SecretAdminBrand';
import { PlatformMaintenanceModal } from '../components/PlatformMaintenanceModal';
import { SidebarNav } from '../components/SidebarNav';
import { resolveCoverStyle } from '../lib/coverColors';
import { handleSpotlightMove } from '../lib/spotlight';

const LAST_PLATFORM_STORAGE_KEY = 'gb_last_platform_id';
type PlatformViewFilter = 'all' | 'live' | 'upcoming';

function toCleanBrandLabel(raw?: string | null): string {
  const val = (raw || '').trim();
  if (!val || val === '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘') return 'GB STUDY';
  return val;
}

export function HomePage({ initialData }: { initialData: PublicBootstrapResponse | null }) {
  const [apps, setApps] = useState<AppItem[]>(initialData?.apps ?? []);
  const [streamApps, setStreamApps] = useState<StreamPlatformItem[]>(initialData?.streamApps ?? []);
  const [socialLinks, setSocialLinks] = useState<SocialLinksMap>(initialData?.socialLinks ?? {});
  const [headerTitle, setHeaderTitle] = useState(initialData?.headerTitle || 'GB STUDY');
  const [maintenanceApp, setMaintenanceApp] = useState<AppItem | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [viewFilter, setViewFilter] = useState<PlatformViewFilter>('all');
  const [telegramStats, setTelegramStats] = useState<TelegramStats | null>(
    initialData?.telegramStats ?? null,
  );
  const [lastPlatformId, setLastPlatformId] = useState<string | null>(() => {
    try {
      return window.localStorage.getItem(LAST_PLATFORM_STORAGE_KEY);
    } catch {
      return null;
    }
  });
  const lastSignatureRef = useRef('');
  const { triggerTap } = useSecretAdminTrigger();

  useEffect(() => {
    document.title = 'GB STUDY — Education Must Be Free For Everyone';
  }, []);

  useEffect(() => {
    if (!initialData) return;
    const nextStreamApps = initialData.streamApps ?? [];
    const sig = JSON.stringify({
      a: initialData.apps,
      s: nextStreamApps,
      l: initialData.socialLinks,
      h: initialData.headerTitle,
      t: initialData.telegramStats,
    });
    if (sig !== lastSignatureRef.current) {
      lastSignatureRef.current = sig;
      setApps(initialData.apps);
      setStreamApps(nextStreamApps);
      setSocialLinks(initialData.socialLinks);
      setHeaderTitle(initialData.headerTitle || 'GB STUDY');
      if (initialData.telegramStats) setTelegramStats(initialData.telegramStats);
    }
  }, [initialData]);

  useEffect(() => {
    let active = true;
    const syncBootstrap = (forceFresh = false) => {
      api
        .getBootstrap(forceFresh)
        .then((res) => {
          if (!active) return;
          const nextStreamApps = res.streamApps ?? [];
          const sig = JSON.stringify({
            a: res.apps,
            s: nextStreamApps,
            l: res.socialLinks,
            h: res.headerTitle,
            t: res.telegramStats,
          });
          if (sig !== lastSignatureRef.current) {
            lastSignatureRef.current = sig;
            setApps(res.apps);
            setStreamApps(nextStreamApps);
            setSocialLinks(res.socialLinks);
            setHeaderTitle(res.headerTitle || 'GB STUDY');
            if (res.telegramStats) setTelegramStats(res.telegramStats);
          }
        })
        .catch(() => undefined);
    };

    const syncTelegramStats = () => {
      api
        .getTelegramStats()
        .then((res) => {
          if (active && res.telegramStats) {
            setTelegramStats(res.telegramStats);
          }
        })
        .catch(() => undefined);
    };

    syncBootstrap(isCatalogDirty());
    syncTelegramStats();
    const unsubscribe = subscribeLiveUpdates(() => {
      syncBootstrap(true);
      syncTelegramStats();
    });
    const tgTimer = window.setInterval(() => {
      if (!document.hidden) syncTelegramStats();
    }, 60_000);
    return () => {
      active = false;
      unsubscribe();
      window.clearInterval(tgTimer);
    };
  }, []);

  const visibleApps = useMemo(() => apps.filter((app) => app.is_active), [apps]);
  const liveApps = useMemo(
    () => visibleApps.filter((app) => Boolean(getDirectAppUrl(app))),
    [visibleApps],
  );
  const upcomingApps = useMemo(
    () => visibleApps.filter((app) => !getDirectAppUrl(app)),
    [visibleApps],
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredLiveApps = useMemo(() => {
    if (!normalizedQuery) return liveApps;
    return liveApps.filter(
      (app) =>
        app.name.toLowerCase().includes(normalizedQuery) ||
        (app.label || '').toLowerCase().includes(normalizedQuery),
    );
  }, [liveApps, normalizedQuery]);

  const filteredUpcomingApps = useMemo(() => {
    if (!normalizedQuery) return upcomingApps;
    return upcomingApps.filter(
      (app) =>
        app.name.toLowerCase().includes(normalizedQuery) ||
        (app.label || '').toLowerCase().includes(normalizedQuery),
    );
  }, [upcomingApps, normalizedQuery]);

  const showLiveSection = viewFilter === 'all' || viewFilter === 'live';
  const showUpcomingSection =
    (viewFilter === 'all' || viewFilter === 'upcoming') && filteredUpcomingApps.length > 0;
  const displayedCount =
    (showLiveSection ? filteredLiveApps.length : 0) +
    (showUpcomingSection ? filteredUpcomingApps.length : 0);

  const activeStreamCount = useMemo(
    () => streamApps.filter((item) => item.is_active).length,
    [streamApps],
  );
  const telegramUrl = normalizeExternalUrl(socialLinks.telegram) || 'https://t.me/gbstudy';
  const brandTitle = toCleanBrandLabel(headerTitle);

  const handlePlatformSelect = (appId: string) => {
    setLastPlatformId(appId);
    try {
      window.localStorage.setItem(LAST_PLATFORM_STORAGE_KEY, appId);
    } catch {
      // Ignore storage errors in private mode
    }
  };

  const filterTabs: Array<{ id: PlatformViewFilter; label: string; count: number }> = [
    { id: 'all', label: 'All', count: visibleApps.length },
    { id: 'live', label: 'Live', count: liveApps.length },
    { id: 'upcoming', label: 'Upcoming', count: upcomingApps.length },
  ];

  return (
    <div className="relative min-h-screen bg-black font-sans text-white overflow-x-hidden selection:bg-emerald-500/30">
      <SidebarNav
        apps={apps}
        socialLinks={socialLinks}
        onOpenMaintenance={(app) => setMaintenanceApp(app)}
      />

      <main className="relative w-full bg-[#040607] font-sans text-white overflow-hidden selection:bg-emerald-500/30 min-h-screen flex flex-col justify-center">
        {/* Dynamic atmospheric aurora + geometric grid + subtle meteor streaks */}
        <div className="absolute inset-0 z-0 pointer-events-none overflow-hidden">
          <div className="absolute inset-0 gb-subtle-grid opacity-85" />
          <div
            className="gb-aurora-orb-1 absolute -top-28 -left-24 h-[420px] w-[420px] rounded-full blur-[95px]"
            style={{
              background:
                'radial-gradient(circle, rgba(16, 185, 129, 0.3) 0%, rgba(5, 150, 105, 0.08) 55%, transparent 75%)',
            }}
          />
          <div
            className="gb-aurora-orb-2 absolute -bottom-32 -right-24 h-[440px] w-[440px] rounded-full blur-[105px]"
            style={{
              background:
                'radial-gradient(circle, rgba(20, 184, 166, 0.24) 0%, rgba(16, 185, 129, 0.08) 55%, transparent 75%)',
            }}
          />
          <div
            className="gb-aurora-orb-3 absolute top-1/3 left-1/2 -translate-x-1/2 h-[340px] w-[520px] rounded-full blur-[110px]"
            style={{
              background:
                'radial-gradient(ellipse, rgba(34, 197, 94, 0.16) 0%, transparent 70%)',
            }}
          />
          {/* Sparse shooting star beams */}
          <span
            aria-hidden="true"
            className="gb-meteor-streak top-[8%] left-[12%] w-36"
            style={{
              background:
                'linear-gradient(90deg, transparent 0%, rgba(52, 211, 153, 0.65) 75%, rgba(255, 255, 255, 0.9) 100%)',
              animationDelay: '0.4s',
            }}
          />
          <span
            aria-hidden="true"
            className="gb-meteor-streak top-[22%] left-[54%] w-28"
            style={{
              background:
                'linear-gradient(90deg, transparent 0%, rgba(56, 189, 248, 0.55) 75%, rgba(255, 255, 255, 0.85) 100%)',
              animationDelay: '3.6s',
            }}
          />
          <span
            aria-hidden="true"
            className="gb-meteor-streak top-[46%] left-[18%] w-32"
            style={{
              background:
                'linear-gradient(90deg, transparent 0%, rgba(16, 185, 129, 0.5) 75%, rgba(255, 255, 255, 0.8) 100%)',
              animationDelay: '6.2s',
            }}
          />
        </div>

        <div className="relative z-10 flex flex-col items-center justify-center pt-16 md:pt-10 px-4 pb-16">
          <motion.header
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.55, delay: 0.05, ease: [0.16, 1, 0.3, 1] }}
            className="text-center mb-9 md:mb-12 max-w-3xl flex flex-col items-center w-full"
          >
            {/* Floating Brand Emblem */}
            <div className="relative mx-auto mb-6 flex items-center justify-center">
              <div
                aria-hidden="true"
                className="gb-aurora-orb-1 absolute -inset-5 rounded-full bg-emerald-500/20 blur-2xl pointer-events-none"
              />
              <motion.button
                type="button"
                onClick={triggerTap}
                aria-label="GB STUDY"
                initial={{ scale: 0, rotate: -12 }}
                animate={{ scale: 1, rotate: 0 }}
                whileHover={{ scale: 1.07, rotate: 2 }}
                whileTap={{ scale: 0.93 }}
                transition={{ type: 'spring', stiffness: 250, damping: 16, delay: 0.06 }}
                className="gb-emblem-float relative w-24 h-24 md:w-28 md:h-28 rounded-[24px] overflow-hidden border border-white/15 bg-zinc-950 shadow-[0_14px_42px_rgba(16,185,129,0.3)] cursor-pointer flex items-center justify-center"
              >
                <img
                  src={GB_EMBLEM_URL}
                  alt="GB STUDY"
                  className="w-full h-full object-cover"
                />
              </motion.button>
            </div>

            <motion.h1
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, delay: 0.14, ease: [0.16, 1, 0.3, 1] }}
              className="font-display text-5xl md:text-7xl font-black tracking-tight mb-3 leading-[1.04]"
            >
              Welcome to <br />
              <span className="relative inline-block">
                <span className="gb-text-shimmer text-transparent bg-clip-text bg-gradient-to-r from-emerald-300 via-green-400 via-sky-300 to-teal-300 drop-shadow-[0_0_26px_rgba(34,197,94,0.48)]">
                  {brandTitle}
                </span>
              </span>
            </motion.h1>

            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.24, ease: [0.16, 1, 0.3, 1] }}
              className="mt-2 relative flex flex-col items-center justify-center w-full"
            >
              <div className="absolute inset-0 bg-emerald-500/20 blur-2xl rounded-full pointer-events-none" />
              <h2 className="relative font-display font-bold tracking-wide text-zinc-100 whitespace-nowrap text-[clamp(13px,3.8vw,24px)] drop-shadow-[0_0_10px_rgba(255,255,255,0.28)]">
                Education Must Be{' '}
                <span className="relative inline-block text-transparent bg-clip-text bg-gradient-to-r from-emerald-200 via-green-400 to-emerald-400 drop-shadow-[0_0_16px_rgba(34,197,94,0.85)]">
                  Free
                  <motion.span
                    aria-hidden="true"
                    initial={{ scaleX: 0 }}
                    animate={{ scaleX: 1 }}
                    transition={{ delay: 0.45, duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
                    className="absolute -bottom-0.5 left-0 right-0 h-[2px] origin-left rounded-full bg-gradient-to-r from-emerald-300 via-green-400 to-teal-300 shadow-[0_0_10px_#34d399]"
                  />
                </span>{' '}
                For Everyone
              </h2>
            </motion.div>

            {/* Official Telegram Card */}
            <motion.a
              href={telegramUrl}
              target="_blank"
              rel="noopener noreferrer"
              onPointerMove={handleSpotlightMove}
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.3, type: 'spring', stiffness: 250, damping: 22 }}
              whileHover={{ scale: 1.02, y: -2 }}
              whileTap={{ scale: 0.985 }}
              className="gb-shimmer-sweep gb-spotlight-card gb-spotlight-sky mt-6 w-full max-w-md relative flex items-center justify-between gap-3 px-4 py-4 rounded-2xl bg-gradient-to-br from-zinc-900/90 via-[#0b131d]/90 to-zinc-950/95 border border-[#2AABEE]/35 hover:border-[#2AABEE]/70 backdrop-blur-xl shadow-[0_10px_32px_rgba(42,171,238,0.16)] hover:shadow-[0_14px_40px_rgba(42,171,238,0.3)] transition-all duration-200 group"
            >
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-0 left-6 right-6 h-px bg-gradient-to-r from-transparent via-[#38BDF8]/70 to-transparent"
              />
              <div className="flex items-center gap-3.5 min-w-0 text-left relative z-10">
                <div className="relative w-11 h-11 rounded-xl bg-gradient-to-br from-[#2AABEE]/25 to-[#0ea5e9]/10 border border-[#2AABEE]/45 flex items-center justify-center shrink-0 text-[#38BDF8] shadow-[0_0_16px_rgba(42,171,238,0.22)] transition-transform duration-200 group-hover:scale-110 group-hover:-rotate-6">
                  <Send size={19} className="relative z-10" />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-white truncate group-hover:text-sky-100 transition-colors">
                    Join Official Telegram
                  </p>
                  <div className="flex items-center gap-1.5 mt-1">
                    <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399]" />
                    <span className="text-[11px] text-zinc-400 font-medium truncate">
                      {telegramStats?.formatted ? (
                        <>
                          <strong className="text-emerald-300 font-bold tabular-nums">
                            {telegramStats.formatted} Subscribers
                          </strong>
                          {' '}· Backup &amp; Updates
                        </>
                      ) : (
                        <>Active Community · Backup &amp; Updates</>
                      )}
                    </span>
                  </div>
                </div>
              </div>
              <span className="relative z-10 shrink-0 px-4 py-2 rounded-xl bg-gradient-to-r from-[#2AABEE] to-[#0ea5e9] group-hover:from-[#38BDF8] group-hover:to-[#2AABEE] text-white text-[11px] font-black uppercase tracking-wider shadow-[0_4px_16px_rgba(42,171,238,0.4)] transition-all duration-200 group-hover:scale-105">
                Join
              </span>
            </motion.a>

            {/* GB STREAM Card */}
            <motion.div
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.38, type: 'spring', stiffness: 250, damping: 22 }}
              whileHover={{ scale: 1.02, y: -2 }}
              whileTap={{ scale: 0.985 }}
              className="mt-3 w-full max-w-md"
            >
              <Link
                to="/gb-stream"
                aria-label="Open GB STREAM Chill Zone"
                onPointerMove={handleSpotlightMove}
                className="gb-shimmer-sweep gb-spotlight-card gb-spotlight-red relative flex items-center justify-between gap-3 px-4 py-4 rounded-2xl bg-gradient-to-br from-[#160b0e]/95 via-[#0f090b]/95 to-black/95 border border-red-500/30 hover:border-red-500/65 backdrop-blur-xl shadow-[0_10px_32px_rgba(220,38,38,0.16)] hover:shadow-[0_14px_40px_rgba(220,38,38,0.3)] transition-all duration-200 group"
              >
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-0 left-6 right-6 h-px bg-gradient-to-r from-transparent via-red-400/70 to-transparent"
                />
                <div className="flex items-center gap-3.5 min-w-0 text-left relative z-10">
                  <div className="relative w-11 h-11 rounded-xl bg-gradient-to-br from-red-600/25 to-rose-700/10 border border-red-500/45 flex items-center justify-center shrink-0 text-red-400 shadow-[0_0_16px_rgba(239,68,68,0.25)] transition-transform duration-200 group-hover:scale-110 group-hover:rotate-6">
                    <Clapperboard size={19} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="font-display text-sm font-black tracking-tight text-white">
                        GB <span className="text-red-500">STREAM</span>
                      </p>
                      <span className="px-1.5 py-0.5 rounded bg-gradient-to-r from-red-600 to-rose-600 text-white text-[9px] font-black uppercase tracking-wider shadow-[0_0_10px_rgba(220,38,38,0.5)]">
                        STREAM
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 mt-1">
                      <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500 shadow-[0_0_8px_#ef4444]" />
                      <span className="text-[11px] text-zinc-300 font-medium truncate">
                        Chill <span className="text-red-400 font-semibold">Zone</span>
                        {activeStreamCount > 0 ? (
                          <span className="text-zinc-400 tabular-nums">
                            {' '}· {activeStreamCount} Platforms
                          </span>
                        ) : null}
                      </span>
                    </div>
                  </div>
                </div>
                <span className="relative z-10 shrink-0 w-9 h-9 rounded-full border border-white/10 bg-white/[0.05] group-hover:border-red-500/55 group-hover:bg-red-600/25 flex items-center justify-center text-zinc-300 group-hover:text-white transition-all duration-200 group-hover:translate-x-0.5">
                  <ArrowRight size={16} />
                </span>
              </Link>
            </motion.div>

          </motion.header>

          {/* Search & Interactive Segmented Filter Dock */}
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.46, duration: 0.35 }}
            className="w-full max-w-2xl mb-8 flex flex-col sm:flex-row items-stretch sm:items-center gap-3 rounded-2xl border border-white/[0.08] bg-zinc-950/80 backdrop-blur-xl p-2 shadow-[0_14px_38px_rgba(0,0,0,0.55)]"
          >
            <div className="relative flex-1 flex items-center min-h-[44px]">
              <Search
                size={16}
                className="pointer-events-none absolute left-3.5 text-zinc-500"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={`Search ${visibleApps.length} study platforms...`}
                aria-label="Search study platforms"
                className="w-full h-11 rounded-xl bg-white/[0.03] border border-transparent focus:border-emerald-500/40 focus:bg-white/[0.05] pl-10 pr-9 text-sm text-white placeholder:text-zinc-500 outline-none transition-colors"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2 h-8 w-8 rounded-lg flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <X size={15} />
                </button>
              )}
            </div>

            <div
              role="tablist"
              aria-label="Filter platforms by availability"
              className="flex items-center gap-1 rounded-xl bg-black/55 border border-white/[0.06] p-1"
            >
              {filterTabs.map((tab) => {
                const isSelected = viewFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => setViewFilter(tab.id)}
                    className={`relative flex-1 sm:flex-initial min-h-[38px] px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
                      isSelected ? 'text-black' : 'text-zinc-400 hover:text-zinc-100'
                    }`}
                  >
                    {isSelected && (
                      <motion.span
                        layoutId="homeViewFilterTab"
                        transition={{ type: 'spring', stiffness: 420, damping: 32 }}
                        className="absolute inset-0 rounded-lg bg-gradient-to-r from-emerald-400 to-green-400 shadow-[0_0_16px_rgba(52,211,153,0.45)]"
                      />
                    )}
                    <span className="relative z-10">{tab.label}</span>
                    <span
                      className={`relative z-10 font-mono text-[10px] tabular-nums ${
                        isSelected ? 'text-black/80 font-extrabold' : 'text-zinc-500'
                      }`}
                    >
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </motion.div>

          {/* Empty Filter State */}
          {displayedCount === 0 && (
            <div className="w-full max-w-md rounded-3xl border border-white/10 bg-zinc-950/80 backdrop-blur-xl px-6 py-10 text-center">
              <Search size={26} className="mx-auto mb-3 text-emerald-400/80" />
              <p className="font-display text-base font-bold text-white">
                Koi platform match nahi hua
              </p>
              <p className="mt-1 text-xs text-zinc-400">
                Doosra naam search karo ya filter reset karo.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setViewFilter('all');
                }}
                className="mt-4 min-h-[40px] px-5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black text-xs font-extrabold transition-colors cursor-pointer"
              >
                Show All Platforms
              </button>
            </div>
          )}

          {/* Live Platforms Grid */}
          {showLiveSection && filteredLiveApps.length > 0 && (
            <div className="flex flex-wrap justify-center gap-4 md:gap-6 w-full max-w-6xl mx-auto">
              {filteredLiveApps.map((app, idx) => {
                const isRecent = lastPlatformId === app.id;
                const cover = resolveCoverStyle(app.ring_color, idx);
                const anyAppUrl = getDirectAppUrl(app);
                const directUrl = shouldOpenDirectlyInNewTab(app) ? anyAppUrl : null;
                const cardClass = `gb-shimmer-sweep-hover gb-spotlight-card group relative flex flex-col items-center p-5 md:p-6 bg-gradient-to-b from-zinc-900/75 via-zinc-950/85 to-black/95 hover:from-zinc-900/95 hover:via-[#0b1510]/95 hover:to-black backdrop-blur-xl border ${
                  isRecent
                    ? 'border-emerald-400/55 shadow-[0_14px_36px_rgba(16,185,129,0.2)]'
                    : 'border-white/[0.08] shadow-[0_12px_28px_rgba(0,0,0,0.55)]'
                } hover:border-emerald-400/55 hover:shadow-[0_20px_42px_rgba(16,185,129,0.22)] rounded-3xl transition-all duration-200 overflow-hidden w-full cursor-pointer`;

                const cardInner = (
                  <>
                    {/* Top luminous glass hairline */}
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute top-0 left-5 right-5 h-px bg-gradient-to-r from-transparent via-white/25 to-transparent group-hover:via-emerald-400/80 transition-colors duration-200"
                    />
                    {/* Soft ambient radial spotlight behind icon */}
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute -top-10 left-1/2 -translate-x-1/2 h-28 w-28 rounded-full opacity-20 blur-2xl transition-opacity duration-200 group-hover:opacity-60"
                      style={{ background: cover.background }}
                    />
                    <div className="absolute inset-0 bg-gradient-to-b from-transparent via-transparent to-emerald-500/[0.08] opacity-0 group-hover:opacity-100 transition-opacity duration-200 pointer-events-none" />

                    {isRecent && (
                      <span className="absolute top-3 right-3 z-20 text-emerald-300 text-[10px] font-bold uppercase tracking-wider inline-flex items-center gap-1">
                        <History size={10} /> Recent
                      </span>
                    )}

                    <div
                      style={{ background: cover.background, boxShadow: cover.boxShadow }}
                      className="relative z-10 w-20 h-20 mb-4 rounded-2xl p-[4px] shadow-lg transition-transform duration-200 ease-out group-hover:-translate-y-1.5 group-hover:scale-105"
                    >
                      <div className="relative z-10 w-full h-full bg-black rounded-[12px] overflow-hidden flex items-center justify-center">
                        <SafeAppLogo
                          src={app.logo_url}
                          alt={`${app.name} Icon`}
                          name={app.name}
                          loading={idx < 8 ? 'eager' : 'lazy'}
                          fetchPriority={idx < 4 ? 'high' : 'auto'}
                        />
                      </div>
                    </div>

                    <div className="relative z-10 flex items-center justify-center gap-1 max-w-full">
                      <span className="text-zinc-100 font-bold text-sm md:text-base text-center group-hover:text-emerald-300 transition-colors duration-200 pointer-events-none">
                        {app.name}
                      </span>
                      <ArrowUpRight
                        size={14}
                        className="shrink-0 text-emerald-400 opacity-0 -translate-x-1 translate-y-1 group-hover:opacity-100 group-hover:translate-x-0 group-hover:translate-y-0 transition-all duration-200 pointer-events-none hidden sm:inline-block"
                      />
                    </div>

                    <span
                      aria-hidden="true"
                      className="relative z-10 mt-2 h-[2px] w-5 rounded-full bg-white/15 transition-all duration-200 group-hover:w-12 group-hover:bg-emerald-400 group-hover:shadow-[0_0_10px_#34d399]"
                    />
                  </>
                );

                return (
                  <motion.div
                    key={app.id}
                    initial={{ opacity: 0, y: 16, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    transition={{
                      duration: 0.28,
                      delay: Math.min(idx * 0.025, 0.25),
                      ease: [0.16, 1, 0.3, 1],
                    }}
                    whileHover={{ y: -8, scale: 1.03 }}
                    whileTap={{ scale: 0.95 }}
                    className="w-[calc(50%-0.5rem)] sm:w-[180px] lg:w-[210px] flex"
                  >
                    {directUrl ? (
                      <a
                        href={directUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onPointerMove={handleSpotlightMove}
                        onClick={() => {
                          handlePlatformSelect(app.id);
                          void api.assignAppLink(app.id).catch(() => undefined);
                        }}
                        className={cardClass}
                      >
                        {cardInner}
                      </a>
                    ) : (
                      <Link
                        to={`/app/${encodeURIComponent(app.id)}`}
                        onPointerMove={handleSpotlightMove}
                        onClick={() => handlePlatformSelect(app.id)}
                        className={cardClass}
                      >
                        {cardInner}
                      </Link>
                    )}
                  </motion.div>
                );
              })}
            </div>
          )}

          {/* Upcoming Platforms Section (below all live platforms) */}
          {showUpcomingSection && (
            <section
              aria-labelledby="upcoming-platforms-heading"
              className={`${
                showLiveSection && filteredLiveApps.length > 0 ? 'mt-14 md:mt-16' : 'mt-2'
              } w-full max-w-6xl mx-auto`}
            >
              {showLiveSection && filteredLiveApps.length > 0 && (
                <div
                  aria-hidden="true"
                  className="mx-auto mb-10 h-px w-full max-w-4xl bg-gradient-to-r from-transparent via-amber-400/35 to-transparent"
                />
              )}

              <div className="mb-8 flex flex-col items-center text-center">
                <h2
                  id="upcoming-platforms-heading"
                  className="font-display flex items-center gap-2.5 text-2xl md:text-3xl font-black tracking-tight text-white"
                >
                  <Clock3 size={22} className="text-amber-400 shrink-0" />
                  <span>
                    Upcoming{' '}
                    <span className="gb-text-shimmer text-transparent bg-clip-text bg-gradient-to-r from-amber-300 via-yellow-200 to-emerald-300">
                      Platforms
                    </span>
                  </span>
                </h2>
                <p className="mt-2 flex flex-wrap items-center justify-center gap-2 text-xs md:text-sm font-medium text-zinc-400">
                  <span className="tabular-nums text-amber-300/90 font-semibold">
                    {filteredUpcomingApps.length}{' '}
                    {filteredUpcomingApps.length === 1 ? 'Platform' : 'Platforms'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>Jald hi launch hone wale hain</span>
                </p>
              </div>

              <div className="flex flex-wrap justify-center gap-4 md:gap-6 w-full">
                {filteredUpcomingApps.map((app, idx) => {
                  const cover = resolveCoverStyle(app.ring_color, liveApps.length + idx);
                  return (
                    <motion.div
                      key={app.id}
                      initial={{ opacity: 0, y: 16, scale: 0.96 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      transition={{
                        duration: 0.28,
                        delay: Math.min(idx * 0.025, 0.25),
                        ease: [0.16, 1, 0.3, 1],
                      }}
                      whileHover={{ y: -6, scale: 1.03 }}
                      whileTap={{ scale: 0.96 }}
                      className="w-[calc(50%-0.5rem)] sm:w-[180px] lg:w-[210px] flex"
                    >
                      <button
                        type="button"
                        onPointerMove={handleSpotlightMove}
                        onClick={() => setMaintenanceApp(app)}
                        className="gb-shimmer-sweep-hover gb-spotlight-card gb-spotlight-amber group relative flex flex-col items-center p-5 md:p-6 bg-gradient-to-b from-zinc-900/70 via-[#12100b]/85 to-black/95 hover:from-zinc-900/95 hover:via-[#1a150b]/95 hover:to-black backdrop-blur-xl border border-amber-400/20 hover:border-amber-400/60 shadow-[0_12px_28px_rgba(0,0,0,0.55)] hover:shadow-[0_20px_42px_rgba(245,158,11,0.2)] rounded-3xl transition-all duration-200 overflow-hidden w-full cursor-pointer"
                      >
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute top-0 left-5 right-5 h-px bg-gradient-to-r from-transparent via-amber-300/35 to-transparent group-hover:via-amber-400/80 transition-colors duration-200"
                        />
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute -top-10 left-1/2 -translate-x-1/2 h-28 w-28 rounded-full opacity-20 blur-2xl transition-opacity duration-200 group-hover:opacity-55"
                          style={{ background: cover.background }}
                        />

                        <span className="relative z-10 mb-3 inline-flex items-center gap-1 text-[11px] font-bold tracking-wide text-amber-300/90">
                          <Clock3 size={11} className="shrink-0" />
                          <span>Coming Soon</span>
                        </span>

                        <div
                          style={{ background: cover.background, boxShadow: cover.boxShadow }}
                          className="relative z-10 w-20 h-20 mb-4 rounded-2xl p-[4px] shadow-lg transition-transform duration-200 ease-out group-hover:-translate-y-1.5 group-hover:scale-105 opacity-95 group-hover:opacity-100"
                        >
                          <div className="relative z-10 w-full h-full bg-black rounded-[12px] overflow-hidden flex items-center justify-center">
                            <SafeAppLogo
                              src={app.logo_url}
                              alt={`${app.name} Icon`}
                              name={app.name}
                              loading="lazy"
                            />
                          </div>
                        </div>

                        <span className="relative z-10 text-zinc-100 font-bold text-sm md:text-base text-center group-hover:text-amber-300 transition-colors duration-200 pointer-events-none">
                          {app.name}
                        </span>

                        <span
                          aria-hidden="true"
                          className="relative z-10 mt-2 h-[2px] w-5 rounded-full bg-amber-400/30 transition-all duration-200 group-hover:w-12 group-hover:bg-amber-400 group-hover:shadow-[0_0_10px_#fbbf24]"
                        />
                      </button>
                    </motion.div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      </main>

      <PlatformMaintenanceModal
        app={maintenanceApp}
        onClose={() => setMaintenanceApp(null)}
      />
    </div>
  );
}
