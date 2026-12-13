import { useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { Clock3 } from 'lucide-react';
import type { PublicBootstrapResponse } from '../lib/api';
import { api, isCatalogDirty, subscribeLiveUpdates } from '../lib/api';
import type { AppItem, SocialLinksMap } from '../lib/types';
import { SafeAppLogo } from '../components/BrandLogo';
import { SidebarNav } from '../components/SidebarNav';
import { PlatformMaintenanceModal } from '../components/PlatformMaintenanceModal';
import { getDirectAppUrl } from '../lib/appOpen';
import { resolveCoverStyle } from '../lib/coverColors';
import { handleSpotlightMove } from '../lib/spotlight';

export function SoonPage({ initialData }: { initialData: PublicBootstrapResponse | null }) {
  const [apps, setApps] = useState<AppItem[]>(initialData?.apps ?? []);
  const [socialLinks, setSocialLinks] = useState<SocialLinksMap>(initialData?.socialLinks ?? {});
  const [selectedUpcomingApp, setSelectedUpcomingApp] = useState<AppItem | null>(null);

  useEffect(() => {
    document.title = 'Coming Soon Apps — GB STUDY';
  }, []);

  useEffect(() => {
    if (!initialData) return;
    setApps(initialData.apps);
    setSocialLinks(initialData.socialLinks);
  }, [initialData]);

  useEffect(() => {
    let active = true;
    const sync = (forceFresh = false) => {
      api
        .getBootstrap(forceFresh)
        .then((res) => {
          if (!active) return;
          setApps(res.apps);
          setSocialLinks(res.socialLinks);
        })
        .catch(() => undefined);
    };
    sync(isCatalogDirty());
    const unsubscribe = subscribeLiveUpdates(() => sync(true));
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const upcomingApps = useMemo(
    () => apps.filter((app) => !app.is_active || !getDirectAppUrl(app)),
    [apps],
  );

  return (
    <div className="relative min-h-screen bg-black font-sans text-white overflow-x-hidden selection:bg-amber-500/30">
      <SidebarNav
        apps={apps}
        socialLinks={socialLinks}
        onOpenMaintenance={(app) => setSelectedUpcomingApp(app)}
      />

      <main className="relative w-full bg-[#040607] font-sans text-white overflow-hidden selection:bg-amber-500/30 min-h-screen flex flex-col justify-center">
        {/* Atmospheric backdrop */}
        <div className="absolute inset-0 z-0 pointer-events-none overflow-hidden">
          <div className="absolute inset-0 gb-subtle-grid opacity-80" />
          <div
            className="gb-aurora-orb-1 absolute -top-24 -left-24 h-[400px] w-[400px] rounded-full blur-[95px]"
            style={{
              background:
                'radial-gradient(circle, rgba(245, 158, 11, 0.2) 0%, rgba(16, 185, 129, 0.08) 55%, transparent 75%)',
            }}
          />
          <div
            className="gb-aurora-orb-2 absolute -bottom-28 -right-24 h-[400px] w-[400px] rounded-full blur-[100px]"
            style={{
              background:
                'radial-gradient(circle, rgba(16, 185, 129, 0.22) 0%, transparent 70%)',
            }}
          />
          <span
            aria-hidden="true"
            className="gb-meteor-streak top-[12%] left-[22%] w-32"
            style={{
              background:
                'linear-gradient(90deg, transparent 0%, rgba(251, 191, 36, 0.65) 75%, rgba(255, 255, 255, 0.85) 100%)',
              animationDelay: '0.8s',
            }}
          />
          <span
            aria-hidden="true"
            className="gb-meteor-streak top-[35%] left-[58%] w-28"
            style={{
              background:
                'linear-gradient(90deg, transparent 0%, rgba(52, 211, 153, 0.55) 75%, rgba(255, 255, 255, 0.8) 100%)',
              animationDelay: '4.4s',
            }}
          />
        </div>

        <div className="relative z-10 flex flex-col items-center justify-center pt-16 md:pt-12 px-4 pb-16">
          <motion.header
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
            className="text-center mb-10 max-w-2xl flex flex-col items-center w-full"
          >
            <div className="inline-flex items-center gap-2 text-amber-300 text-xs font-extrabold uppercase tracking-[0.2em] mb-3">
              <Clock3 size={14} />
              <span>Upcoming Releases</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{upcomingApps.length} Platforms</span>
            </div>
            <h1 className="font-display text-4xl md:text-6xl font-black tracking-tight text-white">
              Upcoming{' '}
              <span className="gb-text-shimmer text-transparent bg-clip-text bg-gradient-to-r from-amber-300 via-yellow-200 to-emerald-300 drop-shadow-[0_0_20px_rgba(245,158,11,0.35)]">
                Platforms
              </span>
            </h1>
            <p className="mt-3 text-sm text-zinc-400">
              Naye study platforms jaldi hi GB STUDY par add kiye ja rahe hain.
            </p>
          </motion.header>

          {upcomingApps.length === 0 ? (
            <div className="rounded-3xl bg-zinc-900/50 backdrop-blur-xl border border-white/10 px-8 py-12 text-center max-w-md w-full">
              <Clock3 size={28} className="mx-auto mb-3 text-emerald-400" />
              <p className="text-sm font-bold text-zinc-200">Abhi koi upcoming app nahi hai.</p>
              <p className="mt-1 text-xs text-zinc-500">Saare apps abhi live aur active hain!</p>
            </div>
          ) : (
            <div className="flex flex-wrap justify-center gap-4 md:gap-6 w-full max-w-6xl mx-auto">
              {upcomingApps.map((app, idx) => {
                const cover = resolveCoverStyle(app.ring_color, idx);
                return (
                  <motion.article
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
                      onClick={() => setSelectedUpcomingApp(app)}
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
                            loading={idx < 8 ? 'eager' : 'lazy'}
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
                  </motion.article>
                );
              })}
            </div>
          )}
        </div>
      </main>

      <PlatformMaintenanceModal
        app={selectedUpcomingApp}
        onClose={() => setSelectedUpcomingApp(null)}
      />
    </div>
  );
}
