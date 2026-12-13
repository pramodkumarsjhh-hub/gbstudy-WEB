import { useEffect } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Clock3, X } from 'lucide-react';
import type { AppItem } from '../lib/types';
import { SafeAppLogo } from './BrandLogo';

export function PlatformMaintenanceModal({
  app,
  onClose,
  mode = 'upcoming',
}: {
  app: AppItem | null;
  onClose: () => void;
  mode?: 'upcoming' | 'maintenance';
}) {
  useEffect(() => {
    if (!app) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [app, onClose]);

  const cleanName = app?.name?.trim() || 'Platform';
  const isMaintenance = mode === 'maintenance';

  return (
    <AnimatePresence>
      {app && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          onClick={onClose}
          className="fixed inset-0 z-[130] flex items-center justify-center bg-black/80 p-4 backdrop-blur-md"
          role="dialog"
          aria-modal="true"
          aria-labelledby="upcoming-modal-title"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: 14 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 10 }}
            transition={{ duration: 0.22 }}
            onClick={(e) => e.stopPropagation()}
            className="relative w-full max-w-[390px] overflow-hidden rounded-[26px] border border-amber-400/35 bg-[#0a0c10] px-6 pt-8 pb-6 text-center text-white shadow-[0_24px_70px_rgba(0,0,0,0.92),0_0_44px_rgba(245,158,11,0.16)]"
          >
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  'radial-gradient(circle at 50% -10%, rgba(251, 191, 36, 0.22) 0%, rgba(16, 185, 129, 0.08) 44%, transparent 74%)',
              }}
            />

            <button
              type="button"
              onClick={onClose}
              aria-label="Close popup"
              className="absolute top-4 right-4 z-20 flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-white/15 bg-white/[0.06] text-zinc-300 transition hover:bg-white/15 hover:text-white"
            >
              <X size={16} strokeWidth={2} />
            </button>

            <div className="relative z-10 flex flex-col items-center">
              <div
                style={{
                  background: isMaintenance
                    ? 'linear-gradient(145deg, #2563eb 0%, #172554 55%, #1d4ed8 100%)'
                    : 'linear-gradient(145deg, #f59e0b 0%, #10b981 55%, #fbbf24 100%)',
                  boxShadow: '0 4px 16px rgba(0, 0, 0, 0.65)',
                }}
                className="flex h-20 w-20 items-center justify-center rounded-[20px] p-[2px]"
              >
                <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-[18px] bg-[#0b0c10]">
                  <SafeAppLogo
                    src={app.logo_url}
                    alt={`${cleanName} Icon`}
                    name={cleanName}
                  />
                </div>
              </div>

              <span className="mt-4 inline-flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-[0.1em] text-amber-300">
                <Clock3 size={12} className="shrink-0" />
                <span>{isMaintenance ? 'Maintenance' : 'Upcoming Platform'}</span>
              </span>

              <h2
                id="upcoming-modal-title"
                className="mt-2 text-[22px] font-black leading-snug tracking-tight text-white sm:text-[24px]"
              >
                {isMaintenance
                  ? `${cleanName} is under maintenance`
                  : `${cleanName} — Coming Soon`}
              </h2>

              <p className="mt-2.5 text-[13.5px] font-medium leading-relaxed text-zinc-300">
                {isMaintenance
                  ? 'We will fix it as soon as possible.'
                  : 'Yeh platform abhi upcoming hai. Launch hote hi live platforms me dikhne lagega.'}
              </p>

              <p className="mt-4 text-[12px] font-semibold text-zinc-400">
                {isMaintenance
                  ? 'Scheduled Maintenance · Server Upgrade'
                  : 'Coming Soon · Launching Shortly on GB STUDY'}
              </p>

              <button
                type="button"
                onClick={onClose}
                className="mt-6 flex w-full cursor-pointer items-center justify-center rounded-2xl bg-gradient-to-r from-amber-400 via-yellow-400 to-emerald-400 px-5 py-3.5 text-[15px] font-black text-black shadow-[0_8px_28px_rgba(245,158,11,0.3)] transition hover:brightness-110 active:scale-[0.98]"
              >
                {isMaintenance ? 'Understood' : 'Got It'}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
