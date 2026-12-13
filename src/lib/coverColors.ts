export interface CoverColorPreset {
  key: string;
  label: string;
  gradient: string;
  glow: string;
}

export const COVER_COLOR_PRESETS: CoverColorPreset[] = [
  {
    key: 'emerald',
    label: 'Emerald Green',
    gradient: 'linear-gradient(135deg, #22c55e, #10b981, #047857)',
    glow: 'rgba(16, 185, 129, 0.25)',
  },
  {
    key: 'teal',
    label: 'Cyan Teal',
    gradient: 'linear-gradient(135deg, #06b6d4, #14b8a6, #0f766e)',
    glow: 'rgba(20, 184, 166, 0.25)',
  },
  {
    key: 'red',
    label: 'Crimson Red',
    gradient: 'linear-gradient(135deg, #ef4444, #dc2626, #991b1b)',
    glow: 'rgba(239, 68, 68, 0.25)',
  },
  {
    key: 'gold',
    label: 'Royal Gold',
    gradient: 'linear-gradient(135deg, #facc15, #eab308, #ca8a04)',
    glow: 'rgba(234, 179, 8, 0.25)',
  },
  {
    key: 'amber',
    label: 'Warm Orange',
    gradient: 'linear-gradient(135deg, #fb923c, #f97316, #ea580c)',
    glow: 'rgba(249, 115, 22, 0.25)',
  },
  {
    key: 'blue',
    label: 'Electric Blue',
    gradient: 'linear-gradient(135deg, #38bdf8, #3b82f6, #1d4ed8)',
    glow: 'rgba(59, 130, 246, 0.25)',
  },
  {
    key: 'purple',
    label: 'Neon Purple',
    gradient: 'linear-gradient(135deg, #c084fc, #a855f7, #7e22ce)',
    glow: 'rgba(168, 85, 247, 0.25)',
  },
  {
    key: 'pink',
    label: 'Hot Pink',
    gradient: 'linear-gradient(135deg, #f472b6, #ec4899, #be185d)',
    glow: 'rgba(236, 72, 153, 0.25)',
  },
  {
    key: 'fire',
    label: 'Red Blue Dual',
    gradient: 'linear-gradient(135deg, #ef4444, #6366f1, #2563eb)',
    glow: 'rgba(239, 68, 68, 0.25)',
  },
  {
    key: 'silver',
    label: 'Steel Silver',
    gradient: 'linear-gradient(135deg, #a1a1aa, #71717a, #3f3f46)',
    glow: 'rgba(161, 161, 170, 0.2)',
  },
];

const DEFAULT_CYCLE_ORDER = ['emerald', 'teal', 'blue', 'purple', 'amber', 'red'];

function isValidHex(val: string): boolean {
  return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(val.trim());
}

export function sanitizeCoverColor(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed || trimmed === 'auto') return null;
  if (COVER_COLOR_PRESETS.some((p) => p.key === trimmed)) {
    return trimmed;
  }
  if (isValidHex(trimmed)) {
    return trimmed.toLowerCase();
  }
  return null;
}

export function resolveCoverStyle(
  ringColor: string | null | undefined,
  fallbackIndex = 0,
): { background: string; boxShadow: string; hexHint: string; label: string } {
  const clean = typeof ringColor === 'string' ? ringColor.trim() : '';

  if (clean && isValidHex(clean)) {
    return {
      background: `linear-gradient(145deg, ${clean} 0%, color-mix(in srgb, ${clean} 28%, #09090b) 55%, color-mix(in srgb, ${clean} 82%, #18181b) 100%)`,
      boxShadow: '0 4px 12px rgba(0, 0, 0, 0.6)',
      hexHint: clean,
      label: clean.toUpperCase(),
    };
  }

  const presetKey =
    COVER_COLOR_PRESETS.find((p) => p.key === clean)?.key ??
    DEFAULT_CYCLE_ORDER[fallbackIndex % DEFAULT_CYCLE_ORDER.length];
  const preset =
    COVER_COLOR_PRESETS.find((p) => p.key === presetKey) ?? COVER_COLOR_PRESETS[0];

  const hexMatch = preset.gradient.match(/#[0-9a-f]{6}/i);
  return {
    background: preset.gradient,
    boxShadow: `0 4px 12px ${preset.glow}`,
    hexHint: hexMatch ? hexMatch[0] : '#3f3f46',
    label: preset.label,
  };
}
