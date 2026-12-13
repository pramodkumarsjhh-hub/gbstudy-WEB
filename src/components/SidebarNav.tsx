import { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Check,
  CheckCircle2,
  Clock3,
  Copy,
  Download,
  Home,
  Menu,
  MoreVertical,
  Share2,
  Smartphone,
  UserCheck,
  X,
} from 'lucide-react';
import { Link, useLocation } from '../lib/router';
import { api } from '../lib/api';
import { getDirectAppUrl, shouldOpenDirectlyInNewTab } from '../lib/appOpen';
import { resolveCoverStyle } from '../lib/coverColors';
import { normalizeExternalUrl } from '../lib/storage';
import { usePWAInstall } from '../hooks/usePWAInstall';
import type { AppItem, SocialLinksMap } from '../lib/types';
import { GB_EMBLEM_URL, SafeAppLogo } from './BrandLogo';
import { PlatformMaintenanceModal } from './PlatformMaintenanceModal';
import { useSecretAdminTrigger } from './SecretAdminBrand';
import { GbStreamIcon, TelegramIcon } from './SocialIcons';
import { handleSpotlightMove } from '../lib/spotlight';

export function SidebarNav({
  apps,
  socialLinks,
  onOpenMaintenance,
  hideFloatingButtons = false,
  externalOpen,
  onExternalOpenChange,
}: {
  apps: AppItem[];
  socialLinks: SocialLinksMap;
  onOpenMaintenance?: (app: AppItem) => void;
  hideFloatingButtons?: boolean;
  externalOpen?: boolean;
  onExternalOpenChange?: (open: boolean) => void;
}) {
  const [internalDrawerOpen, setInternalDrawerOpen] = useState(false);
  const drawerOpen = externalOpen !== undefined ? externalOpen : internalDrawerOpen;
  const setDrawerOpen = (next: boolean) => {
    if (onExternalOpenChange) {
      onExternalOpenChange(next);
    } else {
      setInternalDrawerOpen(next);
    }
  };
  const [installGuideOpen, setInstallGuideOpen] = useState(false);
  const [localMaintenanceApp, setLocalMaintenanceApp] = useState<AppItem | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const { pathname } = useLocation();
  const { triggerTap } = useSecretAdminTrigger();
  const { isInstallable, isInstalled, isIOS, isInAppBrowser, install } = usePWAInstall();
  const apkHref = normalizeExternalUrl(socialLinks.apk);

  async function handleInstallClick() {
    if (isInstallable) {
      const accepted = await install();
      if (accepted) {
        setDrawerOpen(false);
        return;
      }
    }
    setDrawerOpen(false);
    setInstallGuideOpen(true);
  }

  async function handleCopyAppLink() {
    try {
      await navigator.clipboard.writeText(window.location.origin);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2000);
    } catch {
      // ignore clipboard restriction
    }
  }

  const activeApps = apps.filter((a) => a.is_active);
  const liveSidebarApps = activeApps.filter((a) => Boolean(getDirectAppUrl(a)));
  const upcomingSidebarApps = activeApps.filter((a) => !getDirectAppUrl(a));
  const navRoutes = [
    { label: 'Home', path: '/', icon: Home },
    { label: 'GB STREAM', path: '/gb-stream', icon: GbStreamIcon },
    { label: 'Coming Soon', path: '/soon', icon: Clock3 },
    { label: 'Owner', path: '/owner', icon: UserCheck },
  ];

  return (
    <>
      {!hideFloatingButtons && (
        <>
          <div className="fixed top-4 left-4 z-[50]">
            <motion.button
              type="button"
              whileHover={{ scale: 1.07 }}
              whileTap={{ scale: 0.94 }}
              onClick={() => setDrawerOpen(true)}
              aria-label="Open Navigation Menu"
              className="p-3 bg-[#090d11]/90 backdrop-blur-xl border border-emerald-500/30 rounded-xl text-emerald-400 hover:bg-emerald-500/15 hover:border-emerald-400/60 shadow-[0_8px_26px_rgba(0,0,0,0.6),0_0_16px_rgba(16,185,129,0.12)] transition-all cursor-pointer"
            >
              <Menu size={24} />
            </motion.button>
          </div>

          <div className="fixed top-4 right-4 z-[50]">
            <motion.div whileHover={{ scale: 1.06, y: -1 }} whileTap={{ scale: 0.95 }}>
              <a
                href="https://t.me/sarvottamji"
                target="_blank"
                rel="noopener noreferrer"
                onPointerMove={handleSpotlightMove}
                aria-label="GB OWNER Telegram"
                title="GB OWNER — Telegram"
                className="gb-shimmer-sweep gb-spotlight-card gb-spotlight-sky relative inline-flex items-center gap-2 min-h-[44px] px-3.5 py-2.5 bg-[#090e16]/90 backdrop-blur-xl border border-[#2AABEE]/40 rounded-xl text-[#38BDF8] hover:bg-[#2AABEE]/15 hover:border-[#2AABEE]/70 shadow-[0_8px_26px_rgba(0,0,0,0.6),0_0_16px_rgba(42,171,238,0.16)] transition-all text-xs font-bold tracking-wider"
              >
                <TelegramIcon className="w-4 h-4 shrink-0 relative z-10" />
                <span className="relative z-10">GB OWNER</span>
                <span
                  aria-hidden="true"
                  className="relative z-10 inline-flex h-2 w-2 rounded-full bg-[#38BDF8] shadow-[0_0_8px_#38BDF8]"
                />
              </a>
            </motion.div>
          </div>
        </>
      )}

      <AnimatePresence>
        {drawerOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.22 }}
              onClick={() => setDrawerOpen(false)}
              className="fixed inset-0 bg-black/70 backdrop-blur-sm z-[60]"
              style={{ willChange: 'opacity' }}
            />
            <motion.aside
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ type: 'spring', damping: 26, stiffness: 310 }}
              className="fixed top-0 left-0 bottom-0 w-full max-w-[300px] bg-gradient-to-b from-[#0b1014] via-[#090c10] to-[#060709] border-r border-emerald-500/20 z-[70] shadow-[24px_0_70px_rgba(0,0,0,0.88)] flex flex-col"
              style={{ willChange: 'transform' }}
              aria-label="Sidebar Navigation"
            >
              <div className="relative p-6 flex items-center justify-between border-b border-white/[0.07]">
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-0 left-4 right-4 h-px bg-gradient-to-r from-transparent via-emerald-400/50 to-transparent"
                />
                <button
                  type="button"
                  onClick={triggerTap}
                  className="flex items-center gap-3 cursor-pointer bg-transparent border-0 p-0 text-left group"
                  aria-label="GB STUDY"
                >
                  <div className="relative w-11 h-11 rounded-xl border border-emerald-400/30 bg-zinc-950 overflow-hidden flex items-center justify-center shrink-0 shadow-[0_0_16px_rgba(16,185,129,0.2)] transition-transform group-hover:scale-105">
                    <img
                      src={GB_EMBLEM_URL}
                      alt="GB STUDY"
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <span className="font-display font-black text-2xl text-white tracking-tight">
                    GB <span className="text-emerald-400">STUDY</span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setDrawerOpen(false)}
                  aria-label="Close Menu"
                  className="p-2 rounded-full bg-white/5 hover:bg-white/10 text-zinc-400 hover:text-white transition-all hover:rotate-90 active:scale-90 cursor-pointer"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto py-6 space-y-2 px-4 custom-scrollbar">
                {navRoutes.map((route, idx) => {
                  const isActive = pathname === route.path;
                  const Icon = route.icon;
                  return (
                    <motion.div
                      key={route.path}
                      initial={{ opacity: 0, x: -12 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ duration: 0.22, delay: idx * 0.035 }}
                      className="flex flex-col gap-2"
                    >
                      <Link
                        to={route.path}
                        onClick={() => setDrawerOpen(false)}
                        className="block"
                      >
                        <div
                          className={`group relative flex items-center gap-4 px-4 py-3.5 rounded-xl border transition-all duration-200 font-bold text-[0.95rem] ${
                            isActive
                              ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-300 shadow-[0_0_20px_rgba(16,185,129,0.12)]'
                              : 'bg-transparent border-transparent text-zinc-400 hover:bg-white/[0.06] hover:text-white hover:translate-x-1'
                          }`}
                        >
                          {isActive && (
                            <motion.span
                              layoutId="sidebarActiveRouteRail"
                              transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                              aria-hidden="true"
                              className="absolute left-0 top-2.5 bottom-2.5 w-1 rounded-r-full bg-emerald-400 shadow-[0_0_10px_#34d399]"
                            />
                          )}
                          <Icon
                            size={22}
                            className={
                              isActive
                                ? 'text-emerald-400'
                                : 'text-zinc-500 group-hover:text-emerald-300 transition-colors'
                            }
                          />
                          <span className="pointer-events-none">{route.label}</span>
                        </div>
                      </Link>
                      <div className="w-[70%] ml-[68px] h-[1px] bg-gradient-to-r from-zinc-800 via-zinc-800/40 to-transparent" />
                    </motion.div>
                  );
                })}

                {liveSidebarApps.map((app, index) => {
                  const path = `/app/${encodeURIComponent(app.id)}`;
                  const isActive = pathname === path;
                  const cover = resolveCoverStyle(app.ring_color, index);
                  const anyAppUrl = getDirectAppUrl(app);
                  const directUrl = shouldOpenDirectlyInNewTab(app) ? anyAppUrl : null;
                  const rowInner = (
                    <div
                      className={`group flex items-center gap-4 px-4 py-3.5 rounded-xl border transition-all duration-200 font-bold text-[0.95rem] ${
                        isActive
                          ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400 shadow-[0_0_15px_rgba(16,185,129,0.08)]'
                          : 'bg-transparent border-transparent text-zinc-400 hover:bg-white/[0.06] hover:text-white hover:translate-x-1'
                      }`}
                    >
                      <div
                        style={{ background: cover.background }}
                        className={`relative w-9 h-9 rounded-[11px] p-[3px] flex-shrink-0 transition-all duration-300 ${
                          isActive
                            ? 'shadow-[0_0_10px_rgba(16,185,129,0.4)]'
                            : 'opacity-90 group-hover:opacity-100 group-hover:scale-105'
                        }`}
                      >
                        <div className="relative z-10 w-full h-full bg-black rounded-[8px] overflow-hidden flex items-center justify-center">
                          <SafeAppLogo
                            src={app.logo_url}
                            alt={app.name}
                            name={app.name}
                            className="w-full h-full bg-black object-cover"
                          />
                        </div>
                      </div>
                      <span className="pointer-events-none truncate">{app.name}</span>
                    </div>
                  );

                  return (
                    <div key={app.id} className="flex flex-col gap-2">
                      {directUrl ? (
                        <a
                          href={directUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => {
                            setDrawerOpen(false);
                            void api.assignAppLink(app.id).catch(() => undefined);
                          }}
                          className="block"
                        >
                          {rowInner}
                        </a>
                      ) : (
                        <Link
                          to={path}
                          onClick={() => setDrawerOpen(false)}
                          className="block"
                        >
                          {rowInner}
                        </Link>
                      )}
                      {index !== liveSidebarApps.length - 1 && (
                        <div className="w-[70%] ml-[68px] h-[1px] bg-gradient-to-r from-zinc-800 via-zinc-800/40 to-transparent" />
                      )}
                    </div>
                  );
                })}

                {upcomingSidebarApps.length > 0 && (
                  <div className="pt-3 space-y-2">
                    <div className="px-4 pt-1 text-[11px] font-bold tracking-wide text-amber-300/85 flex items-center gap-1.5">
                      <Clock3 size={12} className="shrink-0" />
                      <span>Upcoming Platforms</span>
                    </div>
                    {upcomingSidebarApps.map((app, index) => {
                      const cover = resolveCoverStyle(
                        app.ring_color,
                        liveSidebarApps.length + index,
                      );
                      return (
                        <div key={app.id} className="flex flex-col gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setDrawerOpen(false);
                              if (onOpenMaintenance) {
                                onOpenMaintenance(app);
                              } else {
                                setLocalMaintenanceApp(app);
                              }
                            }}
                            className="block w-full text-left cursor-pointer border-0 bg-transparent p-0"
                          >
                            <div className="group flex items-center gap-4 px-4 py-3.5 rounded-xl border bg-transparent border-transparent text-zinc-400 hover:bg-white/[0.06] hover:text-white hover:translate-x-1 transition-all duration-200 font-bold text-[0.95rem]">
                              <div
                                style={{ background: cover.background }}
                                className="relative w-9 h-9 rounded-[11px] p-[3px] flex-shrink-0 transition-all duration-300 opacity-90 group-hover:opacity-100 group-hover:scale-105"
                              >
                                <div className="relative z-10 w-full h-full bg-black rounded-[8px] overflow-hidden flex items-center justify-center">
                                  <SafeAppLogo
                                    src={app.logo_url}
                                    alt={app.name}
                                    name={app.name}
                                    className="w-full h-full bg-black object-cover"
                                  />
                                </div>
                              </div>
                              <span className="pointer-events-none flex-1 truncate">{app.name}</span>
                              <span className="text-[11px] font-semibold text-amber-300/85 shrink-0">
                                Soon
                              </span>
                            </div>
                          </button>
                          {index !== upcomingSidebarApps.length - 1 && (
                            <div className="w-[70%] ml-[68px] h-[1px] bg-gradient-to-r from-zinc-800 via-zinc-800/40 to-transparent" />
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="mt-auto p-5 border-t border-white/5 bg-[#111]">
                <div className="flex items-center justify-between gap-2.5 bg-[#0a0a0a] border border-emerald-500/20 p-3 rounded-2xl">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 flex-shrink-0 rounded-full flex items-center justify-center bg-emerald-500/15 border border-emerald-500/30 text-emerald-400">
                      {isInstalled && !apkHref ? <CheckCircle2 size={20} /> : <Smartphone size={19} />}
                    </div>
                    <div className="min-w-0">
                      <div className="text-[0.65rem] font-black tracking-wider uppercase text-emerald-400 leading-tight">
                        INSTALL GB STUDY APP
                      </div>
                      <div className="text-zinc-200 font-bold text-xs mt-0.5 truncate">
                        {apkHref
                          ? 'Direct APK Download'
                          : isInstalled
                            ? 'App Installed'
                            : 'Phone App Install'}
                      </div>
                    </div>
                  </div>
                  {apkHref ? (
                    <a
                      href={apkHref}
                      download="GB-STUDY.apk"
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setDrawerOpen(false)}
                      className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-500 text-black hover:bg-emerald-400 rounded-lg text-xs font-extrabold transition-all shadow-[0_0_12px_rgba(16,185,129,0.25)]"
                    >
                      <Download size={13} strokeWidth={2.5} />
                      <span>APK</span>
                    </a>
                  ) : isInstalled ? (
                    <span className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 bg-emerald-500/10 text-emerald-400 border border-emerald-500/25 rounded-lg text-[11px] font-bold">
                      <Check size={13} />
                      <span>Active</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleInstallClick()}
                      className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-500 text-black hover:bg-emerald-400 rounded-lg text-xs font-extrabold transition-all cursor-pointer shadow-[0_0_12px_rgba(16,185,129,0.25)]"
                    >
                      <Download size={13} strokeWidth={2.5} />
                      <span>Install</span>
                    </button>
                  )}
                </div>
              </div>
            </motion.aside>
          </>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {installGuideOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
            onClick={() => setInstallGuideOpen(false)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.94, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.94, y: 12 }}
              transition={{ duration: 0.18 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-3xl bg-[#0a0f0d] border border-emerald-500/30 p-5 shadow-[0_20px_60px_rgba(0,0,0,0.85)] text-white"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="relative w-12 h-12 rounded-2xl border border-white/10 bg-zinc-950 overflow-hidden shrink-0">
                    <img
                      src="/pwa-192x192.png"
                      alt="GB STUDY App"
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div>
                    <h3 className="text-base font-black tracking-tight text-white">
                      INSTALL GB STUDY APP
                    </h3>
                    <p className="text-xs text-emerald-400 font-semibold">
                      Direct Mobile App (WebAPK)
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setInstallGuideOpen(false)}
                  aria-label="Close install guide"
                  className="p-1.5 rounded-full bg-white/5 hover:bg-white/10 text-zinc-400 hover:text-white cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>

              <div className="mt-4 space-y-2.5 text-xs text-zinc-300">
                {isIOS ? (
                  <>
                    <div className="flex items-start gap-2.5 rounded-2xl bg-white/5 border border-white/10 p-3">
                      <Share2 size={16} className="text-emerald-400 shrink-0 mt-0.5" />
                      <p>
                        <strong className="text-white">Step 1:</strong> Safari me neeche{' '}
                        <strong className="text-emerald-400">Share</strong> button dabao.
                      </p>
                    </div>
                    <div className="flex items-start gap-2.5 rounded-2xl bg-white/5 border border-white/10 p-3">
                      <Smartphone size={16} className="text-emerald-400 shrink-0 mt-0.5" />
                      <p>
                        <strong className="text-white">Step 2:</strong> Neeche scroll karke{' '}
                        <strong className="text-emerald-400">Add to Home Screen</strong> dabao —
                        GB STUDY app install ho jayega.
                      </p>
                    </div>
                  </>
                ) : isInAppBrowser ? (
                  <>
                    <div className="flex items-start gap-2.5 rounded-2xl bg-white/5 border border-white/10 p-3">
                      <MoreVertical size={16} className="text-emerald-400 shrink-0 mt-0.5" />
                      <p>
                        <strong className="text-white">Step 1:</strong> Upar{' '}
                        <strong className="text-emerald-400">⋮ Menu</strong> dabao aur{' '}
                        <strong className="text-emerald-400">Open in Chrome</strong> select karo.
                      </p>
                    </div>
                    <div className="flex items-start gap-2.5 rounded-2xl bg-white/5 border border-white/10 p-3">
                      <Download size={16} className="text-emerald-400 shrink-0 mt-0.5" />
                      <p>
                        <strong className="text-white">Step 2:</strong> Chrome me{' '}
                        <strong className="text-emerald-400">Install</strong> dabate hi GB STUDY
                        phone me app ki tarah download/install ho jayega.
                      </p>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex items-start gap-2.5 rounded-2xl bg-white/5 border border-white/10 p-3">
                      <MoreVertical size={16} className="text-emerald-400 shrink-0 mt-0.5" />
                      <p>
                        <strong className="text-white">Step 1:</strong> Chrome browser me upar right
                        corner par <strong className="text-emerald-400">⋮ Menu</strong> dabao.
                      </p>
                    </div>
                    <div className="flex items-start gap-2.5 rounded-2xl bg-white/5 border border-white/10 p-3">
                      <Download size={16} className="text-emerald-400 shrink-0 mt-0.5" />
                      <p>
                        <strong className="text-white">Step 2:</strong>{' '}
                        <strong className="text-emerald-400">Install app</strong> ya{' '}
                        <strong className="text-emerald-400">Add to Home screen</strong> par tap
                        karo — phone me full app install ho jayega.
                      </p>
                    </div>
                  </>
                )}
              </div>

              <div className="mt-4 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyAppLink()}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/10 py-2.5 text-xs font-bold text-zinc-100 transition cursor-pointer"
                >
                  {copiedUrl ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
                  <span>{copiedUrl ? 'Link Copied' : 'Copy Chrome Link'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setInstallGuideOpen(false)}
                  className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black text-xs font-extrabold transition cursor-pointer"
                >
                  OK
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
      <PlatformMaintenanceModal
        app={localMaintenanceApp}
        onClose={() => setLocalMaintenanceApp(null)}
      />
    </>
  );
}
