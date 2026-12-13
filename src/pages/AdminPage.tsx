import React, { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BarChart3,
  CalendarCheck,
  Check,
  Clapperboard,
  Copy,
  Download,
  ExternalLink,
  ImagePlus,
  LogOut,
  Palette,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Trash2,
  Tv,
  Upload,
  Users,
  X,
} from 'lucide-react';
import { Link, useNavigate } from '../lib/router';
import {
  api,
  lockAdminRoute,
  setAdminBearerToken,
  subscribeLiveUpdates,
} from '../lib/api';
import {
  FIREBASE_CONSOLE_AUTH_SETTINGS_URL,
  firebaseAuth,
  googleProvider,
  testFirestoreConnection,
} from '../lib/firebase';
import { checkCurrentUserAdminAccess } from '../lib/firestoreStore';
import { normalizeExternalUrl } from '../lib/storage';
import { COVER_COLOR_PRESETS, resolveCoverStyle, sanitizeCoverColor } from '../lib/coverColors';
import type {
  AppItem,
  SiteStats,
  SliderPhoto,
  SocialPlatform,
  StreamPlatformItem,
  TelegramStats,
} from '../lib/types';
import { SafeAppLogo } from '../components/BrandLogo';
import { Button, Input, Switch } from '../components/UiPrimitives';

interface AppFormState {
  name: string;
  logo_url: string | null;
  app_url: string;
  app_url_2: string;
  app_url_3: string;
  app_url_4: string;
  ring_color: string | null;
  open_in_new_tab: boolean;
  is_active: boolean;
}

const EMPTY_APP_FORM: AppFormState = {
  name: '',
  logo_url: null,
  app_url: '',
  app_url_2: '',
  app_url_3: '',
  app_url_4: '',
  ring_color: null,
  open_in_new_tab: false,
  is_active: true,
};

interface StreamFormState {
  name: string;
  category: string;
  description: string;
  icon_url: string;
  platform_url: string;
  is_active: boolean;
}

const EMPTY_STREAM_FORM: StreamFormState = {
  name: '',
  category: 'STREAMING',
  description: '',
  icon_url: '',
  platform_url: '',
  is_active: true,
};

const STREAM_CATEGORY_PRESETS = ['STREAMING', 'MOVIES', 'LIVE TV', 'MUSIC', 'ANIME'] as const;

const FIREBASE_QUOTA_UPGRADE_URL =
  'https://console.firebase.google.com/project/gen-lang-client-0602407109/firestore/databases/ai-studio-gbstudy-a5f47cf6-3cee-42c6-9fea-cebffdca5c5e/data?openUpgradeDialog=true';

const SOCIAL_FIELDS: Array<{
  key: SocialPlatform;
  label: string;
  placeholder: string;
}> = [
  { key: 'telegram', label: 'Telegram', placeholder: 'https://t.me/yourname' },
  { key: 'youtube', label: 'YouTube', placeholder: 'https://youtube.com/@yourname' },
  { key: 'whatsapp', label: 'WhatsApp', placeholder: 'https://wa.me/919999999999' },
  { key: 'instagram', label: 'Instagram', placeholder: 'https://instagram.com/yourname' },
];

function resizeImageToJpegDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('File read failed'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image'));
      img.onload = () => {
        const scale = Math.min(1, 1200 / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas error'));
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.8));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function SliderAdminSection({
  initialPhotos,
  onPhotosChange,
  onCloudSyncStatus,
}: {
  initialPhotos: SliderPhoto[];
  onPhotosChange: (next: SliderPhoto[]) => void;
  onCloudSyncStatus?: (synced: boolean, error?: string) => void;
}) {
  const [photos, setPhotos] = useState<SliderPhoto[]>(initialPhotos);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');

  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const replaceIdRef = useRef<string | null>(null);

  useEffect(() => {
    setPhotos(initialPhotos);
  }, [initialPhotos]);

  async function runAction(
    task: () => Promise<{ sliderPhotos: SliderPhoto[]; cloudSynced?: boolean; cloudError?: string }>,
    successText: string,
  ) {
    setBusy(true);
    setErr('');
    setOk('');
    try {
      const res = await task();
      setPhotos(res.sliderPhotos);
      onPhotosChange(res.sliderPhotos);
      if (res.cloudSynced === false) {
        onCloudSyncStatus?.(false, res.cloudError);
        setErr(
          `Local preview me save ho gaya, par Live Website (Firestore Cloud) par sync nahi hua: ${res.cloudError || 'Cloud quota/connection issue'}`,
        );
      } else {
        onCloudSyncStatus?.(true);
        setOk(successText);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Error');
    } finally {
      setBusy(false);
    }
  }

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (!files.length) return;
    await runAction(async () => {
      const items = await Promise.all(
        files.map(async (f) => ({ image_data: await resizeImageToJpegDataUrl(f) })),
      );
      return await api.uploadSliderPhotos(items, photos);
    }, 'Photo upload ho gaya — ab sabhi users ko live dikh raha hai.');
  }

  async function handleReplace(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    const id = replaceIdRef.current;
    if (!file || !id) return;
    await runAction(async () => {
      const dataUrl = await resizeImageToJpegDataUrl(file);
      return await api.replaceSliderPhoto(id, dataUrl, photos);
    }, 'Photo badal diya — sabhi users par live update ho gaya.');
  }

  async function handleDelete(id: string) {
    if (!window.confirm('Ye carousel photo delete karein?')) return;
    await runAction(async () => {
      return await api.deleteSliderPhoto(id, photos);
    }, 'Photo delete ho gaya.');
  }

  async function handleMove(id: string, direction: -1 | 1) {
    await runAction(async () => {
      return await api.reorderSliderPhoto(id, direction, photos);
    }, 'Order update ho gaya.');
  }

  return (
    <section className="admin-editor">
      <div className="admin-section-heading">
        <div>
          <span className="section-kicker">HOME SLIDER</span>
          <h2>Slide photos</h2>
          <p className="admin-section-note">
            Home page ke carousel me yahi photos sabhi users ko tab tak dikhenge jab tak aap
            khud change na karein. Best size: 1200×600 (2:1).
          </p>
        </div>
      </div>

      <div className="admin-form admin-card-form">
        <input
          ref={uploadInputRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => void handleUpload(e)}
        />
        <input
          ref={replaceInputRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => void handleReplace(e)}
        />

        {photos.length === 0 && (
          <p className="admin-section-note">Abhi koi photo nahi hai.</p>
        )}

        <div className="slider-admin-grid">
          {photos.map((photo, index) => (
            <div key={photo.id} className="slider-admin-item">
              <img
                src={photo.image_data}
                alt={`Slide ${index + 1}`}
                referrerPolicy="no-referrer"
              />
              <div className="slider-admin-actions">
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  disabled={busy || index === 0}
                  onClick={() => void handleMove(photo.id, -1)}
                  aria-label="Upar"
                >
                  <ArrowUp size={15} />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  disabled={busy || index === photos.length - 1}
                  onClick={() => void handleMove(photo.id, 1)}
                  aria-label="Neeche"
                >
                  <ArrowDown size={15} />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    replaceIdRef.current = photo.id;
                    replaceInputRef.current?.click();
                  }}
                  aria-label="Edit"
                >
                  <Pencil size={15} />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void handleDelete(photo.id)}
                  aria-label="Delete"
                >
                  <Trash2 size={15} />
                </Button>
              </div>
            </div>
          ))}
        </div>

        {err && <p className="form-error">{err}</p>}
        {ok && <p className="form-success">{ok}</p>}

        <div className="admin-form-actions admin-card-form-actions">
          <Button
            type="button"
            className="app-open-btn"
            disabled={busy}
            onClick={() => uploadInputRef.current?.click()}
          >
            {busy ? (
              'Please wait...'
            ) : (
              <>
                <ImagePlus size={15} /> Upload photo
              </>
            )}
          </Button>
        </div>
      </div>
    </section>
  );
}

export function AdminPage() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');
  const [unauthorizedDomainHost, setUnauthorizedDomainHost] = useState<string | null>(null);
  const [copiedDomain, setCopiedDomain] = useState(false);
  const [signedInEmail, setSignedInEmail] = useState<string | null>(null);

  const [apps, setApps] = useState<AppItem[]>([]);
  const [streamApps, setStreamApps] = useState<StreamPlatformItem[]>([]);
  const [linkCounters, setLinkCounters] = useState<Record<string, [number, number, number, number]>>({});
  const [sliderPhotos, setSliderPhotos] = useState<SliderPhoto[]>([]);
  const [stats, setStats] = useState<SiteStats>({
    totalUniqueUsers: 0,
    todayUniqueUsers: 0,
    activeNow: 0,
    totalVisits: 0,
  });
  const [refreshingStats, setRefreshingStats] = useState(false);

  const [form, setForm] = useState<AppFormState>(EMPTY_APP_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [savingApp, setSavingApp] = useState(false);
  const [appOk, setAppOk] = useState('');
  const [appErr, setAppErr] = useState('');
  const logoInputRef = useRef<HTMLInputElement | null>(null);

  const [streamForm, setStreamForm] = useState<StreamFormState>(EMPTY_STREAM_FORM);
  const [editingStreamId, setEditingStreamId] = useState<string | null>(null);
  const [savingStream, setSavingStream] = useState(false);
  const [streamOk, setStreamOk] = useState('');
  const [streamErr, setStreamErr] = useState('');
  const streamIconInputRef = useRef<HTMLInputElement | null>(null);

  const [headerTitle, setHeaderTitle] = useState('𝐆𝐁 𝐒𝐓𝐔𝐃𝐘');
  const [savingHeader, setSavingHeader] = useState(false);
  const [headerOk, setHeaderOk] = useState('');
  const [headerErr, setHeaderErr] = useState('');

  const [socialLinks, setSocialLinks] = useState<Record<SocialPlatform, string>>({
    telegram: '',
    youtube: '',
    whatsapp: '',
    instagram: '',
    apk: '',
  });
  const [telegramSubscribers, setTelegramSubscribers] = useState('');
  const [telegramStats, setTelegramStats] = useState<TelegramStats | null>(null);
  const [savingSocial, setSavingSocial] = useState(false);
  const [socialOk, setSocialOk] = useState('');
  const [socialErr, setSocialErr] = useState('');
  const [cloudSyncIssue, setCloudSyncIssue] = useState<string | null>(null);
  const [syncingCloud, setSyncingCloud] = useState(false);

  function updateCloudSyncState(synced: boolean | undefined, error?: string) {
    if (synced === false) {
      setCloudSyncIssue(
        error ||
          'Firestore Cloud par abhi sync nahi ho pa raha. Thodi der baad Retry Cloud Sync dabayein.',
      );
    } else if (synced === true) {
      setCloudSyncIssue(null);
    }
  }

  useEffect(() => {
    document.title = 'Admin Panel — GB STUDY';
    void testFirestoreConnection();
  }, []);

  async function loadWorkspace() {
    const data = await api.getAdminWorkspace();
    setApps(data.apps);
    setStreamApps(data.streamApps ?? []);
    setLinkCounters(data.linkCounters);
    setHeaderTitle(data.headerTitle);
    setSocialLinks({
      telegram: data.socialLinks.telegram ?? '',
      youtube: data.socialLinks.youtube ?? '',
      whatsapp: data.socialLinks.whatsapp ?? '',
      instagram: data.socialLinks.instagram ?? '',
      apk: data.socialLinks.apk ?? '',
    });
    setTelegramSubscribers(data.telegramSubscribers ?? '');
    setTelegramStats(data.telegramStats ?? null);
    setSliderPhotos(data.sliderPhotos);
    if (data.stats) setStats(data.stats);
    updateCloudSyncState(data.cloudSynced, data.cloudError);
  }

  async function handleRetryCloudSync() {
    setSyncingCloud(true);
    try {
      const res = await api.syncWorkspaceToCloud({
        apps,
        streamApps,
        sliderPhotos,
        headerTitle: headerTitle.trim() || '𝐆𝐁 𝐒𝐓𝐔𝐃𝐘',
        socialLinks,
        telegramSubscribers,
      });
      if (res.cloudSynced) {
        setCloudSyncIssue(null);
        setAppErr('');
        setAppOk('Saare platforms aur settings Live Website (Firestore Cloud) par sync ho gaye!');
      } else {
        setCloudSyncIssue(
          res.cloudError ||
            'Firestore Cloud sync abhi fail hua. Quota reset ke baad ya plan upgrade ke baad dobara try karein.',
        );
      }
    } finally {
      setSyncingCloud(false);
    }
  }

  useEffect(() => {
    let active = true;
    const unsub = onAuthStateChanged(firebaseAuth, async (user) => {
      if (!active) return;
      if (!user) {
        setSignedInEmail(null);
        setAuthenticated(false);
        setLoading(false);
        return;
      }
      setSignedInEmail(user.email || null);
      try {
        const isAllowed = await checkCurrentUserAdminAccess();
        if (!active) return;
        if (isAllowed) {
          setAuthError('');
          setUnauthorizedDomainHost(null);
          setAuthenticated(true);
          try {
            await loadWorkspace();
          } catch (wsErr) {
            if (!active) return;
            setAppErr(
              wsErr instanceof Error
                ? wsErr.message
                : 'Firestore temporary unavailable — Refresh karke dobara try karein.',
            );
          }
        } else {
          setAuthenticated(false);
          setAuthError(
            `Google account (${user.email || 'unknown'}) Admin list me nahi hai. Authorised Admin Gmail se sign in karein.`,
          );
        }
      } catch (err) {
        if (!active) return;
        setAuthenticated(false);
        setAuthError(err instanceof Error ? err.message : 'Admin workspace load failed.');
      } finally {
        if (active) setLoading(false);
      }
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  useEffect(() => {
    if (!authenticated) return;
    const unsub = subscribeLiveUpdates(() => {
      void api
        .getAdminWorkspace()
        .then((data) => {
          setApps(data.apps);
          setStreamApps(data.streamApps ?? []);
          if (data.stats) setStats(data.stats);
          setLinkCounters(data.linkCounters);
        })
        .catch(() => undefined);
    });
    return () => {
      unsub();
    };
  }, [authenticated]);

  async function handleGoogleSignIn() {
    setAuthBusy(true);
    setAuthError('');
    setUnauthorizedDomainHost(null);
    try {
      await signInWithPopup(firebaseAuth, googleProvider);
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      if (code === 'auth/unauthorized-domain' && typeof window !== 'undefined') {
        setUnauthorizedDomainHost(window.location.hostname);
        setAuthError(
          `Domain "${window.location.hostname}" ko Firebase Authorized Domains me ek baar add karna zaroori hai.`,
        );
      } else {
        setAuthError(err instanceof Error ? err.message : 'Google Sign-In failed. Dobara try karein.');
      }
    } finally {
      setAuthBusy(false);
    }
  }

  function updateField<K extends keyof AppFormState>(key: K, value: AppFormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function startEdit(app: AppItem) {
    setEditingId(app.id);
    setForm({
      name: app.name,
      logo_url: app.logo_url,
      app_url: app.app_url ?? '',
      app_url_2: app.app_url_2 ?? '',
      app_url_3: app.app_url_3 ?? '',
      app_url_4: app.app_url_4 ?? '',
      ring_color: sanitizeCoverColor(app.ring_color),
      open_in_new_tab: Boolean(app.open_in_new_tab),
      is_active: app.is_active,
    });
    setAppOk('');
    setAppErr('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function cancelEdit() {
    setEditingId(null);
    setForm(EMPTY_APP_FORM);
    setAppErr('');
    setAppOk('');
  }

  function handleLogoChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setAppErr('Please choose an image file.');
      return;
    }
    if (file.size > 5_242_880) {
      setAppErr('Photo must be smaller than 5 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const rawUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!rawUrl) return;
      const img = new Image();
      img.onerror = () => {
        updateField('logo_url', rawUrl);
        setAppErr('');
      };
      img.onload = () => {
        const maxDim = 192;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height, 1));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          updateField('logo_url', rawUrl);
          setAppErr('');
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        let compressed = canvas.toDataURL('image/webp', 0.78);
        if (!compressed.startsWith('data:image/webp')) {
          compressed = canvas.toDataURL('image/jpeg', 0.76);
        } else if (compressed.length > 22_000) {
          for (const q of [0.68, 0.56, 0.45]) {
            const candidate = canvas.toDataURL('image/webp', q);
            compressed = candidate;
            if (candidate.length <= 22_000) break;
          }
          if (compressed.length > 22_000) {
            const jpgCandidate = canvas.toDataURL('image/jpeg', 0.65);
            if (jpgCandidate.length < compressed.length) compressed = jpgCandidate;
          }
        }
        updateField('logo_url', compressed.length < rawUrl.length ? compressed : rawUrl);
        setAppErr('');
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  }

  async function handleSaveApp(e: React.FormEvent) {
    e.preventDefault();
    setSavingApp(true);
    setAppErr('');
    setAppOk('');
    try {
      const cleanName = form.name.trim();
      if (!cleanName) {
        throw new Error('Platform ka naam likhna zaroori hai.');
      }
      const urlFields: Array<[string, string]> = [
        ['App URL link 1', form.app_url],
        ['App URL link 2', form.app_url_2],
        ['App URL link 3', form.app_url_3],
        ['App URL link 4', form.app_url_4],
      ];
      const normalizedUrls: Array<string | null> = [];
      for (const [label, raw] of urlFields) {
        const trimmed = raw.trim();
        if (!trimmed) {
          normalizedUrls.push(null);
          continue;
        }
        const normalized = normalizeExternalUrl(trimmed);
        if (!normalized) {
          throw new Error(`${label} sahi URL nahi hai (e.g. https://example.com).`);
        }
        normalizedUrls.push(normalized);
      }

      const payload = {
        ...form,
        name: cleanName,
        app_url: normalizedUrls[0],
        app_url_2: normalizedUrls[1],
        app_url_3: normalizedUrls[2],
        app_url_4: normalizedUrls[3],
        ring_color: sanitizeCoverColor(form.ring_color),
      };
      const hasAnyUrl = Boolean(
        payload.app_url || payload.app_url_2 || payload.app_url_3 || payload.app_url_4,
      );
      if (editingId) {
        const currentApp = apps.find((a) => a.id === editingId);
        if (!currentApp) throw new Error('Platform not found.');
        const { app, cloudSynced, cloudError } = await api.updateApp(editingId, currentApp, payload);
        setApps((prev) => prev.map((a) => (a.id === editingId ? app : a)));
        updateCloudSyncState(cloudSynced, cloudError);
        if (cloudSynced === false) {
          setAppOk(
            'Local preview me update save ho gaya, par Live Website (Firestore Cloud) par sync nahi hua — upar Cloud Sync alert dekhein.',
          );
        } else {
          setAppOk(
            !payload.is_active
              ? 'Platform OFF kar diya gaya — /soon page par dikhega.'
              : hasAnyUrl
                ? 'Platform updated — sabhi users par Live section me turant live ho gaya.'
                : 'Platform Upcoming section me save ho gaya — URL add karte hi Live ho jayega.',
          );
        }
      } else {
        const nextSort = Math.max(
          apps.reduce((m, a) => Math.max(m, a.sort_order), -1) + 1,
          apps.length,
        );
        const { app, cloudSynced, cloudError } = await api.createApp(
          { ...payload, sort_order: nextSort },
          apps.length,
        );
        setApps((prev) => [...prev, app].sort((a, b) => a.sort_order - b.sort_order));
        updateCloudSyncState(cloudSynced, cloudError);
        if (cloudSynced === false) {
          setAppOk(
            'New platform local preview me save ho gaya, par Live Website (Firestore Cloud) par upload nahi hua — upar Cloud Sync alert dekhein.',
          );
        } else {
          setAppOk(
            !payload.is_active
              ? 'New platform save ho gaya (/soon page par dikhega).'
              : hasAnyUrl
                ? 'New platform global database me save ho gaya — ab Live Website aur sabhi users ko dikh raha hai.'
                : 'New Upcoming platform save ho gaya — Home page par live platforms ke niche Upcoming section me dikh raha hai.',
          );
        }
      }
      setEditingId(null);
      setForm(EMPTY_APP_FORM);
    } catch (err) {
      setAppErr(err instanceof Error ? err.message : 'App could not be saved.');
    } finally {
      setSavingApp(false);
    }
  }

  function updateStreamField<K extends keyof StreamFormState>(key: K, value: StreamFormState[K]) {
    setStreamForm((prev) => ({ ...prev, [key]: value }));
  }

  function startEditStream(item: StreamPlatformItem) {
    setEditingStreamId(item.id);
    setStreamForm({
      name: item.name,
      category: item.category || 'STREAMING',
      description: item.description || '',
      icon_url: item.icon_url ?? '',
      platform_url: item.platform_url ?? '',
      is_active: item.is_active,
    });
    setStreamOk('');
    setStreamErr('');
  }

  function cancelEditStream() {
    setEditingStreamId(null);
    setStreamForm(EMPTY_STREAM_FORM);
    setStreamErr('');
    setStreamOk('');
  }

  function handleStreamIconFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setStreamErr('Please choose an image file.');
      return;
    }
    if (file.size > 5_242_880) {
      setStreamErr('Icon image must be smaller than 5 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const rawUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!rawUrl) return;
      const img = new Image();
      img.onerror = () => {
        updateStreamField('icon_url', rawUrl);
        setStreamErr('');
      };
      img.onload = () => {
        const maxDim = 256;
        const scale = Math.min(1, maxDim / Math.max(img.width, img.height, 1));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          updateStreamField('icon_url', rawUrl);
          setStreamErr('');
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        let compressed = canvas.toDataURL('image/webp', 0.82);
        if (!compressed.startsWith('data:image/webp') || compressed.length > 60_000) {
          compressed = canvas.toDataURL('image/jpeg', 0.8);
        }
        updateStreamField('icon_url', compressed.length < rawUrl.length ? compressed : rawUrl);
        setStreamErr('');
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  }

  async function handleSaveStreamApp(e: React.FormEvent) {
    e.preventDefault();
    const cleanName = streamForm.name.trim();
    if (!cleanName) {
      setStreamErr('OTT platform ka naam likhna zaroori hai.');
      return;
    }
    setSavingStream(true);
    setStreamErr('');
    setStreamOk('');
    try {
      const rawPlatformUrl = streamForm.platform_url.trim();
      const cleanPlatformUrl = rawPlatformUrl ? normalizeExternalUrl(rawPlatformUrl) : null;
      if (rawPlatformUrl && !cleanPlatformUrl) {
        throw new Error('OTT Platform URL sahi nahi hai (e.g. https://example.com).');
      }
      const payload: Partial<StreamPlatformItem> = {
        name: cleanName,
        category: streamForm.category.trim().toUpperCase() || 'STREAMING',
        description: streamForm.description.trim(),
        icon_url: streamForm.icon_url.trim() || null,
        platform_url: cleanPlatformUrl,
        is_active: streamForm.is_active,
      };
      if (editingStreamId) {
        const current = streamApps.find((s) => s.id === editingStreamId);
        if (!current) throw new Error('OTT platform not found.');
        const { streamApp, cloudSynced, cloudError } = await api.updateStreamApp(
          editingStreamId,
          current,
          payload,
        );
        setStreamApps((prev) =>
          prev.map((s) => (s.id === editingStreamId ? streamApp : s)),
        );
        updateCloudSyncState(cloudSynced, cloudError);
        setStreamOk(
          cloudSynced === false
            ? 'OTT platform local preview me update ho gaya, par Live Website (Firestore Cloud) par sync nahi hua — upar alert dekhein.'
            : 'OTT platform update ho gaya — GB STREAM par turant live hai.',
        );
      } else {
        const nextSort = Math.max(
          streamApps.reduce((m, s) => Math.max(m, s.sort_order), -1) + 1,
          streamApps.length,
        );
        const { streamApp, cloudSynced, cloudError } = await api.createStreamApp(
          { ...payload, sort_order: nextSort },
          streamApps.length,
        );
        setStreamApps((prev) =>
          [...prev, streamApp].sort((a, b) => a.sort_order - b.sort_order),
        );
        updateCloudSyncState(cloudSynced, cloudError);
        setStreamOk(
          cloudSynced === false
            ? 'OTT platform local preview me save ho gaya, par Live Website (Firestore Cloud) par upload nahi hua — upar alert dekhein.'
            : 'OTT platform GB STREAM me save ho gaya — ab sabhi users ko dikh raha hai.',
        );
      }
      setEditingStreamId(null);
      setStreamForm(EMPTY_STREAM_FORM);
    } catch (err) {
      setStreamErr(err instanceof Error ? err.message : 'OTT platform save nahi ho saka.');
    } finally {
      setSavingStream(false);
    }
  }

  async function handleDeleteStreamApp(item: StreamPlatformItem) {
    if (!window.confirm(`"${item.name}" ko GB STREAM se delete karein?`)) return;
    setStreamErr('');
    setStreamOk('');
    try {
      const res = await api.deleteStreamApp(item.id, streamApps);
      setStreamApps(res.streamApps);
      updateCloudSyncState(res.cloudSynced, res.cloudError);
      if (editingStreamId === item.id) {
        setEditingStreamId(null);
        setStreamForm(EMPTY_STREAM_FORM);
      }
      setStreamOk(
        res.cloudSynced === false
          ? `"${item.name}" local preview se delete ho gaya, par Firestore Cloud sync nahi hua — upar alert dekhein.`
          : `"${item.name}" GB STREAM se delete ho gaya.`,
      );
    } catch (err) {
      setStreamErr(err instanceof Error ? err.message : 'Delete nahi ho saka.');
    }
  }

  async function handleSaveHeader(e: React.FormEvent) {
    e.preventDefault();
    setSavingHeader(true);
    setHeaderErr('');
    setHeaderOk('');
    try {
      const res = await api.saveSiteConfig(headerTitle.trim(), socialLinks, telegramSubscribers);
      updateCloudSyncState(res.cloudSynced, res.cloudError);
      setHeaderOk(
        res.cloudSynced === false
          ? 'Header text local preview me save hua, par Live Website (Firestore Cloud) par sync nahi hua — upar alert dekhein.'
          : 'Header text saved for all users.',
      );
    } catch (err) {
      setHeaderErr(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSavingHeader(false);
    }
  }

  async function handleSaveSocialLinks(e: React.FormEvent) {
    e.preventDefault();
    setSavingSocial(true);
    setSocialErr('');
    setSocialOk('');
    try {
      const res = await api.saveSiteConfig(headerTitle.trim(), socialLinks, telegramSubscribers);
      if (res.telegramStats) setTelegramStats(res.telegramStats);
      updateCloudSyncState(res.cloudSynced, res.cloudError);
      setSocialOk(
        res.cloudSynced === false
          ? 'Social links local preview me save hue, par Live Website (Firestore Cloud) par sync nahi hue — upar alert dekhein.'
          : 'Social links & Telegram subscriber settings saved for all users.',
      );
    } catch (err) {
      setSocialErr(err instanceof Error ? err.message : 'Save failed.');
    } finally {
      setSavingSocial(false);
    }
  }

  async function handleRefreshStats() {
    setRefreshingStats(true);
    try {
      await loadWorkspace();
    } catch {
      // ignore
    } finally {
      setRefreshingStats(false);
    }
  }

  async function handleSignOut() {
    await signOut(firebaseAuth).catch(() => undefined);
    lockAdminRoute();
    setAdminBearerToken(null);
    setAuthenticated(false);
    setApps([]);
    setStreamApps([]);
    navigate('/');
  }

  if (loading) {
    return <div className="admin-loading">Loading admin panel...</div>;
  }

  if (!authenticated) {
    return (
      <main className="auth-page">
        <div className="auth-glow auth-glow-one" />
        <div className="auth-glow auth-glow-two" />
        <div className="auth-card">
          <Link to="/" className="auth-back">
            <ArrowLeft size={15} /> Back to workspace
          </Link>

          <div className="auth-form">
            <div className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-emerald-400">
              <ShieldCheck size={16} />
              <span>Global Admin Sync</span>
            </div>
            <h2 className="text-xl font-black text-white">Sign in to Admin Panel</h2>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
              Google account se sign in karein. Jo bhi platform, URL ya icon aap yahan add/update
              karenge, turant sabhi users ko live dikhega.
            </p>

            {authError && (
              <div className="mt-3 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
                <p>{authError}</p>
                {unauthorizedDomainHost && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(unauthorizedDomainHost);
                        setCopiedDomain(true);
                        setTimeout(() => setCopiedDomain(false), 2000);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/20 bg-white/10 px-2.5 py-1 text-[11px] font-bold text-white cursor-pointer"
                    >
                      <Copy size={12} />
                      {copiedDomain ? 'Copied!' : `Copy "${unauthorizedDomainHost}"`}
                    </button>
                    <a
                      href={FIREBASE_CONSOLE_AUTH_SETTINGS_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg bg-sky-500 px-2.5 py-1 text-[11px] font-bold text-white"
                    >
                      Open Firebase Settings <ExternalLink size={12} />
                    </a>
                  </div>
                )}
              </div>
            )}

            <Button
              type="button"
              onClick={() => void handleGoogleSignIn()}
              className="auth-submit mt-4"
              disabled={authBusy}
            >
              {authBusy ? 'Signing in...' : 'Sign in with Google'}
            </Button>

            {signedInEmail && (
              <Button
                type="button"
                variant="outline"
                onClick={() => void signOut(firebaseAuth)}
                className="mt-2 w-full"
              >
                <LogOut size={14} /> Switch Google Account ({signedInEmail})
              </Button>
            )}
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="admin-page">
      <header className="admin-header">
        <div>
          <Link to="/" className="admin-back">
            <ArrowLeft size={15} /> Workspace
          </Link>
          <p className="eyebrow">
            <span className="eyebrow-dot" /> Catalog control
          </p>
          <h1>
            Manage study apps<span>.</span>
          </h1>
          <p className="admin-subtitle">
            Platforms jodte hi sabhi users ko live dikhte hain aur permanent save rehte hain.
          </p>
        </div>
        <Button variant="outline" onClick={() => void handleSignOut()}>
          <LogOut size={15} /> Sign out
        </Button>
      </header>

      {cloudSyncIssue && (
        <section
          role="alert"
          className="mb-6 rounded-2xl border border-amber-400/50 bg-amber-500/10 p-4 shadow-[0_14px_40px_rgba(0,0,0,0.45)]"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex items-start gap-3">
              <AlertTriangle size={20} className="mt-0.5 shrink-0 text-amber-400" />
              <div>
                <h2 className="text-sm font-extrabold text-amber-300">
                  Live Website Cloud Sync Ruka Hua Hai (Firestore Quota Alert)
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-amber-100/90">
                  {cloudSyncIssue}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={syncingCloud}
                onClick={() => void handleRetryCloudSync()}
                className="border-amber-400/50 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30"
              >
                <RefreshCw size={14} className={syncingCloud ? 'animate-spin' : ''} />
                {syncingCloud ? 'Syncing...' : 'Retry Cloud Sync'}
              </Button>
              <a
                href={FIREBASE_QUOTA_UPGRADE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-amber-400 px-3 text-xs font-extrabold text-black hover:bg-amber-300"
              >
                Firebase Quota / Upgrade <ExternalLink size={13} />
              </a>
            </div>
          </div>
        </section>
      )}

      {/* WEBSITE USERS ANALYTICS */}
      <section className="mb-6 rounded-2xl border border-cyan-400/30 bg-[#0b132b]/85 p-4 shadow-[0_14px_40px_rgba(0,0,0,0.45)]">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="section-kicker">WEBSITE USAGE</span>
            <h2 className="text-base font-bold text-white">Kitne users website chalate hain</h2>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={refreshingStats}
            onClick={() => void handleRefreshStats()}
          >
            <RefreshCw size={14} className={refreshingStats ? 'animate-spin' : ''} /> Refresh
          </Button>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-emerald-400/35 bg-emerald-500/10 p-3.5">
            <div className="flex items-center justify-between text-xs font-semibold text-emerald-300">
              <span>Abhi Online</span>
              <Activity size={15} />
            </div>
            <p className="mt-1.5 text-2xl font-extrabold text-white tabular-nums">
              {stats.activeNow.toLocaleString('en-IN')}
            </p>
            <span className="text-[11px] text-emerald-200/75">Last 5 mins active</span>
          </div>

          <div className="rounded-xl border border-cyan-400/35 bg-cyan-500/10 p-3.5">
            <div className="flex items-center justify-between text-xs font-semibold text-cyan-300">
              <span>Aaj ke Users</span>
              <CalendarCheck size={15} />
            </div>
            <p className="mt-1.5 text-2xl font-extrabold text-white tabular-nums">
              {stats.todayUniqueUsers.toLocaleString('en-IN')}
            </p>
            <span className="text-[11px] text-cyan-200/75">Unique visitors today</span>
          </div>

          <div className="rounded-xl border border-violet-400/35 bg-violet-500/10 p-3.5">
            <div className="flex items-center justify-between text-xs font-semibold text-violet-300">
              <span>Total Users</span>
              <Users size={15} />
            </div>
            <p className="mt-1.5 text-2xl font-extrabold text-white tabular-nums">
              {stats.totalUniqueUsers.toLocaleString('en-IN')}
            </p>
            <span className="text-[11px] text-violet-200/75">All-time unique devices</span>
          </div>

          <div className="rounded-xl border border-amber-400/35 bg-amber-500/10 p-3.5">
            <div className="flex items-center justify-between text-xs font-semibold text-amber-300">
              <span>Total Visits</span>
              <BarChart3 size={15} />
            </div>
            <p className="mt-1.5 text-2xl font-extrabold text-white tabular-nums">
              {stats.totalVisits.toLocaleString('en-IN')}
            </p>
            <span className="text-[11px] text-amber-200/75">Total sessions recorded</span>
          </div>
        </div>
      </section>

      <div className="admin-layout">
        {/* 1. ADD / EDIT APP */}
        <section className="admin-editor">
          <div className="admin-section-heading">
            <div>
              <span className="section-kicker">{editingId ? 'EDIT APP' : 'NEW APP'}</span>
              <h2>{editingId ? 'Update app details' : 'Add a new app'}</h2>
            </div>
            {editingId && (
              <Button
                variant="ghost"
                size="icon"
                aria-label="Cancel editing"
                onClick={cancelEdit}
              >
                <X size={17} />
              </Button>
            )}
          </div>

          <form
            onSubmit={(e) => void handleSaveApp(e)}
            className="admin-form app-card app-card-amber admin-card-form"
          >
            <span className="vip-badge">{editingId ? 'EDIT' : 'NEW'}</span>
            {(() => {
              const previewCover = resolveCoverStyle(form.ring_color, apps.length);
              return (
                <div className="admin-card-upload">
                  <div
                    className="w-20 h-20 rounded-2xl p-[4px] transition-all duration-300"
                    style={{ background: previewCover.background, boxShadow: previewCover.boxShadow }}
                  >
                    <button
                      type="button"
                      className="relative w-full h-full rounded-[12px] bg-[#0b0c10] overflow-hidden flex items-center justify-center cursor-pointer border-0 p-0 text-zinc-200"
                      aria-label="Choose app logo"
                      onClick={() => logoInputRef.current?.click()}
                    >
                      {form.logo_url ? (
                        <SafeAppLogo
                          src={form.logo_url}
                          alt="Selected app logo"
                          name={form.name || 'GB'}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <>
                          <ImagePlus size={22} />
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-white/10"
                          />
                        </>
                      )}
                    </button>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => logoInputRef.current?.click()}
                  >
                    <Upload size={14} /> Choose logo
                  </Button>
                  <input
                    ref={logoInputRef}
                    className="sr-only"
                    type="file"
                    accept="image/*"
                    onChange={handleLogoChange}
                  />
                </div>
              );
            })()}

            <label className="admin-card-field">
              App name
              <Input
                value={form.name}
                onChange={(e) => updateField('name', e.target.value)}
                placeholder="e.g. Physics Wallah"
                required
              />
            </label>

            <label className="admin-card-field">
              <span>
                App URL link 1{' '}
                <span className="field-muted">(Optional — URL na daalne par Upcoming section me jayega)</span>
              </span>
              <Input
                type="text"
                inputMode="url"
                value={form.app_url}
                onChange={(e) => updateField('app_url', e.target.value)}
                placeholder="https://example.com (blank = Upcoming section)"
              />
            </label>

            <label className="admin-card-field">
              App URL link 2
              <Input
                type="text"
                inputMode="url"
                value={form.app_url_2}
                onChange={(e) => updateField('app_url_2', e.target.value)}
                placeholder="https://example.com/page-2"
              />
            </label>

            <label className="admin-card-field">
              App URL link 3
              <Input
                type="text"
                inputMode="url"
                value={form.app_url_3}
                onChange={(e) => updateField('app_url_3', e.target.value)}
                placeholder="https://example.com/page-3"
              />
            </label>

            <label className="admin-card-field">
              App URL link 4
              <Input
                type="text"
                inputMode="url"
                value={form.app_url_4}
                onChange={(e) => updateField('app_url_4', e.target.value)}
                placeholder="https://example.com/page-4"
              />
            </label>

            {![form.app_url, form.app_url_2, form.app_url_3, form.app_url_4].some((u) =>
              u.trim(),
            ) && (
              <p className="rounded-xl border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-[11.5px] font-medium text-amber-200 leading-relaxed">
                Abhi koi URL nahi diya gaya hai — save karne par yeh platform saare live platforms
                ke niche <strong className="text-amber-300">Upcoming Platforms</strong> section me
                dikhayi dega. Baad me URL dalte hi automatically Live ho jayega.
              </p>
            )}

            <div className="rounded-2xl border border-white/10 bg-[#080f24]/90 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold text-white">
                  <Palette size={15} className="text-emerald-400" />
                  <span>Platform Cover Color</span>
                </div>
                <span className="rounded-md bg-white/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                  {form.ring_color
                    ? resolveCoverStyle(form.ring_color).label
                    : 'Auto (Default)'}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => updateField('ring_color', null)}
                  className={`h-8 px-2.5 rounded-lg text-[11px] font-bold border transition cursor-pointer ${
                    form.ring_color === null
                      ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200 ring-2 ring-emerald-400/40'
                      : 'border-white/15 bg-white/5 text-zinc-300 hover:bg-white/10'
                  }`}
                >
                  Auto
                </button>

                {COVER_COLOR_PRESETS.map((preset) => {
                  const selected = form.ring_color === preset.key;
                  return (
                    <button
                      key={preset.key}
                      type="button"
                      title={preset.label}
                      aria-label={`Cover color ${preset.label}`}
                      onClick={() => updateField('ring_color', preset.key)}
                      style={{ background: preset.gradient }}
                      className={`relative flex h-8 w-8 items-center justify-center rounded-lg border transition cursor-pointer ${
                        selected
                          ? 'border-white scale-110 ring-2 ring-white/70 shadow-lg'
                          : 'border-white/25 hover:scale-105 opacity-90 hover:opacity-100'
                      }`}
                    >
                      {selected && <Check size={14} className="text-white drop-shadow" strokeWidth={3} />}
                    </button>
                  );
                })}

                <label
                  title="Pick any custom cover color"
                  className={`relative flex h-8 items-center gap-1.5 rounded-lg border px-2 text-[11px] font-bold cursor-pointer transition ${
                    form.ring_color?.startsWith('#')
                      ? 'border-white bg-white/15 text-white ring-2 ring-white/60'
                      : 'border-white/20 bg-white/5 text-zinc-300 hover:bg-white/10'
                  }`}
                >
                  <input
                    type="color"
                    aria-label="Custom platform cover color"
                    value={
                      form.ring_color?.startsWith('#')
                        ? form.ring_color
                        : resolveCoverStyle(form.ring_color).hexHint
                    }
                    onChange={(e) => updateField('ring_color', e.target.value)}
                    className="h-5 w-5 cursor-pointer rounded border-0 bg-transparent p-0"
                  />
                  <span>Custom</span>
                </label>
              </div>
            </div>

            <div className="admin-status-field">
              <div>
                <strong>App status</strong>
                <span>
                  {form.is_active
                    ? [form.app_url, form.app_url_2, form.app_url_3, form.app_url_4].some((u) =>
                        u.trim(),
                      )
                      ? 'ON · Live Platforms (Home page)'
                      : 'ON · Upcoming Section (No URL)'
                    : 'OFF · Hidden from Home (/soon page)'}
                </span>
              </div>
              <Switch
                checked={form.is_active}
                onCheckedChange={(checked) => updateField('is_active', checked)}
                aria-label="App status"
                className="admin-status-switch"
              />
            </div>

            <div className="admin-status-field">
              <div>
                <strong>Open directly in New Tab</strong>
                <span>{form.open_in_new_tab ? 'ON · Seedha new tab me khulega' : 'OFF · Normal player mode'}</span>
              </div>
              <Switch
                checked={form.open_in_new_tab}
                onCheckedChange={(checked) => updateField('open_in_new_tab', checked)}
                aria-label="Open directly in new tab"
                className="admin-status-switch"
              />
            </div>

            {appErr && <p className="form-error">{appErr}</p>}
            {appOk && <p className="form-success">{appOk}</p>}

            <div className="admin-form-actions admin-card-form-actions">
              <Button type="submit" className="app-open-btn" disabled={savingApp}>
                {savingApp ? (
                  'Saving...'
                ) : editingId ? (
                  <>
                    <Save size={15} /> Save changes
                  </>
                ) : (
                  <>
                    <Plus size={15} /> Add app
                  </>
                )}
              </Button>
              {editingId && (
                <Button type="button" variant="outline" onClick={cancelEdit}>
                  Cancel
                </Button>
              )}
            </div>
          </form>
        </section>

        {/* 1B. GB STREAM OTT PLATFORMS */}
        <section className="admin-editor">
          <div className="admin-section-heading">
            <div>
              <span
                className="section-kicker inline-flex items-center gap-1.5 text-red-400"
                style={{ color: '#f87171' }}
              >
                <Clapperboard size={11} /> GB STREAM · OTT PLATFORMS
              </span>
              <h2>{editingStreamId ? 'Update OTT platform' : 'Add OTT to GB STREAM'}</h2>
              <p className="admin-section-note">
                Netflix, Sony LIV, Spotify ya koi bhi OTT platform uske URL aur Icon (upload ya
                image link) ke saath jodein — seedha /gb-stream page par sabhi users ko dikhega.
              </p>
            </div>
            {editingStreamId && (
              <Button
                variant="ghost"
                size="icon"
                aria-label="Cancel OTT editing"
                onClick={cancelEditStream}
              >
                <X size={17} />
              </Button>
            )}
          </div>

          <form
            onSubmit={(e) => void handleSaveStreamApp(e)}
            className="admin-form admin-card-form"
          >
            <div className="admin-card-upload">
              <div className="w-20 h-20 rounded-2xl p-[2px] bg-gradient-to-br from-red-500/80 via-red-700/60 to-rose-950 shadow-[0_8px_24px_rgba(220,38,38,0.28)]">
                <button
                  type="button"
                  className="relative w-full h-full rounded-[14px] bg-[#0b0c10] overflow-hidden flex items-center justify-center cursor-pointer border-0 p-0 text-zinc-200"
                  aria-label="Upload OTT icon"
                  onClick={() => streamIconInputRef.current?.click()}
                >
                  {streamForm.icon_url.trim() ? (
                    <SafeAppLogo
                      src={streamForm.icon_url.trim()}
                      alt="OTT Icon Preview"
                      name={streamForm.name || 'OTT'}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <Tv size={24} className="text-red-400" />
                  )}
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => streamIconInputRef.current?.click()}
                >
                  <Upload size={14} /> Upload icon
                </Button>
                {streamForm.icon_url.trim() && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => updateStreamField('icon_url', '')}
                  >
                    <X size={13} /> Clear
                  </Button>
                )}
              </div>
              <input
                ref={streamIconInputRef}
                className="sr-only"
                type="file"
                accept="image/*"
                onChange={handleStreamIconFileChange}
              />
            </div>

            <label className="admin-card-field">
              <span>
                OTT Icon Image URL{' '}
                <span className="field-muted">(ya upar se photo upload karein)</span>
              </span>
              <Input
                type="url"
                value={streamForm.icon_url.startsWith('data:') ? '' : streamForm.icon_url}
                onChange={(e) => updateStreamField('icon_url', e.target.value)}
                placeholder={
                  streamForm.icon_url.startsWith('data:')
                    ? 'Uploaded image ready (paste URL to replace)'
                    : 'https://example.com/ott-icon.png'
                }
              />
            </label>

            <label className="admin-card-field">
              OTT Platform name
              <Input
                value={streamForm.name}
                onChange={(e) => updateStreamField('name', e.target.value)}
                placeholder="e.g. Netflix, Sony LIV, Spotify"
                maxLength={80}
                required
              />
            </label>

            <label className="admin-card-field">
              <span>
                OTT Platform URL{' '}
                <span className="field-muted">(Optional — blank = Maintenance popup)</span>
              </span>
              <Input
                type="text"
                inputMode="url"
                value={streamForm.platform_url}
                onChange={(e) => updateStreamField('platform_url', e.target.value)}
                placeholder="https://ott-platform-link.com"
              />
            </label>

            <label className="admin-card-field">
              Category badge
              <Input
                value={streamForm.category}
                onChange={(e) => updateStreamField('category', e.target.value)}
                placeholder="STREAMING"
                maxLength={32}
              />
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {STREAM_CATEGORY_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => updateStreamField('category', preset)}
                    className={`rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider cursor-pointer transition ${
                      streamForm.category.trim().toUpperCase() === preset
                        ? 'border-red-500/60 bg-red-600/20 text-red-300'
                        : 'border-white/10 bg-white/5 text-zinc-400 hover:text-white'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </label>

            <label className="admin-card-field">
              <span>
                Description <span className="field-muted">(Optional)</span>
              </span>
              <textarea
                value={streamForm.description}
                onChange={(e) => updateStreamField('description', e.target.value)}
                placeholder="e.g. Award-winning series, blockbuster films and entertainment."
                rows={2}
                maxLength={240}
                className="w-full rounded-xl border border-white/15 bg-[#080f24] px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-red-400 focus:outline-none"
              />
            </label>

            <div className="admin-status-field">
              <div>
                <strong>OTT status</strong>
                <span>
                  {streamForm.is_active ? 'ON · GB STREAM me dikhega' : 'OFF · Hidden'}
                </span>
              </div>
              <Switch
                checked={streamForm.is_active}
                onCheckedChange={(checked) => updateStreamField('is_active', checked)}
                aria-label="OTT platform status"
                className="admin-status-switch"
              />
            </div>

            {streamErr && <p className="form-error">{streamErr}</p>}
            {streamOk && <p className="form-success">{streamOk}</p>}

            <div className="admin-form-actions admin-card-form-actions">
              <Button type="submit" className="app-open-btn" disabled={savingStream}>
                {savingStream ? (
                  'Saving...'
                ) : editingStreamId ? (
                  <>
                    <Save size={15} /> Save OTT changes
                  </>
                ) : (
                  <>
                    <Plus size={15} /> Add OTT platform
                  </>
                )}
              </Button>
              {editingStreamId && (
                <Button type="button" variant="outline" onClick={cancelEditStream}>
                  Cancel
                </Button>
              )}
            </div>

            {streamApps.length > 0 && (
              <div className="mt-4 space-y-2.5 border-t border-white/10 pt-4">
                <div className="flex items-center justify-between gap-2 text-xs font-bold text-red-300">
                  <span className="inline-flex items-center gap-1.5">
                    <Clapperboard size={14} /> GB STREAM Platforms ({streamApps.length})
                  </span>
                </div>

                {streamApps.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2.5 rounded-xl border border-red-500/20 bg-[#0d0e14] p-2.5"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <div className="h-10 w-10 shrink-0 overflow-hidden rounded-xl border border-white/15 bg-black">
                        <SafeAppLogo
                          src={item.icon_url}
                          alt={`${item.name} icon`}
                          name={item.name}
                          className="h-full w-full object-cover"
                        />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <strong className="truncate text-xs font-bold text-white">
                            {item.name}
                          </strong>
                          <span className="rounded bg-red-600/20 border border-red-500/30 px-1.5 py-0.5 text-[9px] font-bold uppercase text-red-300">
                            {item.category || 'STREAMING'}
                          </span>
                        </div>
                        <small className="block truncate text-[10px] text-zinc-400">
                          {item.is_active ? 'ON' : 'OFF'} ·{' '}
                          {item.platform_url?.trim()
                            ? item.platform_url
                            : 'No URL (Maintenance Popup)'}
                        </small>
                      </div>
                    </div>

                    <div className="admin-row-actions shrink-0">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Edit ${item.name}`}
                        onClick={() => startEditStream(item)}
                      >
                        <Pencil size={14} />
                      </Button>
                      {item.platform_url && (
                        <a
                          href={item.platform_url}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={`Open ${item.name}`}
                        >
                          <ExternalLink size={14} />
                        </a>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="delete-button"
                        aria-label={`Delete ${item.name}`}
                        onClick={() => void handleDeleteStreamApp(item)}
                      >
                        <Trash2 size={14} />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </form>
        </section>

        {/* 2. HOME HEADER */}
        <section className="admin-editor">
          <div className="admin-section-heading">
            <div>
              <span className="section-kicker">HOME HEADER</span>
              <h2>Header text</h2>
              <p className="admin-section-note">
                Home page ke upar jo naam dikhta hai, yahan se badlo.
              </p>
            </div>
          </div>

          <form
            onSubmit={(e) => void handleSaveHeader(e)}
            className="admin-form admin-card-form"
          >
            <label className="admin-card-field">
              Header text
              <Input
                value={headerTitle}
                onChange={(e) => setHeaderTitle(e.target.value)}
                placeholder="𝐆𝐁 𝐒𝐓𝐔𝐃𝐘"
              />
            </label>
            {headerErr && <p className="form-error">{headerErr}</p>}
            {headerOk && <p className="form-success">{headerOk}</p>}
            <div className="admin-form-actions admin-card-form-actions">
              <Button type="submit" className="app-open-btn" disabled={savingHeader}>
                {savingHeader ? (
                  'Saving...'
                ) : (
                  <>
                    <Save size={15} /> Save header text
                  </>
                )}
              </Button>
            </div>
          </form>
        </section>

        {/* 3. HOME SLIDER */}
        <SliderAdminSection
          initialPhotos={sliderPhotos}
          onPhotosChange={setSliderPhotos}
          onCloudSyncStatus={updateCloudSyncState}
        />

        {/* 4. SOCIAL LINKS */}
        <section className="admin-editor">
          <div className="admin-section-heading">
            <div>
              <span className="section-kicker">OWNER PAGE &amp; HOME POP-UP</span>
              <h2>Social links</h2>
              <p className="admin-section-note">
                Yahi links home page ke join pop-up me dikhte hain.
              </p>
            </div>
          </div>

          <form
            onSubmit={(e) => void handleSaveSocialLinks(e)}
            className="admin-form admin-card-form"
          >
            {SOCIAL_FIELDS.map(({ key, label, placeholder }) => (
              <label key={key} className="admin-card-field">
                {label} link
                <Input
                  type="url"
                  value={socialLinks[key] ?? ''}
                  onChange={(e) =>
                    setSocialLinks((prev) => ({ ...prev, [key]: e.target.value }))
                  }
                  placeholder={placeholder}
                />
              </label>
            ))}

            <label className="admin-card-field">
              Telegram subscribers (Auto live + Manual fallback)
              <Input
                type="text"
                value={telegramSubscribers}
                onChange={(e) => setTelegramSubscribers(e.target.value)}
                placeholder="e.g. 15,200+ ya 15.2K"
                maxLength={32}
              />
              <span className="mt-1 block text-[11px] text-slate-400">
                {telegramStats?.isLive && telegramStats.formatted
                  ? `Live Telegram se auto count mila: ${telegramStats.formatted} Subscribers`
                  : telegramStats?.formatted
                    ? `Abhi Home page par dikh raha hai: ${telegramStats.formatted} Subscribers`
                    : 'Public Telegram channel link par live count auto dikhta hai; private/invite link hone par yahan number daal sakte hain.'}
              </span>
            </label>

            <label className="admin-card-field">
              Direct APK Download Link (Optional)
              <Input
                type="url"
                value={socialLinks.apk ?? ''}
                onChange={(e) =>
                  setSocialLinks((prev) => ({ ...prev, apk: e.target.value }))
                }
                placeholder="https://example.com/gb-study.apk"
              />
              <span className="mt-1 block text-[11px] text-slate-400">
                Sidebar me &quot;INSTALL GB STUDY APP&quot; dabane par seedhe phone app (WebAPK)
                install hota hai. Agar aap PWABuilder.com par apna URL daal kar .apk file banate ho
                toh uska link yahan daal sakte ho — button seedhe APK download kar dega.
              </span>
            </label>

            {socialErr && <p className="form-error">{socialErr}</p>}
            {socialOk && <p className="form-success">{socialOk}</p>}
            <div className="admin-form-actions admin-card-form-actions">
              <Button type="submit" className="app-open-btn" disabled={savingSocial}>
                {savingSocial ? (
                  'Saving...'
                ) : (
                  <>
                    <Save size={15} /> Save social links
                  </>
                )}
              </Button>
            </div>
          </form>
        </section>

        {/* 5. CLOUDFLARE PAGES ZIP EXPORT */}
        <section className="admin-editor">
          <div className="admin-section-heading">
            <div>
              <span className="section-kicker">CLOUD PAGES DEPLOY</span>
              <h2>Download ZIP packages</h2>
              <p className="admin-section-note">
                Yahan save kiye gaye saare naye apps/photos har naye ZIP me automatically shamil ho
                jaate hain. Direct Upload ZIP me <code>_worker.js</code> backend bhi inbuilt hai —
                Cloudflare Pages par upload karte hi site aur admin panel seedha live kaam karte
                hain.
              </p>
            </div>
          </div>

          <div className="admin-form admin-card-form">
            <div className="admin-form-actions admin-card-form-actions" style={{ flexWrap: 'wrap', gap: 10 }}>
              <a
                href="/download/GB%20STUDY%20WEB.zip"
                download="GB STUDY WEB.zip"
                className="app-open-btn"
                style={{ textDecoration: 'none' }}
              >
                <Download size={15} /> GB STUDY WEB.zip (Clean Source)
              </a>
              <a
                href="/download/gb-study-cloudpages.zip"
                download="gb-study-cloudpages.zip"
                className="app-open-btn"
                style={{ textDecoration: 'none', opacity: 0.92 }}
              >
                <Download size={15} /> Direct Upload ZIP (Cloudflare Pages)
              </a>
              <a
                href="/download/gb-study-source.zip"
                download="gb-study-source.zip"
                className="app-open-btn"
                style={{ textDecoration: 'none', opacity: 0.9 }}
              >
                <Download size={15} /> Full Project + Functions ZIP
              </a>
            </div>
          </div>
        </section>

        {/* 6. LIVE CATALOG */}
        <section className="admin-list-section">
          <div className="admin-section-heading">
            <div>
              <span className="section-kicker">LIVE CATALOG</span>
              <h2>{apps.length} apps in workspace</h2>
            </div>
            <span
              className="admin-live"
              style={
                cloudSyncIssue
                  ? {
                      borderColor: 'rgba(251, 191, 36, 0.45)',
                      background: 'rgba(245, 158, 11, 0.14)',
                      color: '#fcd34d',
                    }
                  : undefined
              }
            >
              <i style={cloudSyncIssue ? { background: '#f59e0b' } : undefined} />
              {cloudSyncIssue ? 'Local Only (Cloud Pending)' : 'Cloud Synced'}
            </span>
          </div>

          <div className="admin-list">
            {apps.length === 0 && (
              <div className="admin-empty">
                <Plus size={22} />
                <p>No apps yet. Add your first study tool.</p>
              </div>
            )}

            {apps.map((app, appIdx) => {
              const counts = linkCounters[app.id] ?? [0, 0, 0, 0];
              const maxCount = Math.max(...counts, 1);
              const total = counts.reduce((sum, c) => sum + c, 0);
              const cover = resolveCoverStyle(app.ring_color, appIdx);

              return (
                <article key={app.id} className="admin-app-row admin-app-row-chart">
                  <div className="admin-app-top">
                    <div
                      className="h-[48px] w-[48px] shrink-0 rounded-[14px] p-[3.5px]"
                      style={{ background: cover.background, boxShadow: cover.boxShadow }}
                    >
                      <div className="h-full w-full overflow-hidden rounded-[10px] bg-black">
                        <SafeAppLogo
                          src={app.logo_url}
                          alt={`${app.name} logo`}
                          name={app.name}
                        />
                      </div>
                    </div>
                    <div className="admin-app-copy">
                      <strong>{app.name}</strong>
                      <span>
                        <ShieldCheck
                          size={12}
                          style={{ display: 'inline', verticalAlign: '-2px', marginRight: 4 }}
                        />
                        Permanent (Cannot be deleted)
                      </span>
                      <small>
                        {app.is_active
                          ? [app.app_url, app.app_url_2, app.app_url_3, app.app_url_4].some((u) =>
                              Boolean(u?.trim()),
                            )
                            ? `LIVE · Cover: ${app.ring_color ? cover.label : 'Auto'}`
                            : `UPCOMING (No URL) · Cover: ${app.ring_color ? cover.label : 'Auto'}`
                          : `OFF · COMING SOON · Cover: ${app.ring_color ? cover.label : 'Auto'}`}
                      </small>
                    </div>
                    <div className="admin-row-actions">
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Edit ${app.name}`}
                        onClick={() => startEdit(app)}
                      >
                        <Pencil size={15} />
                      </Button>
                      {app.app_url && (
                        <a
                          href={app.app_url}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={`Open ${app.name}`}
                        >
                          <ExternalLink size={15} />
                        </a>
                      )}
                    </div>
                  </div>

                  <div className="link-chart" aria-label={`${app.name} link users chart`}>
                    <div className="link-chart-head">
                      <span>Link users</span>
                      <strong className="tabular-nums">{total} total</strong>
                    </div>
                    {counts.map((count, idx) => (
                      <div key={idx} className="link-chart-row">
                        <span className="link-chart-label">Link {idx + 1}</span>
                        <div className="link-chart-track">
                          <div
                            className={`link-chart-bar link-chart-bar-${idx + 1}`}
                            style={{
                              width: `${Math.max((count / maxCount) * 100, count > 0 ? 8 : 0)}%`,
                            }}
                          />
                        </div>
                        <span className="link-chart-count tabular-nums">{count}</span>
                      </div>
                    ))}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      </div>
    </main>
  );
}
