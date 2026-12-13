import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUpRight,
  Clapperboard,
  LayoutGrid,
  Menu,
  Send,
  Tv,
} from 'lucide-react';
import { Link } from '../lib/router';
import type { PublicBootstrapResponse } from '../lib/api';
import { api, subscribeLiveUpdates } from '../lib/api';
import { normalizeExternalUrl } from '../lib/storage';
import type {
  AppItem,
  SocialLinksMap,
  StreamPlatformItem,
} from '../lib/types';
import { GB_EMBLEM_URL, SafeAppLogo } from '../components/BrandLogo';
import { SidebarNav } from '../components/SidebarNav';
import { PlatformMaintenanceModal } from '../components/PlatformMaintenanceModal';
import { handleSpotlightMove } from '../lib/spotlight';

function mapStreamToMaintenanceApp(item: StreamPlatformItem): AppItem {
  return {
    id: item.id,
    name: item.name,
    label: item.category || 'STREAMING',
    description: item.description || '',
    logo_url: item.icon_url,
    app_url: item.platform_url,
    app_url_2: null,
    app_url_3: null,
    app_url_4: null,
    tone: 'app-card-coral',
    ring_color: null,
    sort_order: item.sort_order,
    vip_text: 'STREAM',
    open_text: 'OPEN',
    is_active: item.is_active,
    created_at: item.created_at,
  };
}

export function GbStreamPage({
  initialData,
}: {
  initialData: PublicBootstrapResponse | null;
}) {
  const [apps, setApps] = useState<AppItem[]>(initialData?.apps ?? []);
  const [streamApps, setStreamApps] = useState<StreamPlatformItem[]>(
    initialData?.streamApps ?? [],
  );
  const [socialLinks, setSocialLinks] = useState<SocialLinksMap>(
    initialData?.socialLinks ?? {},
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [maintenanceApp, setMaintenanceApp] = useState<AppItem | null>(null);
  const lastSignatureRef = useRef('');

  useEffect(() => {
    document.title = 'GB STREAM — Watch & Chill Zone';
  }, []);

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
          });
          if (sig !== lastSignatureRef.current) {
            lastSignatureRef.current = sig;
            setApps(res.apps);
            setStreamApps(nextStreamApps);
            setSocialLinks(res.socialLinks);
          }
        })
        .catch(() => undefined);
    };

    syncBootstrap(false);
    const unsubscribe = subscribeLiveUpdates(() => {
      syncBootstrap(true);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const visibleStreamApps = useMemo(
    () =>
      [...streamApps]
        .filter((item) => item.is_active)
        .sort((a, b) => a.sort_order - b.sort_order),
    [streamApps],
  );

  const telegramUrl =
    normalizeExternalUrl(socialLinks.telegram) || 'https://t.me/gbstudy';
  const backupUrl =
    normalizeExternalUrl(socialLinks.youtube) ||
    normalizeExternalUrl(socialLinks.whatsapp) ||
    telegramUrl;

  const totalDestinations = visibleStreamApps.length + 1;
  const formattedCount = String(totalDestinations).padStart(2, '0');
  const studyHubIndex = String(visibleStreamApps.length + 1).padStart(2, '0');

  const scrollToPlatforms = () => {
    const el = document.getElementById('gb-stream-platforms');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <div className="relative min-h-screen bg-[#060608] text-white selection:bg-red-500/30 overflow-x-hidden">
      {/* Dynamic crimson cinematic atmosphere */}
      <div className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
        <div className="absolute inset-0 gb-stream-grid opacity-80" />
        <div
          className="gb-aurora-orb-1 absolute -top-28 left-1/2 -translate-x-1/2 h-[380px] w-[620px] rounded-full blur-[110px]"
          style={{
            background:
              'radial-gradient(ellipse, rgba(220, 38, 38, 0.28) 0%, rgba(153, 27, 27, 0.08) 55%, transparent 75%)',
          }}
        />
        <div
          className="gb-aurora-orb-2 absolute bottom-[-100px] -left-24 h-[360px] w-[360px] rounded-full blur-[95px]"
          style={{
            background:
              'radial-gradient(circle, rgba(225, 29, 72, 0.16) 0%, transparent 65%)',
          }}
        />
        <span
          aria-hidden="true"
          className="gb-meteor-streak top-[10%] left-[15%] w-36"
          style={{
            background:
              'linear-gradient(90deg, transparent 0%, rgba(239, 68, 68, 0.65) 75%, rgba(255, 255, 255, 0.9) 100%)',
            animationDelay: '0.6s',
          }}
        />
        <span
          aria-hidden="true"
          className="gb-meteor-streak top-[38%] left-[52%] w-28"
          style={{
            background:
              'linear-gradient(90deg, transparent 0%, rgba(244, 63, 94, 0.55) 75%, rgba(255, 255, 255, 0.85) 100%)',
            animationDelay: '4.1s',
          }}
        />
      </div>

      <SidebarNav
        apps={apps}
        socialLinks={socialLinks}
        hideFloatingButtons
        externalOpen={drawerOpen}
        onExternalOpenChange={setDrawerOpen}
        onOpenMaintenance={(app) => setMaintenanceApp(app)}
      />

      {/* Sticky Top Header */}
      <header className="sticky top-0 z-40 border-b border-white/[0.08] bg-[#070709]/85 backdrop-blur-xl">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 right-0 h-px bg-gradient-to-r from-transparent via-red-500/50 to-transparent"
        />
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-3.5">
          <div className="flex items-center gap-3">
            <Link
              to="/"
              aria-label="Back to GB STUDY Home"
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-zinc-300 transition-all hover:scale-105 hover:border-red-500/45 hover:bg-red-500/10 hover:text-white active:scale-95"
            >
              <ArrowLeft size={17} />
            </Link>
            <div className="flex items-center gap-2.5">
              <motion.div
                whileHover={{ rotate: 8, scale: 1.08 }}
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-red-500/40 bg-gradient-to-br from-red-600/25 to-rose-700/10 text-red-400 shadow-[0_0_16px_rgba(220,38,38,0.28)]"
              >
                <Clapperboard size={16} />
              </motion.div>
              <span className="text-lg font-black tracking-tight text-white">
                GB <span className="text-red-500">STREAM</span>
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="Open Navigation Menu"
            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-white/15 bg-white/[0.04] text-zinc-200 transition-all hover:scale-105 hover:border-red-500/45 hover:bg-red-500/10 hover:text-white active:scale-95"
          >
            <Menu size={17} />
          </button>
        </div>
      </header>

      <main className="relative z-10 mx-auto max-w-3xl px-4 pt-9 pb-14">
        {/* Hero Section */}
        <motion.section
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: 'easeOut' }}
          className="pb-12"
        >
          <div className="inline-flex items-center gap-2 text-[11px] font-extrabold uppercase tracking-[0.18em] text-red-400">
            <span className="inline-flex h-2 w-2 rounded-full bg-red-500 shadow-[0_0_8px_#ef4444]" />
            <span>A GB STUDY PLATFORM</span>
          </div>

          <div className="font-display mt-4 text-4xl font-black tracking-tight sm:text-5xl">
            <span className="text-white">GB</span>
            <span className="gb-text-shimmer text-transparent bg-clip-text bg-gradient-to-r from-red-400 via-red-500 to-rose-400 drop-shadow-[0_0_20px_rgba(239,68,68,0.45)]">
              STREAM
            </span>
          </div>

          <h1 className="font-display mt-4 text-[2.15rem] font-black leading-[1.1] tracking-tight text-white sm:text-5xl">
            Your Entertainment. Your Learning.{' '}
            <span className="gb-text-shimmer text-transparent bg-clip-text bg-gradient-to-r from-red-400 via-rose-400 to-red-500">
              One Stream.
            </span>
          </h1>

          <p className="mt-4 max-w-xl text-sm leading-relaxed text-zinc-400 sm:text-base">
            Streaming favourites and the complete GB STUDY hub, brought together in one clean,
            cinematic place — no extra tabs, no clutter.
          </p>

          <div className="mt-7 flex flex-col gap-3 sm:flex-row sm:items-center">
            <motion.button
              type="button"
              whileHover={{ scale: 1.03, y: -1 }}
              whileTap={{ scale: 0.97 }}
              onClick={scrollToPlatforms}
              className="gb-shimmer-sweep inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#dc2626] to-[#e11d48] px-6 py-3.5 text-sm font-bold text-white shadow-[0_10px_28px_rgba(220,38,38,0.4)] transition hover:from-[#ef4444] hover:to-[#f43f5e]"
            >
              <span>Explore Platforms</span>
              <motion.span
                animate={{ y: [0, 3, 0] }}
                transition={{ duration: 1.8, repeat: Infinity, ease: 'easeInOut' }}
                className="inline-flex"
              >
                <ArrowDown size={16} />
              </motion.span>
            </motion.button>

            <motion.a
              href={telegramUrl}
              target="_blank"
              rel="noopener noreferrer"
              whileHover={{ scale: 1.02, y: -1 }}
              whileTap={{ scale: 0.97 }}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.04] px-6 py-3.5 text-sm font-semibold text-zinc-200 backdrop-blur-md transition hover:border-white/30 hover:bg-white/[0.08] hover:text-white"
            >
              <Send size={15} />
              <span>Latest Updates</span>
            </motion.a>
          </div>

          <p className="mt-7 font-mono text-[11px] font-medium uppercase tracking-[0.18em] text-zinc-500">
            {formattedCount} DESTINATIONS &nbsp;·&nbsp; STREAMING + STUDY &nbsp;·&nbsp; UPDATED ON
            TELEGRAM
          </p>
        </motion.section>

        {/* Featured OTT Platforms */}
        <section id="gb-stream-platforms" className="scroll-mt-20 pt-2">
          <div className="flex items-center gap-2 text-[11px] font-extrabold uppercase tracking-[0.18em] text-red-400">
            <LayoutGrid size={13} />
            <span>FEATURED</span>
          </div>
          <h2 className="mt-2 text-3xl font-black tracking-tight text-white sm:text-4xl">
            {totalDestinations === 1
              ? 'One world. One hub.'
              : `${totalDestinations} worlds. One hub.`}
          </h2>

          <div className="mt-7 space-y-5">
            {visibleStreamApps.map((item, idx) => {
              const indexLabel = String(idx + 1).padStart(2, '0');
              const cleanUrl = normalizeExternalUrl(item.platform_url);
              const categoryLabel = (item.category || 'STREAMING').trim().toUpperCase();
              const descriptionText =
                item.description?.trim() ||
                `Stream ${item.name} shows, movies, and entertainment directly in one hub.`;

              return (
                <motion.article
                  key={item.id}
                  onPointerMove={handleSpotlightMove}
                  initial={{ opacity: 0, y: 20, scale: 0.98 }}
                  whileInView={{ opacity: 1, y: 0, scale: 1 }}
                  viewport={{ once: true, amount: 0.15 }}
                  whileHover={{ y: -4 }}
                  transition={{ duration: 0.35, delay: Math.min(idx * 0.04, 0.2), ease: [0.16, 1, 0.3, 1] }}
                  className="gb-shimmer-sweep-hover gb-spotlight-card gb-spotlight-red group relative overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-br from-[#121319] via-[#0d0e12] to-[#08090c] p-6 shadow-[0_14px_38px_rgba(0,0,0,0.6)] transition-all duration-200 hover:border-red-500/45 hover:shadow-[0_18px_46px_rgba(220,38,38,0.2)]"
                >
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute top-0 left-8 right-8 h-px bg-gradient-to-r from-transparent via-white/20 to-transparent group-hover:via-red-400/65 transition-colors duration-300"
                  />
                  <div
                    className="pointer-events-none absolute inset-0 opacity-75 group-hover:opacity-100 transition-opacity duration-300"
                    style={{
                      background: `
                        radial-gradient(circle at 88% 12%, rgba(220, 38, 38, 0.18) 0%, transparent 48%),
                        radial-gradient(circle at 18% 100%, rgba(220, 38, 38, 0.1) 0%, transparent 55%)
                      `,
                    }}
                  />

                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute top-4 right-5 font-mono text-4xl font-black tracking-tighter text-white/[0.06] transition-all duration-300 group-hover:text-red-500/20 group-hover:scale-110 select-none"
                  >
                    {indexLabel}
                  </span>

                  <div className="relative z-10 flex flex-col">
                    <div className="mx-auto my-3 flex h-16 w-16 items-center justify-center overflow-hidden rounded-2xl border border-white/15 bg-black shadow-lg transition-all duration-300 group-hover:-translate-y-1 group-hover:scale-110 group-hover:border-red-500/45 group-hover:shadow-[0_0_24px_rgba(239,68,68,0.28)]">
                      <SafeAppLogo
                        src={item.icon_url}
                        alt={`${item.name} Icon`}
                        name={item.name}
                        className="h-full w-full object-cover"
                      />
                    </div>

                    <div className="mt-4">
                      <span className="inline-block rounded-md border border-red-500/35 bg-red-500/10 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-[0.12em] text-red-400">
                        {categoryLabel}
                      </span>

                      <h3 className="mt-3 text-xl font-bold tracking-tight text-white group-hover:text-red-100 transition-colors">
                        {item.name}
                      </h3>

                      <p className="mt-1.5 text-sm leading-relaxed text-zinc-400">
                        {descriptionText}
                      </p>

                      {cleanUrl ? (
                        <a
                          href={cleanUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-5 inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#dc2626] to-[#e11d48] px-5 py-2.5 text-sm font-bold text-white shadow-[0_8px_22px_rgba(220,38,38,0.34)] transition-all hover:from-[#ef4444] hover:to-[#f43f5e] hover:shadow-[0_10px_28px_rgba(239,68,68,0.45)] active:scale-[0.97]"
                        >
                          <span>Open Platform</span>
                          <ArrowUpRight size={16} className="transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                        </a>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setMaintenanceApp(mapStreamToMaintenanceApp(item))}
                          className="mt-5 inline-flex cursor-pointer items-center gap-2 rounded-xl bg-gradient-to-r from-[#dc2626] to-[#e11d48] px-5 py-2.5 text-sm font-bold text-white shadow-[0_8px_22px_rgba(220,38,38,0.34)] transition-all hover:from-[#ef4444] hover:to-[#f43f5e] active:scale-[0.97]"
                        >
                          <span>Open Platform</span>
                          <ArrowUpRight size={16} className="transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </motion.article>
              );
            })}

            {visibleStreamApps.length === 0 && (
              <div className="rounded-2xl border border-dashed border-white/15 bg-[#0d0e12]/80 p-6 text-center">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-red-500/30 bg-red-600/15 text-red-400">
                  <Tv size={22} />
                </div>
                <h3 className="mt-3 text-base font-bold text-white">
                  Streaming platforms jald aayenge
                </h3>
                <p className="mt-1 text-xs text-zinc-400">
                  Admin panel se OTT platforms add hote hi yahan sabhi users ko live dikhne
                  lagenge.
                </p>
              </div>
            )}

            {/* Final Study Hub Destination Card */}
            <motion.article
              onPointerMove={handleSpotlightMove}
              initial={{ opacity: 0, y: 20, scale: 0.98 }}
              whileInView={{ opacity: 1, y: 0, scale: 1 }}
              viewport={{ once: true, amount: 0.15 }}
              whileHover={{ y: -4 }}
              transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
              className="gb-shimmer-sweep-hover gb-spotlight-card gb-spotlight-red group relative overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-br from-[#121319] via-[#0d0e12] to-[#08090c] p-6 shadow-[0_14px_38px_rgba(0,0,0,0.6)] transition-all duration-200 hover:border-red-500/45 hover:shadow-[0_18px_46px_rgba(220,38,38,0.2)]"
            >
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-0 left-8 right-8 h-px bg-gradient-to-r from-transparent via-white/20 to-transparent group-hover:via-red-400/65 transition-colors duration-300"
              />
              <div
                className="pointer-events-none absolute inset-0"
                style={{
                  background: `
                    radial-gradient(circle at 88% 12%, rgba(220, 38, 38, 0.18) 0%, transparent 48%),
                    radial-gradient(circle at 18% 100%, rgba(220, 38, 38, 0.1) 0%, transparent 55%)
                  `,
                }}
              />

              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-4 right-5 font-mono text-4xl font-black tracking-tighter text-white/[0.06] transition-all duration-300 group-hover:text-red-500/20 group-hover:scale-110 select-none"
              >
                {studyHubIndex}
              </span>

              <div className="relative z-10 flex flex-col">
                <div className="mx-auto my-3 flex h-16 w-16 items-center justify-center overflow-hidden rounded-2xl border border-white/15 bg-black shadow-lg transition-all duration-300 group-hover:-translate-y-1 group-hover:scale-110 group-hover:border-red-500/45">
                  <img
                    src={GB_EMBLEM_URL}
                    alt="GB STUDY"
                    className="h-full w-full object-cover"
                  />
                </div>

                <div className="mt-4">
                  <span className="inline-block rounded-md border border-red-500/35 bg-red-500/10 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-[0.12em] text-red-400">
                    STUDY &amp; EDUCATION
                  </span>

                  <h3 className="mt-3 text-xl font-bold tracking-tight text-white">
                    Study Hub
                  </h3>

                  <p className="mt-1.5 text-sm leading-relaxed text-zinc-400">
                    Access educational platforms and study resources through GB STUDY.
                  </p>

                  <Link
                    to="/"
                    className="mt-5 inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#dc2626] to-[#e11d48] px-5 py-2.5 text-sm font-bold text-white shadow-[0_8px_22px_rgba(220,38,38,0.34)] transition-all hover:from-[#ef4444] hover:to-[#f43f5e] active:scale-[0.97]"
                  >
                    <span>Open Study Hub</span>
                    <ArrowUpRight size={16} className="transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                  </Link>
                </div>
              </div>
            </motion.article>
          </div>
        </section>

        {/* Community Banner */}
        <motion.section
          initial={{ opacity: 0, y: 18 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.15 }}
          transition={{ duration: 0.4 }}
          className="mt-12"
        >
          <div
            onPointerMove={handleSpotlightMove}
            className="gb-spotlight-card gb-spotlight-red relative overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-br from-[#121319] via-[#0d0e12] to-[#08090c] p-6 shadow-[0_14px_38px_rgba(0,0,0,0.55)]"
          >
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-0 left-8 right-8 h-px bg-gradient-to-r from-transparent via-red-400/50 to-transparent"
            />
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  'radial-gradient(circle at 0% 0%, rgba(220, 38, 38, 0.18) 0%, transparent 52%)',
              }}
            />
            <div className="relative z-10">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-red-500/40 bg-red-600/15 text-red-400 shadow-[0_0_16px_rgba(220,38,38,0.22)]">
                  <Send size={17} />
                </div>
                <h2 className="text-lg font-bold leading-snug text-white">
                  Stay Connected with GB STREAM
                </h2>
              </div>

              <p className="mt-3 text-sm leading-relaxed text-zinc-400">
                Join our official Telegram channel to receive the latest website updates, new
                platform announcements, maintenance notices, important changes, and other
                announcements.
              </p>

              <div className="mt-5 flex flex-col gap-3 sm:flex-row">
                <a
                  href={telegramUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="gb-shimmer-sweep inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#dc2626] to-[#e11d48] px-5 py-3 text-sm font-bold text-white shadow-[0_8px_22px_rgba(220,38,38,0.34)] transition hover:from-[#ef4444] hover:to-[#f43f5e]"
                >
                  <Send size={15} />
                  <span>Join Telegram for Updates</span>
                </a>

                <a
                  href={backupUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center rounded-xl border border-white/15 bg-white/[0.04] px-5 py-3 text-sm font-semibold text-zinc-200 transition hover:border-white/30 hover:bg-white/[0.08] hover:text-white"
                >
                  Backup Channel
                </a>
              </div>

              <p className="mt-4 font-mono text-[10px] uppercase tracking-[0.18em] text-zinc-500">
                PRIMARY CHANNEL &nbsp;·&nbsp; BACKUP CHANNEL ALSO AVAILABLE
              </p>
            </div>
          </div>
        </motion.section>

        {/* Footer */}
        <footer className="mt-12 border-t border-white/[0.07] pt-8">
          <div className="flex flex-col gap-4">
            <div className="text-base font-black tracking-tight text-white">
              GB <span className="text-red-500">STREAM</span>
            </div>

            <div className="flex flex-wrap items-center gap-5 text-sm text-zinc-400">
              <button
                type="button"
                onClick={scrollToPlatforms}
                className="cursor-pointer bg-transparent p-0 text-sm text-zinc-400 transition hover:text-white"
              >
                Platforms
              </button>
              <a
                href={telegramUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-sm text-zinc-400 transition hover:text-white"
              >
                <Send size={13} />
                <span>Latest Updates</span>
              </a>
            </div>

            <div>
              <span className="inline-flex items-center rounded-xl border border-white/10 bg-white/[0.04] px-3.5 py-2 text-xs text-zinc-400">
                Powered by <strong className="ml-1 font-bold text-white">GB STUDY</strong>
              </span>
            </div>

            <p className="text-xs leading-relaxed text-zinc-500">
              GB STREAM is an independent platform hub. It is not affiliated with, endorsed by, or
              officially associated with any third-party OTT platform or brand. All platform names,
              logos, and trademarks are the property of their respective owners and are used solely
              to identify the respective platforms.
            </p>

            <p className="text-xs text-zinc-600">© 2026 GB STUDY. All rights reserved.</p>
          </div>
        </footer>
      </main>

      <PlatformMaintenanceModal
        app={maintenanceApp}
        onClose={() => setMaintenanceApp(null)}
      />
    </div>
  );
}
