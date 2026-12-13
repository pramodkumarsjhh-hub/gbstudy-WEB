import { useCallback, useRef, useState } from 'react';
import { unlockAdminRoute } from '../lib/api';
import { useNavigate } from '../lib/router';
import { GB_EMBLEM_URL } from './BrandLogo';

const REQUIRED_TAPS = 10;
const TAP_RESET_MS = 1800;

export function useSecretAdminTrigger() {
  const navigate = useNavigate();
  const tapCountRef = useRef(0);
  const lastTapAtRef = useRef(0);
  const [pulseKey, setPulseKey] = useState(0);

  const triggerTap = useCallback(() => {
    const now = Date.now();
    if (now - lastTapAtRef.current > TAP_RESET_MS) {
      tapCountRef.current = 0;
    }
    lastTapAtRef.current = now;
    tapCountRef.current += 1;
    setPulseKey((k) => k + 1);

    if (tapCountRef.current >= REQUIRED_TAPS) {
      tapCountRef.current = 0;
      lastTapAtRef.current = 0;
      unlockAdminRoute();
      navigate('/admin');
    }
  }, [navigate]);

  return { triggerTap, pulseKey };
}

export function SecretAdminBrand({
  title,
  asHeading = false,
}: {
  title: string;
  asHeading?: boolean;
}) {
  const { triggerTap, pulseKey } = useSecretAdminTrigger();

  return (
    <button
      type="button"
      onClick={triggerTap}
      className="flex items-center gap-3 text-left cursor-pointer bg-transparent border-0 p-0"
      aria-label="GB STUDY"
    >
      <div
        key={pulseKey}
        className="w-11 h-11 rounded-xl bg-gradient-to-br from-emerald-500/20 to-transparent border border-emerald-500/30 flex items-center justify-center overflow-hidden shadow-[0_0_15px_rgba(16,185,129,0.2)]"
      >
        <img
          src={GB_EMBLEM_URL}
          alt="GB STUDY"
          width={36}
          height={36}
          referrerPolicy="no-referrer"
          className="w-8 h-8 object-contain rounded-lg"
        />
      </div>
      {asHeading ? (
        <h1 className="font-black text-xl text-white tracking-tight">{title}</h1>
      ) : (
        <strong className="font-black text-xl text-white tracking-tight">{title}</strong>
      )}
    </button>
  );
}
