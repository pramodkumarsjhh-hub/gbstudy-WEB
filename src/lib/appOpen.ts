import { normalizeExternalUrl } from './storage';
import type { AppItem } from './types';

const LEGACY_OWL_ICON_RULES: Record<string, { icon: string; legacyPrefixes: string[] }> = {
  '799bbc45-7488-48e6-9aac-ec7634ea4a56': {
    icon: '/logos/pw-books-owl.webp',
    legacyPrefixes: [
      'data:image/webp;base64,UklGRvoTAABXRUJQ',
      '/api/public/media/app/799bbc45-7488-48e6-9aac-ec7634ea4a56',
      '/src/assets/images/pw_books_owl_1796872568572.jpg',
    ],
  },
  '02cfe389-d5d8-4c1e-813c-1576acad2614': {
    icon: '/logos/pw-pi-owl.webp',
    legacyPrefixes: [
      'data:image/webp;base64,UklGRqwaAABXRUJQ',
      '/src/assets/images/pw_pi_owl_1796872566679.jpg',
    ],
  },
  'e8e3ed01-2771-4607-8e8b-c020ca151c29': {
    icon: '/logos/target-board-owl.webp',
    legacyPrefixes: [
      'data:image/webp;base64,UklGRuRHAABXRUJQ',
      '/src/assets/images/target_board_owl_1796872571003.jpg',
    ],
  },
  '8085d995-4210-465b-a66a-523ca21da057': {
    icon: '/assets/aistudio/Blue_Owl_Science___Fun_Logo_4c05a14c.png',
    legacyPrefixes: [
      'data:image/webp;base64,UklGRoItAABXRUJQ',
      '/api/public/media/app/8085d995-4210-465b-a66a-523ca21da057?v=251315e1fa2e',
    ],
  },
  '5c9270d3-12da-4537-b7dc-f11f706cb95e': {
    icon: '/assets/aistudio/Cheerful_GB_Owl_on_Neon_Chevron_Logo_3d3a5d03.png',
    legacyPrefixes: [
      'data:image/webp;base64,UklGRtIWAABXRUJQ',
      '/api/public/media/app/5c9270d3-12da-4537-b7dc-f11f706cb95e?v=7682000aa93c',
    ],
  },
  'f4cfe0f2-5a4d-40b8-9767-c17890faa3ec': {
    icon: '/logos/mission-jeet-owl.webp',
    legacyPrefixes: [
      'data:image/webp;base64,UklGRnwaAABXRUJQ',
      '/logos/mission-jeet-owl.svg',
    ],
  },
  '807a9bd6-98c0-4d57-bd37-2ca53df3158b': {
    icon: '/logos/vibrant-academy-owl.webp',
    legacyPrefixes: [
      'data:image/webp;base64,UklGRrCTAABXRUJQ',
      '/logos/vibrant-academy-owl.svg',
    ],
  },
  '1aa35ea7-f6b2-4a29-b71b-e34633b129b7': {
    icon: '/logos/apna-college-owl.webp',
    legacyPrefixes: [
      'data:image/webp;base64,UklGRqAPAABXRUJQ',
      '/src/assets/images/apna_college_owl_1796872571399.jpg',
    ],
  },
  '61bac105-ae54-4bde-b9bf-7c5c5d6a9bfc': {
    icon: '/logos/selection-way-owl.webp',
    legacyPrefixes: [
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAOEAAADhCAMAAAAJbSJI',
      '/logos/selection-way-owl.svg',
    ],
  },
  '4298d5d2-5d6c-496f-8b61-31e55c03f999': {
    icon: '/logos/vidyagram-owl.webp',
    legacyPrefixes: [
      'data:image/webp;base64,UklGRnZBAABXRUJQ',
      '/logos/vidyagram-owl.svg',
    ],
  },
  'e2bbc23a-4d77-49d8-bfe6-5f06d568d360': {
    icon: '/logos/khan-gs-owl.webp',
    legacyPrefixes: [
      'data:image/webp;base64,UklGRsKZAABXRUJQ',
      '/src/assets/images/khan_gs_owl_1796872571151.jpg',
    ],
  },
  '6b607fa4-878a-40b0-b28f-1efa9ab509b0': {
    icon: '/logos/unacademy-owl.webp',
    legacyPrefixes: [
      'data:image/webp;base64,UklGRqwPAABXRUJQ',
      '/src/assets/images/unacademy_owl_1796872571418.jpg',
    ],
  },
  '22752191-7ce2-446d-b823-0b8c280bfd1b': {
    icon: '/logos/rwa-owl.webp',
    legacyPrefixes: [
      'data:image/webp;base64,UklGRrA1AABXRUJQ',
      '/logos/rwa-owl.svg',
    ],
  },
  'cc5ec2ee-ee8b-48a4-bd00-5c462dc3f626': {
    icon: '/logos/futurekul-owl.webp',
    legacyPrefixes: [
      'data:image/webp;base64,UklGRqhRAABXRUJQ',
      '/logos/futurekul-owl.svg',
    ],
  },
  '68c90d13-c65f-4e15-a9d7-b840cc05aa4e': {
    icon: '/logos/master-sahab-owl.webp',
    legacyPrefixes: [
      'data:image/webp;base64,UklGRiZnAABXRUJQ',
      '/logos/master-sahab-owl.svg',
    ],
  },
};

export function resolveUpgradedAppLogo(
  appId: string,
  logoUrl: string | null | undefined,
): string | null {
  const raw = typeof logoUrl === 'string' && logoUrl.trim() ? logoUrl.trim() : null;
  const rule = LEGACY_OWL_ICON_RULES[appId];
  if (rule) {
    if (
      !raw ||
      raw === '/logos/physics-w-logo.jpg' ||
      rule.legacyPrefixes.some((p) => raw.startsWith(p))
    ) {
      return rule.icon;
    }
  }
  return raw;
}

export function shouldOpenDirectlyInNewTab(
  app: Pick<AppItem, 'id' | 'name' | 'open_in_new_tab' | 'app_url' | 'app_url_2' | 'app_url_3' | 'app_url_4'>,
): boolean {
  const hasUrl = Boolean(getDirectAppUrl(app));
  if (!hasUrl) return false;
  return app.open_in_new_tab === true;
}

export function getDirectAppUrl(
  app: Pick<AppItem, 'app_url' | 'app_url_2' | 'app_url_3' | 'app_url_4'>,
): string | null {
  for (const raw of [app.app_url, app.app_url_2, app.app_url_3, app.app_url_4]) {
    const normalized = normalizeExternalUrl(raw);
    if (normalized) return normalized;
  }
  return null;
}
