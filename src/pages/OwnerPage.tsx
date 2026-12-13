import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowUpRight, BadgeCheck, BellRing, Globe, ShieldCheck, Users, Zap } from 'lucide-react';
import type { PublicBootstrapResponse } from '../lib/api';
import { api, subscribeLiveUpdates } from '../lib/api';
import { normalizeExternalUrl } from '../lib/storage';
import type { AppItem, SocialLinksMap, SocialPlatform } from '../lib/types';
import { GB_EMBLEM_URL } from '../components/BrandLogo';
import { InstagramIcon, TelegramIcon, WhatsAppIcon, YouTubeIcon } from '../components/SocialIcons';
import { SidebarNav } from '../components/SidebarNav';
import { handleSpotlightMove } from '../lib/spotlight';

const SOCIAL_ITEMS: Array<{
  platform: SocialPlatform;
  label: string;
  fallbackHref: string;
  icon: typeof TelegramIcon;
  accent: string;
}> = [
  {
    platform: 'telegram',
    label: 'Telegram',
    fallbackHref: 'https://t.me/gbstudy',
    icon: TelegramIcon,
    accent: 'text-[#2AABEE] border-[#2AABEE]/30 bg-[#2AABEE]/10',
  },
  {
    platform: 'youtube',
    label: 'YouTube',
    fallbackHref: 'https://youtube.com/@gbstudy',
    icon: YouTubeIcon,
    accent: 'text-rose-400 border-rose-500/30 bg-rose-500/10',
  },
  {
    platform: 'whatsapp',
    label: 'WhatsApp',
    fallbackHref: 'https://whatsapp.com/',
    icon: WhatsAppIcon,
    accent: 'text-emerald-400 border-emerald-500/30 bg-emerald-500/10',
  },
  {
    platform: 'instagram',
    label: 'Instagram',
    fallbackHref: 'https://instagram.com/gbstudy',
    icon: InstagramIcon,
    accent: 'text-pink-400 border-pink-500/30 bg-pink-500/10',
  },
];

const STATS = [
  { value: '25+', label: 'Platforms', highlight: false },
  { value: '50K+', label: 'Total Users', highlight: true },
  { value: '3 Yrs', label: 'Experience', highlight: false },
  { value: '100%', label: 'Always Free', highlight: false },
];

const VALUES = [
  {
    icon: ShieldCheck,
    title: 'Free Forever',
    text: 'Koi paywall nahi, koi subscription nahi. Premium apps sabke liye — yeh haq hai, privilege nahi.',
  },
  {
    icon: Users,
    title: 'Student-First',
    text: 'Har design decision, har feature — student ke liye bana, investor ke liye nahi.',
  },
  {
    icon: Zap,
    title: 'Speed & Access',
    text: 'Low-end devices aur slow connections ke liye optimised. 2G pe chale, tabhi ship hota hai.',
  },
  {
    icon: Globe,
    title: 'Pan-India Reach',
    text: 'Metro se gaon tak — students aur success ke beech ka har barrier todna hai.',
  },
];

const QUOTES = [
  {
    text: 'The best investment you can make is in yourself and the people around you.',
    author: 'Warren Buffett',
  },
  {
    text: 'Knowledge should be free. Every student deserves a fair shot — regardless of their wallet.',
    author: 'Sarvottam',
  },
];

export function OwnerPage({ initialData }: { initialData: PublicBootstrapResponse | null }) {
  const [apps, setApps] = useState<AppItem[]>(initialData?.apps ?? []);
  const [socialLinks, setSocialLinks] = useState<SocialLinksMap>(initialData?.socialLinks ?? {});

  useEffect(() => {
    document.title = 'Owner — GB STUDY';
  }, []);

  useEffect(() => {
    let active = true;
    const sync = () => {
      api
        .getBootstrap()
        .then((res) => {
          if (!active) return;
          setApps(res.apps);
          setSocialLinks(res.socialLinks);
        })
        .catch(() => undefined);
    };
    sync();
    const unsubscribe = subscribeLiveUpdates(sync);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return (
    <div className="relative min-h-screen bg-black font-sans text-white overflow-x-hidden selection:bg-emerald-500/30">
      <SidebarNav
        apps={apps}
        socialLinks={socialLinks}
      />

      <main className="relative w-full bg-[#040607] font-sans text-white overflow-hidden selection:bg-emerald-500/30 min-h-screen">
        {/* Atmospheric cosmic backdrop */}
        <div className="absolute inset-0 z-0 pointer-events-none overflow-hidden">
          <div className="absolute inset-0 gb-subtle-grid opacity-80" />
          <div
            className="gb-aurora-orb-1 absolute -top-24 -left-24 h-[380px] w-[380px] rounded-full blur-[95px]"
            style={{
              background:
                'radial-gradient(circle, rgba(16, 185, 129, 0.25) 0%, rgba(5, 150, 105, 0.08) 55%, transparent 75%)',
            }}
          />
          <div
            className="gb-aurora-orb-2 absolute -bottom-28 -right-20 h-[400px] w-[400px] rounded-full blur-[100px]"
            style={{
              background:
                'radial-gradient(circle, rgba(20, 184, 166, 0.22) 0%, transparent 70%)',
            }}
          />
          <span
            aria-hidden="true"
            className="gb-meteor-streak top-[12%] left-[18%] w-32"
            style={{
              background:
                'linear-gradient(90deg, transparent 0%, rgba(52, 211, 153, 0.6) 75%, rgba(255, 255, 255, 0.85) 100%)',
              animationDelay: '1.1s',
            }}
          />
        </div>

        <div className="relative z-10 mx-auto max-w-3xl px-4 pt-20 pb-16 space-y-5">
          <motion.section
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
            className="text-center flex flex-col items-center"
          >
            <div className="flex items-center justify-center gap-3 mb-6">
              {SOCIAL_ITEMS.map(({ platform, fallbackHref, icon: Icon, label, accent }) => {
                const href = normalizeExternalUrl(socialLinks[platform]) || fallbackHref;
                return (
                  <motion.a
                    key={platform}
                    href={href}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={label}
                    whileHover={{ scale: 1.12, y: -3 }}
                    whileTap={{ scale: 0.92 }}
                    className={`w-11 h-11 rounded-2xl border flex items-center justify-center backdrop-blur-md transition-colors shadow-[0_8px_20px_rgba(0,0,0,0.45)] ${accent}`}
                  >
                    <Icon className="w-5 h-5" />
                  </motion.a>
                );
              })}
            </div>

            <div className="relative mb-5 flex items-center justify-center">
              <div
                aria-hidden="true"
                className="gb-aurora-orb-1 absolute -inset-4 rounded-full bg-emerald-500/20 blur-2xl pointer-events-none"
              />
              <div className="gb-emblem-float relative w-24 h-24 rounded-3xl">
                <div className="relative w-full h-full bg-zinc-950 border border-white/15 rounded-3xl overflow-hidden flex items-center justify-center shadow-[0_14px_38px_rgba(16,185,129,0.28)]">
                  <img
                    src={GB_EMBLEM_URL}
                    alt="GB STUDY icon"
                    className="w-full h-full object-cover"
                    referrerPolicy="no-referrer"
                  />
                </div>
                <span className="absolute -bottom-2 -right-2 z-20 w-8 h-8 rounded-full bg-emerald-500 border-2 border-black flex items-center justify-center text-black shadow-[0_0_16px_rgba(16,185,129,0.5)]">
                  <BadgeCheck size={18} strokeWidth={2.5} />
                </span>
              </div>
            </div>

            <h1 className="font-display text-3xl md:text-5xl font-black tracking-tight text-white">
              <span className="gb-text-shimmer text-transparent bg-clip-text bg-gradient-to-r from-white via-emerald-200 to-emerald-400">
                SARVOTTAM
              </span>{' '}
              <span className="text-emerald-400">✦</span>
            </h1>
            <p className="mt-2 text-sm text-zinc-400 max-w-md leading-relaxed">
              Founder of <strong className="text-emerald-400">GB STUDY</strong> — students tak free,
              high-quality apps aur education pahunchana, poore India mein.
            </p>
          </motion.section>

          <section className="grid grid-cols-2 sm:grid-cols-4 gap-3" aria-label="Stats">
            {STATS.map((stat, idx) => (
              <motion.div
                key={stat.label}
                onPointerMove={handleSpotlightMove}
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.08 + idx * 0.05, ease: [0.16, 1, 0.3, 1] }}
                whileHover={{ y: -5, scale: 1.02 }}
                className={`gb-spotlight-card gb-shimmer-sweep-hover relative overflow-hidden p-4 rounded-3xl bg-zinc-900/55 backdrop-blur-xl border text-center transition-colors ${
                  stat.highlight
                    ? 'border-emerald-500/45 shadow-[0_12px_30px_rgba(16,185,129,0.16)]'
                    : 'border-white/[0.08] hover:border-emerald-500/35'
                }`}
              >
                <strong
                  className={`relative z-10 block font-display text-2xl font-black tabular-nums ${
                    stat.highlight ? 'text-emerald-400' : 'text-white'
                  }`}
                >
                  {stat.value}
                </strong>
                <span className="relative z-10 block mt-1 text-[10px] font-bold uppercase tracking-widest text-zinc-500">
                  {stat.label}
                </span>
              </motion.div>
            ))}
          </section>

          <motion.section
            onPointerMove={handleSpotlightMove}
            initial={{ opacity: 0, y: 16 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, amount: 0.2 }}
            transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
            className="gb-spotlight-card relative overflow-hidden p-6 rounded-3xl bg-zinc-900/55 backdrop-blur-xl border border-emerald-500/25 shadow-[0_16px_42px_rgba(0,0,0,0.5)]"
          >
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-0 left-8 right-8 h-px bg-gradient-to-r from-transparent via-emerald-400/60 to-transparent"
            />
            <div className="relative z-10 inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 mb-3 shadow-[0_0_18px_rgba(16,185,129,0.2)]">
              <BellRing size={22} />
            </div>
            <h2 className="relative z-10 font-display text-xl font-black text-white">
              “Sabko Free, High-Quality Apps.”
            </h2>
            <p className="relative z-10 mt-2 text-sm text-zinc-400 leading-relaxed">
              Koi bhi student paise ki wajah se peeche na rahe. Main aise free platforms banata hoon
              jo India ke har aspirant — sheher se gaon tak — ko wahi quality dete hain jo pehle
              hazaaron mein milti thi.
            </p>
          </motion.section>

          <section className="grid grid-cols-1 sm:grid-cols-2 gap-3" aria-label="Values">
            {VALUES.map(({ icon: Icon, title, text }, idx) => (
              <motion.article
                key={title}
                onPointerMove={handleSpotlightMove}
                initial={{ opacity: 0, y: 16 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, amount: 0.15 }}
                transition={{ duration: 0.35, delay: idx * 0.05, ease: [0.16, 1, 0.3, 1] }}
                whileHover={{ y: -4 }}
                className="gb-spotlight-card gb-shimmer-sweep-hover relative overflow-hidden p-5 rounded-3xl bg-zinc-900/55 backdrop-blur-xl border border-white/[0.08] hover:border-emerald-500/40 transition-colors"
              >
                <Icon size={22} className="relative z-10 text-emerald-400 mb-3" />
                <h3 className="relative z-10 font-display text-base font-bold text-white">
                  {title}
                </h3>
                <p className="relative z-10 mt-1.5 text-xs text-zinc-400 leading-relaxed">{text}</p>
              </motion.article>
            ))}
          </section>

          {QUOTES.map((q, idx) => (
            <motion.section
              key={q.author}
              onPointerMove={handleSpotlightMove}
              initial={{ opacity: 0, y: 14 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.2 }}
              transition={{ duration: 0.35, delay: idx * 0.05 }}
              className="gb-spotlight-card relative overflow-hidden p-6 rounded-3xl bg-zinc-900/55 backdrop-blur-xl border border-white/[0.08]"
            >
              <p className="relative z-10 text-sm italic text-zinc-200 leading-relaxed">
                “{q.text}”
              </p>
              <p className="relative z-10 mt-2 text-xs font-bold text-emerald-400">— {q.author}</p>
            </motion.section>
          ))}

          <section className="space-y-2.5" aria-label="Social links">
            {SOCIAL_ITEMS.map(({ platform, label, fallbackHref, icon: Icon, accent }) => {
              const href = normalizeExternalUrl(socialLinks[platform]) || fallbackHref;
              return (
                <motion.a
                  key={platform}
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                  onPointerMove={handleSpotlightMove}
                  whileHover={{ x: 4, scale: 1.01 }}
                  whileTap={{ scale: 0.98 }}
                  className="gb-spotlight-card gb-shimmer-sweep-hover relative overflow-hidden flex items-center gap-3.5 p-4 rounded-2xl bg-zinc-900/55 hover:bg-zinc-800/65 backdrop-blur-xl border border-white/[0.08] hover:border-emerald-500/40 transition-colors group"
                >
                  <span
                    className={`relative z-10 w-10 h-10 rounded-xl border flex items-center justify-center transition-transform group-hover:scale-105 ${accent}`}
                  >
                    <Icon className="w-5 h-5" />
                  </span>
                  <span className="relative z-10 font-bold text-sm text-zinc-100 flex-1">
                    {label}
                  </span>
                  <ArrowUpRight
                    size={18}
                    className="relative z-10 text-zinc-500 group-hover:text-emerald-300 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
                  />
                </motion.a>
              );
            })}
          </section>
        </div>
      </main>
    </div>
  );
}
