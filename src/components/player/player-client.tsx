"use client";

/**
 * @file src/components/player/player-client.tsx
 * @description Offline-first signage player for Android TVs and Mini PCs: handles Wake Lock,
 * 6-digit PIN pairing, local Cache Storage video sync, Supabase Realtime overrides,
 * 30s heartbeats, remote commands, and 45s batched Proof-of-Play telemetry.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Clock,
  HardDrive,
  LayoutPanelLeft,
  Maximize2,
  Minimize2,
  Monitor,
  RefreshCw,
  RotateCcw,
  Tv,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
} from "lucide-react";
import type {
  BranchOperatingSchedule,
  LayoutZone,
  PlaylistSidebarConfig,
  QuickPostSlideConfig,
} from "@/db/schema";
import { DEMO_QUICK_POSTS } from "@/lib/demo-data";
import {
  CROWN_OFFICIAL_LOGO_URL,
  type CrownProductItem,
} from "@/lib/crown-products";
import {
  clearPlayerMediaCache,
  resolveAssetPlaybackUrl,
  syncMediaAssetsToDisk,
  type ManifestAssetRef,
  type SyncProgress,
} from "@/lib/player/cache-engine";
import {
  addFullscreenChangeListener,
  createTimeoutSignal,
  detectTvDeviceProfile,
  exitElementFullscreen,
  getFullscreenElement,
  mapRemoteKeyToAction,
  requestElementFullscreen,
  resolveVideoObjectFit,
  safeLocalGet,
  safeLocalRemove,
  safeLocalSet,
  safeSessionGet,
  safeSessionSet,
  shouldUseVideoCrossOrigin,
  type TvDeviceProfile,
} from "@/lib/player/tv-browser-compat";
import { evaluateOperatingStatus } from "@/lib/screen-health";
import {
  computeSyncedPlaybackCursor,
  getStableSlideContentKey,
  resolvePreservedSlideIndex,
} from "@/lib/schedule-resolver";
import {
  createSupabaseBrowserClient,
  isSupabaseConfigured,
} from "@/lib/supabase/client";
import {
  EmployeeRecognitionWallSlide,
  EmployeeSpotlightSlide,
  type RecognitionWallEmployee,
} from "./employee-spotlight-slide";
import {
  MultiZoneFrame,
  type ActiveSidebarProfile,
} from "./multi-zone-frame";
import { PdfSignageViewer } from "./pdf-signage-viewer";
import { QuickPostSlide } from "./quick-post-slide";
import { TickerBar, type TickerPartnerLogo } from "./ticker-bar";
import { WidescreenPanImage } from "./widescreen-pan-image";

type PlayerItem =
  | {
    id: string;
    kind: "media_asset";
    assetId: string;
    isPromotion?: boolean;
    promotionId?: string;
    agencyName?: string;
    title: string;
    mediaType: "video" | "image" | "web_url" | "pdf";
    publicUrl: string;
    mimeType: string;
    sha256Checksum: string;
    secondaryAssetId?: string | null;
    secondaryPublicUrl?: string | null;
    secondarySha256Checksum?: string | null;
    pageRangeLabel?: string | null;
    durationSeconds: number;
    displayFitMode?:
      | "magazine_spread"
      | "widescreen_pan"
      | "auto"
      | "ambient_blur"
      | "edge_cover"
      | "showroom_light"
      | string;
    departmentCode: string;
    departmentName: string;
    audioTrackUrl?: string | null;
    audioVolumePercent?: number | null;
  }
  | {
    id: string;
    kind: "quick_post";
    quickPostId: string;
    title: string;
    templateType: string;
    slideConfig: QuickPostSlideConfig;
    durationSeconds: number;
    departmentCode: string;
    departmentName: string;
    accentColor?: string;
    audioTrackUrl?: string | null;
    audioVolumePercent?: number | null;
  }
  | {
    id: string;
    kind: "employee_recognition";
    recognitionId: string;
    title: string;
    employeeName: string;
    locationName: string;
    departmentName: string;
    awardPeriodType: "month" | "quarter" | "year" | "special";
    awardPeriodLabel: string;
    citation: string;
    avatarStyle: "illustrated" | "geometric" | "crown_badge";
    avatarSeed: string;
    accentColor: string;
    durationSeconds: number;
    departmentCode: string;
    audioTrackUrl?: string | null;
    audioVolumePercent?: number | null;
  }
  | {
    id: string;
    kind: "employee_recognition_wall";
    title: string;
    page: number;
    totalPages: number;
    totalEmployees: number;
    awardPeriodType: "month" | "quarter" | "year" | "special";
    awardPeriodLabel: string;
    employees: RecognitionWallEmployee[];
    durationSeconds: number;
    departmentCode: string;
    audioTrackUrl?: string | null;
    audioVolumePercent?: number | null;
  };

interface PlayerManifest {
  screen: {
    id: string;
    name: string;
    orientation: "landscape" | "portrait";
    displayMode?: string;
    overscanPercent?: 0 | 2 | 3;
    screenRole: string;
    hardwareType: string;
  };
  branch: {
    id: string;
    code: string;
    name: string;
    city: string;
    openingTime?: string;
    closingTime?: string;
    operatingSchedule?: BranchOperatingSchedule | null;
  } | null;
  country: {
    id: string;
    code: string;
    name: string;
    currencyCode: string;
    timezone: string;
  } | null;
  playlist: {
    id: string;
    name: string;
    version: number;
    tickerText?: string | null;
    sidebarConfig?: PlaylistSidebarConfig | null;
    sidebarProfileId?: string | null;
    audioTrackUrl?: string | null;
    audioVolumePercent?: number | null;
    showPartnerLogos?: boolean;
    partnerTickerMode?: "pinned_right" | "inline_scroll" | "hidden" | string;
    mediaFitMode?: "ambient_fit" | "edge_cover" | string;
    stageBackdrop?: "ambient_blur" | "crown_navy" | "showroom_light" | string;
  } | null;
  partnerLogos?: TickerPartnerLogo[];
  sidebarProfile?: ActiveSidebarProfile | null;
  showcaseProducts?: CrownProductItem[];
  qrSignatures?: Record<string, string>;
  layout?: {
    id: string;
    name: string;
    zonesConfig: LayoutZone[];
  } | null;
  screenPaused?: boolean;
  license?: {
    mode: "trial" | "oem_lifetime";
    enforcementState?: "lifetime_active" | "trial_active" | "trial_expired";
    isBlocked?: boolean;
    expiresAt?: string | null;
    daysRemaining?: number | null;
  };
  tickerMessages?: string[];
  emergencyOverride: {
    id: string;
    title: string;
    message: string;
    overrideKind?: "alert" | "media_asset" | "playlist";
    severity: "info" | "warning" | "critical";
    playlistId?: string | null;
    mediaAsset?: {
      id: string;
      title: string;
      mediaType: "video" | "image" | "web_url" | "pdf";
      publicUrl: string;
      mimeType: string;
    } | null;
  } | null;
  items: PlayerItem[];
  serverBuildId?: string;
  generatedAt: string;
}

const PLAYER_BUILD_VERSION = "2.6.0-tv-crisp";
const STORAGE_TOKEN_KEY = "crown_canvas_device_token";
const STORAGE_MANIFEST_KEY = "crown_canvas_last_manifest";
const STORAGE_PENDING_PIN_KEY = "crown_canvas_pending_pin";
const STORAGE_MUTED_KEY = "crown_canvas_player_muted";
const SESSION_EXECUTED_CMDS_KEY = "crown_canvas_executed_cmds";

function claimCommandOnce(commandId?: string | null): boolean {
  if (!commandId) return true;
  try {
    const raw = safeSessionGet(SESSION_EXECUTED_CMDS_KEY);
    const seen = raw ? (JSON.parse(raw) as string[]) : [];
    if (seen.includes(commandId)) return false;
    seen.push(commandId);
    safeSessionSet(
      SESSION_EXECUTED_CMDS_KEY,
      JSON.stringify(seen.slice(-50))
    );
    return true;
  } catch {
    return true;
  }
}

const EMPTY_PLAYER_ITEMS: PlayerItem[] = [];

const DEMO_PLAYER_ITEMS: PlayerItem[] = DEMO_QUICK_POSTS.map((qp) => ({
  id: qp.id,
  kind: "quick_post" as const,
  quickPostId: qp.id,
  title: qp.title,
  templateType: qp.templateType,
  slideConfig: qp.slideConfig,
  durationSeconds: qp.durationSeconds,
  departmentCode: qp.departmentCode,
  departmentName: qp.departmentName,
  accentColor: qp.accentColor,
}));

const STORAGE_SESSION_GUARD_KEY = "crown_canvas_session_guard_v1";

function markPlayerSessionCleanExit(): void {
  try {
    const raw = safeLocalGet(STORAGE_SESSION_GUARD_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    safeLocalSet(
      STORAGE_SESSION_GUARD_KEY,
      JSON.stringify({ ...parsed, cleanExit: true, endedAt: Date.now() })
    );
  } catch {
    // Non-fatal
  }
}

function postPlayerDiagnosticEvent(payload: {
  eventType:
    | "tab_crash_or_oom"
    | "video_error"
    | "watchdog_recovery"
    | "watchdog_skip"
    | "js_error"
    | "react_crash"
    | "memory_snapshot";
  severity?: "info" | "warning" | "critical";
  platformLabel: string;
  assetTitle?: string | null;
  assetUrl?: string | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  uptimeSeconds?: number;
  videoEl?: HTMLVideoElement | null;
}): void {
  const token = safeLocalGet(STORAGE_TOKEN_KEY);
  if (!token) return;
  try {
    const perfMem = (
      performance as unknown as {
        memory?: { usedJSHeapSize?: number };
      }
    ).memory;
    const heapUsedMb =
      typeof perfMem?.usedJSHeapSize === "number"
        ? Math.round(perfMem.usedJSHeapSize / (1024 * 1024))
        : null;
    const quality = payload.videoEl?.getVideoPlaybackQuality?.();

    void fetch("/api/player/diagnostics", {
      method: "POST",
      keepalive: true,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        eventType: payload.eventType,
        severity: payload.severity ?? "warning",
        platform: payload.platformLabel,
        userAgent:
          typeof navigator !== "undefined"
            ? navigator.userAgent.slice(0, 300)
            : "",
        resolution:
          typeof window !== "undefined"
            ? `${window.screen.width}x${window.screen.height}`
            : "",
        appVersion: PLAYER_BUILD_VERSION,
        assetTitle: payload.assetTitle ?? null,
        assetUrl: payload.assetUrl ?? null,
        errorCode: payload.errorCode ?? null,
        errorMessage: payload.errorMessage ?? null,
        uptimeSeconds: payload.uptimeSeconds ?? 0,
        heapUsedMb,
        droppedFrames: quality ? quality.droppedVideoFrames : null,
        totalFrames: quality ? quality.totalVideoFrames : null,
      }),
    }).catch(() => {});
  } catch {
    // Non-fatal
  }
}

const DEFAULT_TV_PROFILE: TvDeviceProfile = {
  platform: "android_tv",
  label: "Smart TV",
  apiHardwareType: "android_tv",
  isTvBrowser: true,
  singleVideoDecoder: true,
  streamVideosDirect: true,
  maxCacheBytes: 256 * 1024 * 1024,
};

function formatEastAfricaClock(timezone?: string): string {
  try {
    return new Intl.DateTimeFormat("en-KE", {
      timeZone: timezone || "Africa/Nairobi",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date());
  } catch {
    return new Date().toTimeString().slice(0, 5);
  }
}

export function PlayerClient() {
  const [storageChecked, setStorageChecked] = useState(false);
  const [deviceToken, setDeviceToken] = useState<string | null>(null);
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [refreshingPin, setRefreshingPin] = useState(false);
  const [pairingConfigured, setPairingConfigured] = useState(true);
  const [tvProfile, setTvProfile] = useState<TvDeviceProfile>(DEFAULT_TV_PROFILE);
  const [demoMode, setDemoMode] = useState(false);
  const [demoSplitView, setDemoSplitView] = useState(true);

  const [manifest, setManifest] = useState<PlayerManifest | null>(null);
  const [slotUrls, setSlotUrls] = useState<Record<string, string>>({});
  const [syncProgress, setSyncProgress] = useState<SyncProgress>({
    status: "pending",
    cachedCount: 0,
    totalCount: 0,
    storageUsedMb: 0,
  });
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isOnline, setIsOnline] = useState(true);
  const [identifyBanner, setIdentifyBanner] = useState(false);
  const [clockText, setClockText] = useState<string>("--:--");
  const [isMuted, setIsMuted] = useState(false);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [standbyBypass, setStandbyBypass] = useState(false);
  const [isStandby, setIsStandby] = useState(false);
  const [standbyReason, setStandbyReason] = useState<string>("");
  const [cursorHidden, setCursorHidden] = useState(false);
  const [remoteHudVisible, setRemoteHudVisible] = useState(false);
  const [showRemoteHint, setShowRemoteHint] = useState(false);
  const [corsFallbackKey, setCorsFallbackKey] = useState<string | null>(null);
  const [videoManualPaused, setVideoManualPaused] = useState(false);
  const [videoFreezeFrame, setVideoFreezeFrame] = useState<string | null>(null);
  const [videoFrameReadyKey, setVideoFrameReadyKey] = useState<string | null>(null);
  const [videoAspect, setVideoAspect] = useState<number>(16 / 9);
  const [stageAspect, setStageAspect] = useState<number>(1.5);
  const [ambilightActive, setAmbilightActive] = useState(false);
  const [hydratedMediaKey, setHydratedMediaKey] = useState<string | null>(null);
  const [imageAspects, setImageAspects] = useState<Record<string, number>>({});

  const playerContainerRef = useRef<HTMLDivElement | null>(null);
  const initialBuildIdRef = useRef<string | null>(null);
  const lastFsPromoteRef = useRef<number>(0);
  const videoStageRef = useRef<HTMLDivElement | null>(null);
  const ambilightCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const blobUrlsRef = useRef<Map<string, string>>(new Map());
  const pendingCommandAckRef = useRef<string[]>([]);
  const timezoneRef = useRef<string | undefined>(undefined);
  const manifestEtagRef = useRef<string | null>(null);
  const manifestRef = useRef<PlayerManifest | null>(null);
  const currentItemIdRef = useRef<string | null>(null);
  const currentContentKeyRef = useRef<string | null>(null);
  const currentMediaKeyRef = useRef<string | null>(null);
  const currentItemTitleRef = useRef<string | null>(null);
  const activeVideoRef = useRef<HTMLVideoElement | null>(null);
  const bgAudioRef = useRef<HTMLAudioElement | null>(null);
  const deviceJitterMsRef = useRef<number>(0);
  const serverClockOffsetRef = useRef<number>(0);
  const tvProfileRef = useRef<TvDeviceProfile>(DEFAULT_TV_PROFILE);
  const syncProgressRef = useRef<SyncProgress>(syncProgress);
  const sessionStartedAtRef = useRef<number>(0);
  const ambilightSampledKeyRef = useRef<string | null>(null);
  const remoteHudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const branchHoursRef = useRef<{
    openingTime?: string;
    closingTime?: string;
    operatingSchedule?: BranchOperatingSchedule | null;
  }>({});

  useEffect(() => {
    syncProgressRef.current = syncProgress;
  }, [syncProgress]);

  useEffect(() => {
    if (sessionStartedAtRef.current === 0) {
      sessionStartedAtRef.current = Date.now();
    }
  }, []);

  useEffect(() => {
    manifestRef.current = manifest;
    timezoneRef.current = manifest?.country?.timezone;
    branchHoursRef.current = {
      openingTime: manifest?.branch?.openingTime,
      closingTime: manifest?.branch?.closingTime,
      operatingSchedule: manifest?.branch?.operatingSchedule ?? null,
    };
  }, [manifest]);

  // 1. Initialize stored device token, PWA Service Worker (bypassed on Samsung Tizen to prevent SW RAM leaks),
  // silent OOM crash detector, clock, operating hours & Wake Lock
  useEffect(() => {
    deviceJitterMsRef.current = Math.floor(Math.random() * 4500);
    const detectedNow = detectTvDeviceProfile();
    tvProfileRef.current = detectedNow;

    if ("serviceWorker" in navigator) {
      if (detectedNow.platform === "tizen") {
        // Samsung Tizen's Service Worker cache leaks RAM on long multi-video sessions;
        // unregister any stale SW and stream videos directly over Cloudflare R2 HTTP Range!
        navigator.serviceWorker
          .getRegistrations()
          .then((regs) => Promise.all(regs.map((r) => r.unregister())))
          .catch(() => {});
      } else {
        navigator.serviceWorker.register("/sw.js").catch(() => {
          // Non-fatal in dev or restricted webviews
        });
      }
    }

    const initTimer = setTimeout(() => {
      const detected = detectTvDeviceProfile();
      tvProfileRef.current = detected;
      setTvProfile(detected);
      const savedToken = safeLocalGet(STORAGE_TOKEN_KEY);
      if (savedToken) {
        setDeviceToken(savedToken);
      }
      const cachedManifestRaw = safeLocalGet(STORAGE_MANIFEST_KEY);
      if (cachedManifestRaw) {
        try {
          setManifest(JSON.parse(cachedManifestRaw) as PlayerManifest);
        } catch {
          // Ignore corrupt cache
        }
      }
      const savedMuted = safeLocalGet(STORAGE_MUTED_KEY);
      if (savedMuted === "true") {
        setIsMuted(true);
      }
      setIsOnline(navigator.onLine);
      setClockText(formatEastAfricaClock(timezoneRef.current));
      setStorageChecked(true);
      const isAlreadyKioskFullscreen =
        Boolean(getFullscreenElement()) ||
        (typeof window !== "undefined" &&
          window.screen?.height > 0 &&
          window.innerHeight >= window.screen.height - 24);
      if (detected.isTvBrowser && !isAlreadyKioskFullscreen) {
        setShowRemoteHint(true);
      }
    }, 0);

    const hintHideTimer = setTimeout(() => {
      setShowRemoteHint(false);
    }, 7000);

    const clockInterval = setInterval(() => {
      setClockText(formatEastAfricaClock(timezoneRef.current));
      const { openingTime, closingTime, operatingSchedule } =
        branchHoursRef.current;
      if (operatingSchedule || (openingTime && closingTime)) {
        const status = evaluateOperatingStatus({
          openingTime,
          closingTime,
          operatingSchedule,
          timezone: timezoneRef.current || "Africa/Nairobi",
        });
        setIsStandby(!status.isOpen);
        setStandbyReason(status.reason);
      } else {
        setIsStandby(false);
        setStandbyReason("");
      }
    }, 15_000);

    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);

    let wakeLock: { release: () => Promise<void> } | null = null;
    const requestWakeLock = () => {
      if (!("wakeLock" in navigator)) return;
      (
        navigator as unknown as {
          wakeLock: {
            request: (t: string) => Promise<{ release: () => Promise<void> }>;
          };
        }
      ).wakeLock
        .request("screen")
        .then((wl) => {
          wakeLock = wl;
        })
        .catch(() => { });
    };
    requestWakeLock();

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        requestWakeLock();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      clearTimeout(initTimer);
      clearTimeout(hintHideTimer);
      clearInterval(clockInterval);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      wakeLock?.release().catch(() => { });
    };
  }, []);

  // Auto-hide mouse/remote pointer cursor after 4s of inactivity so signage stays clean
  useEffect(() => {
    let idleTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
      setCursorHidden(true);
    }, 4000);

    const resetCursor = () => {
      setCursorHidden(false);
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        setCursorHidden(true);
      }, 4000);
    };

    window.addEventListener("pointermove", resetCursor, { passive: true });
    window.addEventListener("pointerdown", resetCursor, { passive: true });
    return () => {
      if (idleTimer) clearTimeout(idleTimer);
      window.removeEventListener("pointermove", resetCursor);
      window.removeEventListener("pointerdown", resetCursor);
    };
  }, []);

  // In-place pairing PIN refresh (regenerates ONLY the 6-digit code without reloading the page/logo)
  const handleRefreshPairingCode = useCallback(async () => {
    setRefreshingPin(true);
    try {
      safeLocalRemove(STORAGE_PENDING_PIN_KEY);
      const detected = detectTvDeviceProfile();
      const res = await fetch("/api/player/pair/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          hardwareType: detected.apiHardwareType,
          resolution: `${window.screen.width}x${window.screen.height}`,
        }),
      });
      const data = await res.json();
      setPairingConfigured(data.configured !== false);
      if (data.code) {
        setPairingCode(data.code);
        if (data.configured !== false && data.expiresAt) {
          safeLocalSet(
            STORAGE_PENDING_PIN_KEY,
            JSON.stringify({ code: data.code, expiresAt: data.expiresAt })
          );
        }
      }
    } catch {
      setPairingCode("OFFLINE");
    } finally {
      setRefreshingPin(false);
    }
  }, []);

  // 2. Request or resume 6-digit pairing PIN only after localStorage is checked
  useEffect(() => {
    if (!storageChecked || deviceToken || demoMode || pairingCode) return;
    let active = true;

    async function ensurePairingPin() {
      // Reuse valid unclaimed PIN across browser refreshes
      try {
        const pendingRaw = safeLocalGet(STORAGE_PENDING_PIN_KEY);
        if (pendingRaw) {
          const pending = JSON.parse(pendingRaw) as {
            code?: string;
            expiresAt?: string;
          };
          const expMs = pending.expiresAt ? Date.parse(pending.expiresAt) : 0;
          if (pending.code && expMs > Date.now() + 30_000) {
            const statusRes = await fetch(
              `/api/player/pair/status?code=${encodeURIComponent(pending.code)}`
            );
            if (statusRes.ok) {
              const statusJson = await statusRes.json();
              if (!active) return;
              if (statusJson.paired && statusJson.deviceToken) {
                safeLocalSet(STORAGE_TOKEN_KEY, statusJson.deviceToken);
                safeLocalRemove(STORAGE_PENDING_PIN_KEY);
                setDeviceToken(statusJson.deviceToken);
                return;
              }
              if (!statusJson.expired && !statusJson.paired) {
                setPairingConfigured(statusJson.configured !== false);
                setPairingCode(pending.code);
                return;
              }
            }
          }
          safeLocalRemove(STORAGE_PENDING_PIN_KEY);
        }
      } catch {
        // Fall through to requesting a fresh PIN
      }

      const detected = detectTvDeviceProfile();
      try {
        const res = await fetch("/api/player/pair/request", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            hardwareType: detected.apiHardwareType,
            resolution: `${window.screen.width}x${window.screen.height}`,
          }),
        });
        const data = await res.json();
        if (!active) return;
        setPairingConfigured(data.configured !== false);
        setPairingCode(data.code);
        if (data.configured !== false && data.code && data.expiresAt) {
          safeLocalSet(
            STORAGE_PENDING_PIN_KEY,
            JSON.stringify({ code: data.code, expiresAt: data.expiresAt })
          );
        }
      } catch {
        if (active) setPairingCode("OFFLINE");
      }
    }

    ensurePairingPin();
    return () => {
      active = false;
    };
  }, [storageChecked, deviceToken, demoMode, pairingCode]);

  // 3. Poll pairing status every 4 seconds until admin claims PIN
  useEffect(() => {
    if (deviceToken || demoMode || !pairingCode || !pairingConfigured) return;

    const timer = setInterval(async () => {
      try {
        const res = await fetch(
          `/api/player/pair/status?code=${encodeURIComponent(pairingCode)}`
        );
        const data = await res.json();
        if (data.paired && data.deviceToken) {
          safeLocalSet(STORAGE_TOKEN_KEY, data.deviceToken);
          safeLocalRemove(STORAGE_PENDING_PIN_KEY);
          setDeviceToken(data.deviceToken);
        } else if (data.expired) {
          safeLocalRemove(STORAGE_PENDING_PIN_KEY);
          setPairingCode(null);
        }
      } catch {
        // Ignore transient network errors while polling
      }
    }, 4000);

    return () => clearInterval(timer);
  }, [deviceToken, demoMode, pairingCode, pairingConfigured]);

  const resetLocalPairing = useCallback(() => {
    safeLocalRemove(STORAGE_TOKEN_KEY);
    safeLocalRemove(STORAGE_MANIFEST_KEY);
    safeLocalRemove(STORAGE_PENDING_PIN_KEY);
    manifestEtagRef.current = null;
    setDeviceToken(null);
    setManifest(null);
    setPairingCode(null);
  }, []);

  // Capture lightweight 480x270 JPEG snapshot of live video frame or active slide state
  const captureAndUploadSnapshot = useCallback(
    async (token: string) => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 480;
        canvas.height = 270;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        const video = activeVideoRef.current;
        if (video && video.readyState >= 2 && video.videoWidth > 0) {
          ctx.fillStyle = "#000000";
          ctx.fillRect(0, 0, 480, 270);
          ctx.drawImage(video, 0, 0, 480, 270);
        } else {
          const grad = ctx.createLinearGradient(0, 0, 480, 270);
          grad.addColorStop(0, "#050a18");
          grad.addColorStop(1, "#0c1f4a");
          ctx.fillStyle = grad;
          ctx.fillRect(0, 0, 480, 270);
          ctx.fillStyle = "#f59e0b";
          ctx.fillRect(0, 0, 480, 6);
          ctx.fillStyle = "#94a3b8";
          ctx.font = "bold 12px sans-serif";
          ctx.fillText("CROWN CANVAS • LIVE PROOF-OF-PLAYBACK", 24, 42);
          ctx.fillStyle = "#ffffff";
          ctx.font = "bold 22px sans-serif";
          ctx.fillText(
            (currentItemTitleRef.current || "Active Signage Slide").slice(0, 36),
            24,
            120
          );
          ctx.fillStyle = "#cbd5e1";
          ctx.font = "14px sans-serif";
          ctx.fillText(
            `${manifest?.screen?.name ?? "Paired Screen"} • ${manifest?.branch?.name ?? ""}`.slice(
              0,
              56
            ),
            24,
            165
          );
        }

        // Overlay verification timestamp
        ctx.fillStyle = "rgba(0,0,0,0.68)";
        ctx.fillRect(14, 232, 452, 26);
        ctx.fillStyle = "#e2e8f0";
        ctx.font = "11px monospace";
        ctx.fillText(
          `LIVE • ${new Date().toISOString().slice(0, 19).replace("T", " ")} UTC • ${(currentItemTitleRef.current || "").slice(0, 24)}`,
          22,
          249
        );

        const snapshotDataUrl = canvas.toDataURL("image/jpeg", 0.72);
        await fetch("/api/player/heartbeat", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            cacheStatus: syncProgress.status,
            cachedAssetCount: syncProgress.cachedCount,
            storageUsedMb: syncProgress.storageUsedMb,
            appVersion: PLAYER_BUILD_VERSION,
            currentItemTitle: currentItemTitleRef.current,
            snapshotDataUrl,
            executedCommandIds: pendingCommandAckRef.current,
          }),
        });
        pendingCommandAckRef.current = [];
      } catch {
        // Non-fatal on tainted cross-origin video
      }
    },
    [manifest, syncProgress]
  );

  // 4. Fetch & sync manifest -> local disk Cache Storage (with ETag 304 short-circuit)
  const syncManifest = useCallback(
    async (token: string, forceFull = false) => {
      try {
        const headers: Record<string, string> = {
          Authorization: `Bearer ${token}`,
        };
        if (!forceFull && manifestEtagRef.current) {
          headers["If-None-Match"] = manifestEtagRef.current;
        }

        const res = await fetch("/api/player/manifest", { headers });

        if (res.status === 401) {
          resetLocalPairing();
          return;
        }
        if (res.status === 304) {
          return;
        }
        if (!res.ok) return;

        const etag = res.headers.get("etag");
        if (etag) manifestEtagRef.current = etag;

        const data = (await res.json()) as PlayerManifest & { generatedAt?: string };
        if (data.generatedAt) {
          const srvMs = Date.parse(data.generatedAt);
          if (Number.isFinite(srvMs)) {
            serverClockOffsetRef.current = srvMs - Date.now();
          }
        }
        safeLocalSet(STORAGE_MANIFEST_KEY, JSON.stringify(data));

        // Detect newly deployed Vercel build so non-fullscreen displays automatically pull
        // the latest player code without staying trapped on an outdated JS bundle!
        if (data.serverBuildId) {
          if (!initialBuildIdRef.current) {
            initialBuildIdRef.current = data.serverBuildId;
          } else if (
            initialBuildIdRef.current !== data.serverBuildId &&
            !getFullscreenElement()
          ) {
            window.location.reload();
            return;
          }
        }

        if (
          data.branch?.operatingSchedule ||
          (data.branch?.openingTime && data.branch?.closingTime)
        ) {
          const status = evaluateOperatingStatus({
            openingTime: data.branch.openingTime,
            closingTime: data.branch.closingTime,
            operatingSchedule: data.branch.operatingSchedule ?? null,
            timezone: data.country?.timezone || "Africa/Nairobi",
          });
          setIsStandby(!status.isOpen);
          setStandbyReason(status.reason);
        } else {
          setIsStandby(false);
          setStandbyReason("");
        }

        const prevManifest = manifestRef.current;
        const isUrgentStateChange =
          !prevManifest ||
          Boolean(data.emergencyOverride) !== Boolean(prevManifest.emergencyOverride) ||
          data.emergencyOverride?.id !== prevManifest.emergencyOverride?.id ||
          Boolean(data.screenPaused) !== Boolean(prevManifest.screenPaused);

        // Urgent states (initial boot, Emergency Broadcast, or Pause/Resume) apply immediately.
        // Routine updates (new Promotions, Employee Walls, Playlist edits) download new R2 assets
        // SILENTLY in the background first while the current video keeps playing with ZERO black screen!
        if (isUrgentStateChange) {
          setManifest(data);
        }

        const mediaRefs: ManifestAssetRef[] = [];
        for (const item of data.items) {
          if (item.kind !== "media_asset") continue;
          mediaRefs.push({
            assetId: item.assetId,
            sha256Checksum: item.sha256Checksum,
            publicUrl: item.publicUrl,
            mimeType: item.mimeType,
            mediaType: item.mediaType,
          });
          if (item.secondaryPublicUrl && item.secondaryAssetId) {
            mediaRefs.push({
              assetId: item.secondaryAssetId,
              sha256Checksum:
                item.secondarySha256Checksum || item.secondaryAssetId,
              publicUrl: item.secondaryPublicUrl,
              mimeType: item.mimeType || "image/webp",
              mediaType: "image",
            });
          }
        }

        // Also cache Sidebar Showcase Product images, Partner Logos, Studio Slide images & Background Audio once on disk
        const extraImageUrls = new Map<string, string>();
        for (const prod of data.showcaseProducts ?? []) {
          if (prod.imageUrl && prod.imageUrl.startsWith("http")) {
            extraImageUrls.set(`prod-${prod.id}`, prod.imageUrl);
          }
        }
        for (const partner of data.partnerLogos ?? []) {
          if (partner.logoUrl && partner.logoUrl.startsWith("http")) {
            extraImageUrls.set(`partner-${partner.id}`, partner.logoUrl);
          }
        }
        const extraAudioUrls = new Map<string, string>();
        if (data.playlist?.audioTrackUrl && data.playlist.audioTrackUrl.startsWith("http")) {
          extraAudioUrls.set(`audio-pl-${data.playlist.id}`, data.playlist.audioTrackUrl);
        }
        for (const item of data.items) {
          if (item.audioTrackUrl && item.audioTrackUrl.startsWith("http")) {
            extraAudioUrls.set(`audio-item-${item.id}`, item.audioTrackUrl);
          }
          if (item.kind !== "quick_post") continue;
          const cfg = item.slideConfig;
          if (
            cfg.canvasDoc?.backgroundImageUrl &&
            cfg.canvasDoc.backgroundImageUrl.startsWith("http")
          ) {
            extraImageUrls.set(
              `qp-bg-${item.quickPostId}`,
              cfg.canvasDoc.backgroundImageUrl
            );
          }
          for (const el of cfg.canvasDoc?.elements ?? []) {
            if (el.imageUrl && el.imageUrl.startsWith("http")) {
              extraImageUrls.set(`qp-el-${el.id}`, el.imageUrl);
            }
          }
        }
        for (const [id, url] of extraImageUrls.entries()) {
          mediaRefs.push({
            assetId: id,
            sha256Checksum: url.slice(-24),
            publicUrl: url,
            mimeType: "image/webp",
            mediaType: "image",
          });
        }
        for (const [id, url] of extraAudioUrls.entries()) {
          mediaRefs.push({
            assetId: id,
            sha256Checksum: url.slice(-24),
            publicUrl: url,
            mimeType: "audio/mpeg",
            mediaType: "audio",
          });
        }

        // Ensure accurate runtime device profile before deciding whether to stream videos
        // directly from Cloudflare R2 (Smart TVs) vs caching locally on disk (Mini PCs).
        if (typeof navigator !== "undefined") {
          tvProfileRef.current = detectTvDeviceProfile();
        }

        await syncMediaAssetsToDisk(
          mediaRefs,
          tvProfileRef.current.apiHardwareType,
          setSyncProgress,
          tvProfileRef.current.maxCacheBytes,
          { skipVideoCaching: tvProfileRef.current.streamVideosDirect }
        );

        // Commit background-staged manifest cleanly AFTER caching completes, preserving the
        // currently playing slide's position (by exact ID OR stable content key so republishing
        // playlist edits never unmounts or interrupts the active video!).
        if (!isUrgentStateChange) {
          setCurrentIndex((prev) =>
            resolvePreservedSlideIndex(
              data.items,
              currentItemIdRef.current,
              prev,
              currentContentKeyRef.current
            )
          );
          setManifest(data);
        }
      } catch {
        // Offline: continue using previously cached manifest & local disk Cache Storage
      }
    },
    [resetLocalPairing]
  );

  // Atomic Shadow Cache Clear: keeps the currently playing video's blob: URL alive in RAM
  // so playback continues with ZERO black screen while disk Cache Storage wipes and re-syncs
  // silently in the background!
  const runAtomicClearCache = useCallback(
    async (token: string) => {
      const activeKey = currentMediaKeyRef.current;
      for (const [k, u] of blobUrlsRef.current.entries()) {
        if (k !== activeKey) {
          URL.revokeObjectURL(u);
          blobUrlsRef.current.delete(k);
        }
      }
      setSlotUrls((prev) =>
        activeKey && prev[activeKey] ? { [activeKey]: prev[activeKey] } : {}
      );
      manifestEtagRef.current = null;
      await clearPlayerMediaCache();
      await syncManifest(token, true);
    },
    [syncManifest]
  );

  // Fire-and-forget structured Browser Crash, Silent OOM & Video Stall reporter (for effects)
  const reportPlayerDiagnostic = useCallback(
    (payload: {
      eventType:
        | "tab_crash_or_oom"
        | "video_error"
        | "watchdog_recovery"
        | "watchdog_skip"
        | "js_error"
        | "react_crash"
        | "memory_snapshot";
      severity?: "info" | "warning" | "critical";
      assetTitle?: string | null;
      assetUrl?: string | null;
      errorCode?: string | null;
      errorMessage?: string | null;
      uptimeSeconds?: number;
    }) => {
      const uptimeSeconds =
        payload.uptimeSeconds ??
        (sessionStartedAtRef.current > 0
          ? Math.round((Date.now() - sessionStartedAtRef.current) / 1000)
          : 0);
      postPlayerDiagnosticEvent({
        ...payload,
        platformLabel: tvProfileRef.current.label,
        assetTitle: payload.assetTitle ?? currentItemTitleRef.current,
        uptimeSeconds,
        videoEl: activeVideoRef.current,
      });
    },
    []
  );

  // Silent OOM / Hard Tab Crash Guard + Global Error Collectors + 30m Memory Snapshot:
  // Detects Samsung Tizen / TV browser OOM kills where JS dies before window.onerror can fire!
  useEffect(() => {
    if (!deviceToken) return;

    // 1. Inspect prior session marker to detect unclean tab crash / OOM kill
    try {
      const prevRaw = safeLocalGet(STORAGE_SESSION_GUARD_KEY);
      if (prevRaw) {
        const prev = JSON.parse(prevRaw) as {
          startedAt?: number;
          lastBeatAt?: number;
          currentTitle?: string | null;
          cleanExit?: boolean;
        };
        if (
          prev &&
          prev.cleanExit === false &&
          typeof prev.lastBeatAt === "number" &&
          Date.now() - prev.lastBeatAt < 24 * 60 * 60 * 1000
        ) {
          const priorUptimeSec =
            typeof prev.startedAt === "number"
              ? Math.max(0, Math.round((prev.lastBeatAt - prev.startedAt) / 1000))
              : 0;
          reportPlayerDiagnostic({
            eventType: "tab_crash_or_oom",
            severity: "critical",
            assetTitle: prev.currentTitle ?? null,
            errorMessage: `Unclean browser restart / suspected OOM crash after ${priorUptimeSec}s`,
            uptimeSeconds: priorUptimeSec,
          });
        }
      }
    } catch {
      // Non-fatal
    }

    const writeAliveMarker = () => {
      safeLocalSet(
        STORAGE_SESSION_GUARD_KEY,
        JSON.stringify({
          startedAt: sessionStartedAtRef.current || Date.now(),
          lastBeatAt: Date.now(),
          currentTitle: currentItemTitleRef.current,
          cleanExit: false,
        })
      );
    };
    writeAliveMarker();
    const aliveTimer = setInterval(writeAliveMarker, 15_000);
    const memTimer = setInterval(() => {
      reportPlayerDiagnostic({
        eventType: "memory_snapshot",
        severity: "info",
        errorMessage: "30-minute player health & frame quality snapshot",
      });
    }, 30 * 60 * 1000);

    const onWindowError = (ev: ErrorEvent) => {
      reportPlayerDiagnostic({
        eventType: "js_error",
        severity: "warning",
        errorMessage: (ev.message || "Unhandled browser script error").slice(0, 400),
      });
    };
    const onUnhandledRejection = (ev: PromiseRejectionEvent) => {
      const msg =
        ev.reason instanceof Error
          ? ev.reason.message
          : typeof ev.reason === "string"
            ? ev.reason
            : "Unhandled promise rejection";
      reportPlayerDiagnostic({
        eventType: "js_error",
        severity: "warning",
        errorMessage: msg.slice(0, 400),
      });
    };
    const onPageHideMarkClean = () => {
      markPlayerSessionCleanExit();
    };

    window.addEventListener("error", onWindowError);
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    window.addEventListener("pagehide", onPageHideMarkClean);

    return () => {
      clearInterval(aliveTimer);
      clearInterval(memTimer);
      window.removeEventListener("error", onWindowError);
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
      window.removeEventListener("pagehide", onPageHideMarkClean);
    };
  }, [deviceToken, reportPlayerDiagnostic]);

  // Real Hard Restart (`restart_player`): unregisters stale SW caches, marks clean exit,
  // and reloads `/player` cleanly so Sony Mini PCs & TVs immediately pick up new Vercel builds!
  const runHardRestart = useCallback(async () => {
    markPlayerSessionCleanExit();
    try {
      if ("serviceWorker" in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      if ("caches" in window) {
        const keys = await caches.keys();
        await Promise.all(
          keys
            .filter((k) => k.startsWith("crown-canvas-shell-"))
            .map((k) => caches.delete(k))
        );
      }
    } catch {
      // Non-fatal
    }
    window.location.reload();
  }, []);

  // Seamless Soft Reload: refreshes manifest & stages any changed assets silently in the
  // background without calling setCurrentIndex(0) or cutting the active video to black!
  const runSeamlessReload = useCallback(
    async (token: string) => {
      manifestEtagRef.current = null;
      setStandbyBypass(false);
      setVideoManualPaused(false);
      await syncManifest(token, true);
    },
    [syncManifest]
  );

  useEffect(() => {
    if (!deviceToken) return;
    const jitter = deviceJitterMsRef.current;
    const initialTimer = setTimeout(() => {
      void syncManifest(deviceToken, true);
    }, 0);
    // Jittered 60s–64.5s refresh prevents 100+ TVs from stampeding the API simultaneously
    const refreshTimer = setInterval(() => {
      void syncManifest(deviceToken);
    }, 60_000 + jitter);
    return () => {
      clearTimeout(initialTimer);
      clearInterval(refreshTimer);
    };
  }, [deviceToken, syncManifest]);

  // 4B. Instant Supabase Realtime Listener (<2s Emergency Overrides, Playlist Updates & Snapshots)
  useEffect(() => {
    if (!deviceToken || !isSupabaseConfigured()) return;

    try {
      const supabase = createSupabaseBrowserClient();
      const channel = supabase
        .channel("crown-canvas-fleet")
        .on("broadcast", { event: "manifest_refresh" }, () => {
          // Stagger non-emergency fleet refreshes by 300ms-2800ms so 100 TVs never hit DB at the exact same millisecond
          const delay = 300 + (deviceJitterMsRef.current % 2500);
          setTimeout(() => {
            void syncManifest(deviceToken, true);
          }, delay);
        })
        .on("broadcast", { event: "emergency_override" }, () => {
          void syncManifest(deviceToken, true);
        })
        .on("broadcast", { event: "screen_removed" }, ({ payload }) => {
          if (
            payload?.screenId &&
            manifest?.screen?.id &&
            payload.screenId === manifest.screen.id
          ) {
            resetLocalPairing();
          }
        })
        .on("broadcast", { event: "screen_command" }, ({ payload }) => {
          if (
            payload?.screenId &&
            manifest?.screen?.id &&
            payload.screenId === manifest.screen.id
          ) {
            const cmdId =
              typeof payload.commandId === "string" ? payload.commandId : null;
            if (!claimCommandOnce(cmdId)) return;

            const ackImmediately = async () => {
              if (!cmdId) return;
              const timeout = createTimeoutSignal(1500);
              try {
                await fetch("/api/player/heartbeat", {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${deviceToken}`,
                  },
                  body: JSON.stringify({
                    executedCommandIds: [cmdId],
                  }),
                  signal: timeout.signal,
                });
              } catch {
                // Non-fatal
              } finally {
                timeout.cleanup();
              }
            };

            if (payload.command === "identify") {
              void ackImmediately();
              setIdentifyBanner(true);
              setTimeout(() => setIdentifyBanner(false), 10_000);
            } else if (payload.command === "restart_player") {
              // Real Hard Restart: flushes stale SW shell cache & loads latest Vercel player build
              void ackImmediately().finally(() => {
                void runHardRestart();
              });
            } else if (payload.command === "reload") {
              // Fullscreen-preserving, zero-blackout Soft Reload
              void ackImmediately().finally(() => {
                void runSeamlessReload(deviceToken);
              });
            } else if (payload.command === "clear_cache") {
              // Atomic Shadow Cache Clear: wipes & re-downloads in background with zero black screen
              void ackImmediately().finally(() => {
                void runAtomicClearCache(deviceToken);
              });
            } else if (payload.command === "screenshot") {
              void ackImmediately().then(() =>
                captureAndUploadSnapshot(deviceToken)
              );
            }
          }
        })
        .subscribe();

      return () => {
        void supabase.removeChannel(channel);
      };
    } catch {
      return;
    }
  }, [
    deviceToken,
    manifest?.screen?.id,
    syncManifest,
    runSeamlessReload,
    runHardRestart,
    runAtomicClearCache,
    resetLocalPairing,
    captureAndUploadSnapshot,
  ]);

  // 5. Uninterrupted 25s heartbeat + remote commands (ref-isolated so downloads/manifest refreshes
  // NEVER cancel or reset the heartbeat timer — eliminating false Degraded/Offline in Fleet!)
  const heartbeatActionsRef = useRef({
    runAtomicClearCache,
    runSeamlessReload,
    runHardRestart,
    captureAndUploadSnapshot,
  });
  useEffect(() => {
    heartbeatActionsRef.current = {
      runAtomicClearCache,
      runSeamlessReload,
      runHardRestart,
      captureAndUploadSnapshot,
    };
  }, [runAtomicClearCache, runSeamlessReload, runHardRestart, captureAndUploadSnapshot]);

  useEffect(() => {
    if (!deviceToken) return;

    const sendHeartbeat = async () => {
      try {
        const sp = syncProgressRef.current;
        const res = await fetch("/api/player/heartbeat", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${deviceToken}`,
          },
          body: JSON.stringify({
            status: "online",
            cacheStatus: sp.status,
            cachedAssetCount: sp.cachedCount,
            storageUsedMb: sp.storageUsedMb,
            appVersion: PLAYER_BUILD_VERSION,
            resolution: `${window.screen.width}x${window.screen.height}`,
            currentItemTitle: currentItemTitleRef.current,
            executedCommandIds: pendingCommandAckRef.current,
          }),
        });
        pendingCommandAckRef.current = [];

        if (res.status === 401) {
          resetLocalPairing();
          return;
        }
        if (!res.ok) return;
        const data = await res.json();
        const commands = (data.commands ?? []) as Array<{
          id: string;
          command: string;
        }>;

        const actions = heartbeatActionsRef.current;
        for (const cmd of commands) {
          if (!claimCommandOnce(cmd.id)) continue;
          if (cmd.command === "identify") {
            setIdentifyBanner(true);
            setTimeout(() => setIdentifyBanner(false), 10_000);
          } else if (cmd.command === "clear_cache") {
            await actions.runAtomicClearCache(deviceToken);
          } else if (cmd.command === "screenshot") {
            await actions.captureAndUploadSnapshot(deviceToken);
          } else if (cmd.command === "restart_player") {
            await actions.runHardRestart();
          } else if (cmd.command === "reload") {
            await actions.runSeamlessReload(deviceToken);
          }
        }
      } catch {
        // Offline — skip heartbeat silently
      }
    };

    const jitter = deviceJitterMsRef.current;
    const initialHb = setTimeout(() => {
      void sendHeartbeat();
    }, 1500 + (jitter % 2000));
    const hbTimer = setInterval(sendHeartbeat, 25_000 + (jitter % 2500));

    const onNetworkRestore = () => {
      void sendHeartbeat();
    };
    const onTabVisible = () => {
      if (document.visibilityState === "visible") {
        void sendHeartbeat();
      }
    };

    // Report instant offline status when TV tab/browser closes cleanly so Fleet & Pairing
    // reflects disconnected displays immediately instead of waiting for the 90s timeout.
    const reportOfflineOnClose = () => {
      try {
        void fetch("/api/player/heartbeat", {
          method: "POST",
          keepalive: true,
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${deviceToken}`,
          },
          body: JSON.stringify({
            status: "offline",
            currentItemTitle: currentItemTitleRef.current,
          }),
        });
      } catch {
        // Ignore teardown errors
      }
    };
    window.addEventListener("pagehide", reportOfflineOnClose);
    window.addEventListener("online", onNetworkRestore);
    document.addEventListener("visibilitychange", onTabVisible);

    return () => {
      clearTimeout(initialHb);
      clearInterval(hbTimer);
      window.removeEventListener("pagehide", reportOfflineOnClose);
      window.removeEventListener("online", onNetworkRestore);
      document.removeEventListener("visibilitychange", onTabVisible);
    };
  }, [deviceToken, resetLocalPairing]);

  // 5B. Proof-of-Play Telemetry Queue & Batch Flush (45s)
  useEffect(() => {
    if (!deviceToken) return;

    const flushTelemetry = async () => {
      const raw = safeLocalGet("crown_canvas_telemetry_queue");
      if (!raw) return;
      try {
        const queued = JSON.parse(raw) as Array<{
          playlistId?: string | null;
          mediaAssetId?: string | null;
          quickPostId?: string | null;
          startedAt: string;
          durationPlayedSeconds: number;
          completed: boolean;
        }>;
        if (!Array.isArray(queued) || queued.length === 0) return;

        const batch = queued.slice(0, 50);
        const res = await fetch("/api/player/telemetry", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${deviceToken}`,
          },
          body: JSON.stringify({ items: batch }),
        });
        if (res.ok || res.status === 400) {
          const remaining = queued.slice(batch.length);
          safeLocalSet(
            "crown_canvas_telemetry_queue",
            JSON.stringify(remaining)
          );
        }
      } catch {
        // Offline: keep queued plays in localStorage until back online
      }
    };

    const telTimer = setInterval(flushTelemetry, 45_000);
    return () => clearInterval(telTimer);
  }, [deviceToken]);

  // 6. Active playlist items (stable references across renders to avoid resetting effects/timers)
  const activeItems: PlayerItem[] = demoMode
    ? DEMO_PLAYER_ITEMS
    : (manifest?.items ?? EMPTY_PLAYER_ITEMS);

  const safeIndex =
    activeItems.length > 0 ? currentIndex % activeItems.length : 0;
  const currentItem = activeItems.length > 0 ? activeItems[safeIndex] : null;
  const nextIndex =
    activeItems.length > 1 ? (safeIndex + 1) % activeItems.length : null;
  const nextItem = nextIndex !== null ? activeItems[nextIndex] : null;

  const currentContentKey = getStableSlideContentKey(currentItem);
  const currentMediaKey =
    currentItem?.kind === "media_asset"
      ? `${currentItem.assetId}:${currentItem.sha256Checksum}`
      : null;
  const currentSecondaryMediaKey =
    currentItem?.kind === "media_asset" &&
    currentItem.secondaryAssetId &&
    currentItem.secondaryPublicUrl
      ? `${currentItem.secondaryAssetId}:${currentItem.secondarySha256Checksum || currentItem.secondaryAssetId}`
      : null;
  const nextMediaKey =
    nextItem?.kind === "media_asset"
      ? `${nextItem.assetId}:${nextItem.sha256Checksum}`
      : null;
  const nextSecondaryMediaKey =
    nextItem?.kind === "media_asset" &&
    nextItem.secondaryAssetId &&
    nextItem.secondaryPublicUrl
      ? `${nextItem.secondaryAssetId}:${nextItem.secondarySha256Checksum || nextItem.secondaryAssetId}`
      : null;

  useEffect(() => {
    currentItemIdRef.current = currentItem?.id ?? null;
    currentContentKeyRef.current = currentContentKey;
    currentMediaKeyRef.current = currentMediaKey;
    currentItemTitleRef.current = currentItem?.title ?? null;
  }, [currentItem?.id, currentContentKey, currentMediaKey, currentItem?.title]);

  // Capture a lightweight 480x270 freeze-frame right before switching away from a video
  // on desktop/Mini PCs (skipped on native Smart TV browsers to avoid GPU-to-CPU canvas stalls).
  const isTvBrowserState = tvProfile.isTvBrowser;
  const captureVideoFreezeFrame = useCallback(
    (video: HTMLVideoElement | null) => {
      if (isTvBrowserState) return;
      if (!video || video.readyState < 2 || video.videoWidth <= 0) return;
      try {
        const c = document.createElement("canvas");
        c.width = 480;
        c.height = 270;
        const ctx = c.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(video, 0, 0, 480, 270);
        setVideoFreezeFrame(c.toDataURL("image/jpeg", 0.7));
      } catch {
        // Ignore cross-origin tainted frames silently
      }
    },
    [isTvBrowserState]
  );

  const currentPlaybackUrl =
    currentItem?.kind === "media_asset"
      ? (currentMediaKey ? slotUrls[currentMediaKey] : undefined) ||
      currentItem.publicUrl
      : null;
  const currentSecondaryPlaybackUrl =
    currentItem?.kind === "media_asset" && currentItem.secondaryPublicUrl
      ? (currentSecondaryMediaKey
          ? slotUrls[currentSecondaryMediaKey]
          : undefined) || currentItem.secondaryPublicUrl
      : null;

  // Revoke any remaining blob: URLs on unmount
  useEffect(() => {
    const blobs = blobUrlsRef.current;
    return () => {
      for (const u of blobs.values()) {
        URL.revokeObjectURL(u);
      }
      blobs.clear();
    };
  }, []);

  // Zero-delay 2-slot double-buffer blob: URL promotion (promotes pre-warmed [next] -> [current]
  // instantaneously without re-reading disk, while revoking anything outside the 2-slot window)
  useEffect(() => {
    let active = true;

    async function hydrateSlots() {
      const keepKeys = new Set<string>();
      const targets: Array<{
        key: string;
        ref: ManifestAssetRef;
      }> = [];

      const pushTarget = (key: string, ref: ManifestAssetRef) => {
        if (keepKeys.has(key)) return;
        keepKeys.add(key);
        targets.push({ key, ref });
      };

      if (currentItem?.kind === "media_asset" && currentMediaKey) {
        pushTarget(currentMediaKey, {
          assetId: currentItem.assetId,
          sha256Checksum: currentItem.sha256Checksum,
          publicUrl: currentItem.publicUrl,
          mimeType: currentItem.mimeType,
          mediaType: currentItem.mediaType,
        });
        if (
          currentSecondaryMediaKey &&
          currentItem.secondaryAssetId &&
          currentItem.secondaryPublicUrl
        ) {
          pushTarget(currentSecondaryMediaKey, {
            assetId: currentItem.secondaryAssetId,
            sha256Checksum:
              currentItem.secondarySha256Checksum ||
              currentItem.secondaryAssetId,
            publicUrl: currentItem.secondaryPublicUrl,
            mimeType: currentItem.mimeType || "image/webp",
            mediaType: "image",
          });
        }
      }
      // Only pre-hydrate lightweight images/PDFs in the `next` slot — NEVER allocate a second
      // 30-45 MB video Blob in RAM simultaneously (prevents browser OOM crashes across all devices!).
      if (
        nextItem?.kind === "media_asset" &&
        nextMediaKey &&
        nextItem.mediaType !== "video"
      ) {
        pushTarget(nextMediaKey, {
          assetId: nextItem.assetId,
          sha256Checksum: nextItem.sha256Checksum,
          publicUrl: nextItem.publicUrl,
          mimeType: nextItem.mimeType,
          mediaType: nextItem.mediaType,
        });
        if (
          nextSecondaryMediaKey &&
          nextItem.secondaryAssetId &&
          nextItem.secondaryPublicUrl
        ) {
          pushTarget(nextSecondaryMediaKey, {
            assetId: nextItem.secondaryAssetId,
            sha256Checksum:
              nextItem.secondarySha256Checksum || nextItem.secondaryAssetId,
            publicUrl: nextItem.secondaryPublicUrl,
            mimeType: nextItem.mimeType || "image/webp",
            mediaType: "image",
          });
        }
      }

      const skipVideoCaching = tvProfileRef.current.streamVideosDirect;
      const nextMap: Record<string, string> = {};
      for (const { key, ref } of targets) {
        if (skipVideoCaching && ref.mediaType === "video") {
          nextMap[key] = ref.publicUrl;
          continue;
        }
        const existingBlob = blobUrlsRef.current.get(key);
        if (existingBlob) {
          nextMap[key] = existingBlob;
          continue;
        }
        const res = await resolveAssetPlaybackUrl(ref, { skipVideoCaching });
        if (!active) {
          if (res.isBlob) URL.revokeObjectURL(res.url);
          return;
        }
        if (res.isBlob) {
          blobUrlsRef.current.set(key, res.url);
        }
        nextMap[key] = res.url;
      }

      // Evict & revoke any blob URLs no longer in the active [current, next] window
      for (const [k, url] of blobUrlsRef.current.entries()) {
        if (!keepKeys.has(k)) {
          URL.revokeObjectURL(url);
          blobUrlsRef.current.delete(k);
        }
      }

      if (!active) return;
      setSlotUrls((prev) => {
        // CRITICAL: Never swap an actively playing <video>'s src mid-playback (e.g. https -> blob:)
        // because changing src mid-clip tears down the hardware decoder and causes a black screen.
        // Keep whatever URL the active video is already playing on; cached blob: takes over next loop!
        const videoEl = activeVideoRef.current;
        const videoIsActivelyPlaying = Boolean(
          currentMediaKey &&
          videoEl &&
          videoEl.readyState >= 2 &&
          !videoEl.ended &&
          videoEl.currentSrc
        );
        const safeNextMap: Record<string, string> = { ...nextMap };
        if (videoIsActivelyPlaying && currentMediaKey) {
          if (prev[currentMediaKey]) {
            safeNextMap[currentMediaKey] = prev[currentMediaKey];
          } else {
            delete safeNextMap[currentMediaKey];
          }
        }

        const prevKeys = Object.keys(prev);
        const nextKeys = Object.keys(safeNextMap);
        if (
          prevKeys.length === nextKeys.length &&
          nextKeys.every((k) => prev[k] === safeNextMap[k])
        ) {
          return prev;
        }
        return safeNextMap;
      });
      if (currentMediaKey) {
        setHydratedMediaKey(currentMediaKey);
      }
    }

    // Safety ceiling: never wait more than 250ms for Cache Storage lookup before mounting video
    const fallbackTimer = currentMediaKey
      ? setTimeout(() => {
          if (active) setHydratedMediaKey(currentMediaKey);
        }, 250)
      : null;

    void hydrateSlots();
    return () => {
      active = false;
      if (fallbackTimer) clearTimeout(fallbackTimer);
    };
  }, [
    currentItem,
    nextItem,
    currentMediaKey,
    currentSecondaryMediaKey,
    nextMediaKey,
    nextSecondaryMediaKey,
    syncProgress.cachedCount,
  ]);

  const toggleMuted = useCallback(() => {
    if (audioBlocked) {
      setAudioBlocked(false);
      setIsMuted(false);
      safeLocalSet(STORAGE_MUTED_KEY, "false");
      const video = activeVideoRef.current;
      if (video) {
        video.muted = false;
        video.volume = 1;
        void video.play().catch(() => { });
      }
      return;
    }

    setIsMuted((prev) => {
      const next = !prev;
      safeLocalSet(STORAGE_MUTED_KEY, String(next));
      const video = activeVideoRef.current;
      if (video) {
        video.muted = next;
        video.volume = 1;
        if (!next) {
          void video.play().catch(() => { });
        }
      }
      return next;
    });
  }, [audioBlocked]);

  const toggleFullscreen = useCallback(() => {
    const container = playerContainerRef.current;
    if (!container) return;
    setShowRemoteHint(false);
    if (getFullscreenElement()) {
      void exitElementFullscreen();
    } else {
      void requestElementFullscreen(container);
    }
  }, []);

  const revealRemoteHud = useCallback(() => {
    setRemoteHudVisible(true);
    if (remoteHudTimerRef.current) clearTimeout(remoteHudTimerRef.current);
    remoteHudTimerRef.current = setTimeout(() => {
      setRemoteHudVisible(false);
    }, 8000);
  }, []);

  useEffect(() => {
    return () => {
      if (remoteHudTimerRef.current) clearTimeout(remoteHudTimerRef.current);
    };
  }, []);

  // Keep fullscreen locked to the outer player container (never a child <video>)
  // with a 2.5s cooldown so Smart TV browsers never re-flash "FULLSCREEN [X]" on slide changes.
  useEffect(() => {
    const onFullscreenChange = () => {
      const fsEl = getFullscreenElement();
      const container = playerContainerRef.current;
      if (fsEl && container && fsEl !== container && container.contains(fsEl)) {
        const now = Date.now();
        if (now - lastFsPromoteRef.current > 2500) {
          lastFsPromoteRef.current = now;
          void exitElementFullscreen().then(() =>
            requestElementFullscreen(container)
          );
        }
        return;
      }
      setIsFullscreen(Boolean(fsEl));
      if (fsEl) setShowRemoteHint(false);
    };
    return addFullscreenChangeListener(onFullscreenChange);
  }, []);

  // Stable content-based key (`assetId:sha256`) so publishing edits to an existing playlist
  // (which regenerates `playlist_items.id` UUIDs) NEVER unmounts or blacks out a playing <video>!
  const activeVideoContentKey =
    currentItem?.kind === "media_asset" && currentItem.mediaType === "video"
      ? `${currentItem.assetId}:${currentItem.sha256Checksum}`
      : null;

  // Keep mute state synced on the active <video> without tearing down its decoder
  useEffect(() => {
    const video = activeVideoRef.current;
    if (!video || !activeVideoContentKey) return;
    video.muted = isMuted || audioBlocked;
    video.volume = 1;
  }, [activeVideoContentKey, isMuted, audioBlocked]);

  // Track video stage dimensions so shrink-wrapped <video> fills the exact aspect cleanly
  // (zero Chrome/Smart TV internal black letterbox stripes!)
  useEffect(() => {
    const el = videoStageRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setStageAspect(rect.width / rect.height);
      }
    };
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [activeVideoContentKey]);

  // Bright-Frame Luminance-Verified One-Shot Ambilight (Desktop uncropped letterbox ONLY).
  // Skips Frame 0 black fade-ins (samples once when average pixel luminance > 35) and is
  // completely disabled on native Smart TV browsers & full-height cover videos so Windows
  // DirectComposition & Smart TV AVPlay hardware overlays stay 100% razor-sharp!
  const effectiveStageBackdrop = manifest?.playlist?.stageBackdrop ?? "ambient_blur";
  const effectiveMediaFitMode = manifest?.playlist?.mediaFitMode ?? "smart_fill";

  const sampleStaticVideoAmbilight = useCallback(
    (video: HTMLVideoElement | null, contentKey: string) => {
      if (
        isTvBrowserState ||
        effectiveStageBackdrop !== "ambient_blur" ||
        ambilightSampledKeyRef.current === contentKey
      ) {
        return;
      }
      const canvas = ambilightCanvasRef.current;
      if (!video || !canvas || video.readyState < 2 || video.videoWidth <= 0) {
        return;
      }
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      try {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let lumaSum = 0;
        const count = pixels.length / 4;
        for (let i = 0; i < pixels.length; i += 4) {
          lumaSum += 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
        }
        const avgLuma = count > 0 ? lumaSum / count : 0;
        if (avgLuma >= 35) {
          ambilightSampledKeyRef.current = contentKey;
          setAmbilightActive(true);
        } else {
          // Frame 0 black fade-in detected — keep bright matte instead of dark bars!
          setAmbilightActive(false);
        }
      } catch {
        setAmbilightActive(false);
      }
    },
    [effectiveStageBackdrop, isTvBrowserState]
  );

  // Self-Healing Video Playback Watchdog (Samsung Tizen, LG webOS, Hisense, Sony & Mini PCs):
  // If any specific video hangs on a black frame or decoder stall without firing `ended`/`error`,
  // tries 1 clean in-place reload at 8s stuck, and auto-skips to the next slide at 14s so ONE
  // bad/stalled clip can NEVER freeze or crash an unattended showroom display!
  useEffect(() => {
    if (!activeVideoContentKey || videoManualPaused) return;

    let lastTime = -1;
    let stuckTicks = 0;
    let recoveredOnce = false;
    let elapsedTicks = 0;
    const maxPlaySeconds = Math.max(
      (currentItem?.durationSeconds || 60) * 2.5,
      360
    );

    const watchdog = setInterval(() => {
      const video = activeVideoRef.current;
      if (!video) return;
      elapsedTicks += 1;

      // Hard safety ceiling for multi-item playlists (corrupt MP4 duration guard)
      if (activeItems.length > 1 && elapsedTicks * 3 > maxPlaySeconds) {
        setVideoManualPaused(false);
        setCurrentIndex((prev) => (prev + 1) % Math.max(1, activeItems.length));
        return;
      }

      const ct = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      const isProgressing = !video.paused && video.readyState >= 2 && ct > lastTime + 0.05;

      if (isProgressing) {
        lastTime = ct;
        stuckTicks = 0;
        return;
      }

      stuckTicks += 1;

      // ~9s stuck: try one clean in-place decoder nudge/reload
      if (stuckTicks === 3 && !recoveredOnce) {
        recoveredOnce = true;
        reportPlayerDiagnostic({
          eventType: "watchdog_recovery",
          severity: "warning",
          errorMessage: `Video stalled at ${ct.toFixed(1)}s (readyState=${video.readyState}) — attempting decoder reload`,
        });
        try {
          const resumeAt = ct > 0.5 ? ct : 0;
          video.load();
          if (resumeAt > 0) {
            video.currentTime = resumeAt;
          }
          void video.play().catch(() => { });
        } catch {
          // Proceed to auto-skip on next check if recovery throws
        }
        return;
      }

      // ~15s stuck: release hung hardware decoder & advance smoothly to next slide
      if (stuckTicks >= 5) {
        reportPlayerDiagnostic({
          eventType: "watchdog_skip",
          severity: "critical",
          errorMessage: `Video remained hung at ${ct.toFixed(1)}s after recovery — flushed decoder & skipped slide`,
        });
        try {
          video.pause();
          video.removeAttribute("src");
          video.load();
        } catch {
          // Ignore older TV cleanup errors
        }
        setVideoManualPaused(false);
        if (activeItems.length > 1) {
          setCurrentIndex((prev) => (prev + 1) % activeItems.length);
        } else {
          // Single-video loop: re-trigger fresh play attempt cleanly
          stuckTicks = 0;
          recoveredOnce = false;
          if (currentPlaybackUrl) {
            video.src = currentPlaybackUrl;
            video.load();
            void video.play().catch(() => { });
          }
        }
      }
    }, 3000);

    return () => clearInterval(watchdog);
  }, [
    activeVideoContentKey,
    videoManualPaused,
    activeItems.length,
    currentItem?.durationSeconds,
    currentPlaybackUrl,
    reportPlayerDiagnostic,
  ]);

  // Buffer-Ready (`canplay`) Synced Autoplay on ONE persistent <video> node:
  // 1. Reusing one DOM node prevents Smart TV browsers from flashing "FULLSCREEN [X]" overlays.
  // 2. Waiting for `readyState >= 3` (`canplay`) before starting prevents Frame 0 audio jump-ahead
  //    and subsequent "fast lips" catch-up across Windows HDMI TVs, Mini PCs & laptops.
  useEffect(() => {
    const video = activeVideoRef.current;
    if (!video || !activeVideoContentKey) {
      return;
    }

    let cancelled = false;
    let playStarted = false;

    // Enforce strict inline playback across Tizen, webOS, Android TV WebView & Silk browsers
    video.setAttribute("webkit-playsinline", "true");
    video.setAttribute("x5-playsinline", "true");
    video.setAttribute("x-webkit-airplay", "deny");
    video.volume = 1;
    video.muted = isMuted;

    const attemptPlay = async () => {
      if (cancelled || playStarted) return;
      playStarted = true;
      try {
        await video.play();
        if (!cancelled && !isMuted) {
          setAudioBlocked(false);
        }
      } catch (err) {
        if (cancelled) return;
        const errName = err instanceof DOMException ? err.name : "";
        if (errName === "AbortError") {
          playStarted = false;
          return;
        }
        if (!isMuted && errName === "NotAllowedError") {
          video.muted = true;
          setAudioBlocked(true);
          try {
            await video.play();
          } catch {
            // Ignore secondary play errors
          }
        }
      }
    };

    const onCanPlayReady = () => {
      void attemptPlay();
    };

    let safetyTimer: ReturnType<typeof setTimeout> | null = null;
    if (video.readyState >= 3) {
      void attemptPlay();
    } else {
      video.addEventListener("canplay", onCanPlayReady, { once: true });
      safetyTimer = setTimeout(() => {
        void attemptPlay();
      }, 1200);
    }

    return () => {
      cancelled = true;
      if (safetyTimer) clearTimeout(safetyTimer);
      video.removeEventListener("canplay", onCanPlayReady);
      try {
        video.pause();
      } catch {
        // Ignore pause errors on older TV engines
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeVideoContentKey, currentPlaybackUrl, corsFallbackKey]);

  // Explicitly release hardware H.264/HEVC video decoder when leaving video playback completely
  // (e.g. moving to an image/promo/recognition slide or unmounting) to keep Smart TV RAM flat.
  const isCurrentlyVideoSlide = Boolean(activeVideoContentKey);
  useEffect(() => {
    if (!isCurrentlyVideoSlide) return;
    const video = activeVideoRef.current;
    return () => {
      if (!video) return;
      try {
        video.pause();
        video.removeAttribute("src");
        video.load();
      } catch {
        // Ignore cleanup errors on older TV engines
      }
    };
  }, [isCurrentlyVideoSlide]);

  // Ambient Background Music Engine (Cloudflare R2 MP3/AAC) with Smart Auto-Ducking:
  // Plays softly during silent images, agency Promotions, Studio slides & Employee Spotlights/Walls,
  // and automatically pauses whenever a Video, Web stream, Emergency Broadcast, Standby, or Mute is active.
  useEffect(() => {
    const audio = bgAudioRef.current;
    if (!audio) return;

    const itemIsSilentVisual =
      Boolean(currentItem) &&
      (currentItem?.kind === "quick_post" ||
        currentItem?.kind === "employee_recognition" ||
        currentItem?.kind === "employee_recognition_wall" ||
        (currentItem?.kind === "media_asset" &&
          (currentItem.mediaType === "image" || currentItem.mediaType === "pdf")));

    const blockedByState =
      demoMode ||
      Boolean(manifest?.screenPaused) ||
      Boolean(
        manifest?.emergencyOverride &&
        manifest.emergencyOverride.overrideKind !== "playlist"
      ) ||
      (isStandby && !standbyBypass) ||
      isMuted ||
      audioBlocked ||
      !itemIsSilentVisual;

    const effectiveUrl =
      currentItem?.audioTrackUrl?.trim() ||
      manifest?.playlist?.audioTrackUrl?.trim() ||
      null;
    const rawVol =
      currentItem?.audioVolumePercent ??
      manifest?.playlist?.audioVolumePercent ??
      35;
    const clampedVol = Math.max(0.05, Math.min(1, Number(rawVol) / 100));

    if (blockedByState || !effectiveUrl) {
      if (!audio.paused) {
        audio.pause();
      }
      return;
    }

    audio.volume = clampedVol;
    audio.muted = false;
    if (audio.dataset.trackUrl !== effectiveUrl) {
      audio.dataset.trackUrl = effectiveUrl;
      audio.src = effectiveUrl;
      audio.load();
    }
    void audio.play().catch((err) => {
      const errName = err instanceof DOMException ? err.name : "";
      if (errName === "NotAllowedError") {
        setAudioBlocked(true);
      }
    });
  }, [
    currentItem,
    demoMode,
    manifest?.screenPaused,
    manifest?.emergencyOverride,
    manifest?.playlist?.audioTrackUrl,
    manifest?.playlist?.audioVolumePercent,
    isStandby,
    standbyBypass,
    isMuted,
    audioBlocked,
  ]);

  // Self-Healing Video Stall Watchdog: recovers or skips frozen clips on flaky Smart TV Wi-Fi
  useEffect(() => {
    if (
      videoManualPaused ||
      currentItem?.kind !== "media_asset" ||
      currentItem.mediaType !== "video"
    ) {
      return;
    }

    let lastTime = -1;
    let stuckSeconds = 0;
    let nudged = false;

    const timer = setInterval(() => {
      const video = activeVideoRef.current;
      if (!video || videoManualPaused) return;

      const cur = video.currentTime;
      if (cur > lastTime + 0.05) {
        lastTime = cur;
        stuckSeconds = 0;
        nudged = false;
        return;
      }

      stuckSeconds += 5;

      // After 15s of no frame progress, try a gentle resume nudge
      if (stuckSeconds >= 15 && !nudged) {
        nudged = true;
        try {
          if (video.readyState >= 2 && Number.isFinite(video.duration) && cur + 0.25 < video.duration) {
            video.currentTime = cur + 0.15;
          }
          void video.play().catch(() => { });
        } catch {
          // Proceed to skip if still stuck
        }
        return;
      }

      // After 25s total stall, advance cleanly so the showroom TV never freezes
      if (stuckSeconds >= 25) {
        stuckSeconds = 0;
        nudged = false;
        if (activeItems.length > 1) {
          setCurrentIndex((prev) => (prev + 1) % activeItems.length);
        } else {
          try {
            video.currentTime = 0;
            void video.play().catch(() => { });
          } catch {
            // Ignore single-clip recovery error
          }
        }
      }
    }, 5000);

    return () => clearInterval(timer);
  }, [currentItem, safeIndex, activeItems.length, videoManualPaused]);

  // Automatically unlock video audio on the very first click/tap/keypress anywhere on /player
  useEffect(() => {
    if (!audioBlocked || isMuted) return;
    const unlockAudio = () => {
      const video = activeVideoRef.current;
      if (video) {
        video.muted = false;
        video.volume = 1;
        void video.play().catch(() => { });
      }
      setAudioBlocked(false);
    };
    window.addEventListener("pointerdown", unlockAudio, { once: true });
    window.addEventListener("keydown", unlockAudio, { once: true });
    return () => {
      window.removeEventListener("pointerdown", unlockAudio);
      window.removeEventListener("keydown", unlockAudio);
    };
  }, [audioBlocked, isMuted]);

  // Universal Smart TV Remote D-Pad & Keyboard Controls (Tizen, webOS, VIDAA, Android TV, PC)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const targetTag =
        e.target instanceof HTMLElement ? e.target.tagName : undefined;
      const action = mapRemoteKeyToAction({
        key: e.key,
        keyCode: e.keyCode,
        targetTagName: targetTag,
      });
      if (!action) return;

      if (action === "next" && activeItems.length > 1) {
        setVideoManualPaused(false);
        setCurrentIndex((prev) => (prev + 1) % activeItems.length);
      } else if (action === "prev" && activeItems.length > 1) {
        setVideoManualPaused(false);
        setCurrentIndex(
          (prev) => (prev - 1 + activeItems.length) % activeItems.length
        );
      } else if (action === "toggle_mute") {
        toggleMuted();
        revealRemoteHud();
      } else if (action === "toggle_fullscreen") {
        // Only hijack Enter/OK during active playback (not on Pairing screen)
        if (deviceToken || demoMode) {
          e.preventDefault();
          toggleFullscreen();
          revealRemoteHud();
        }
      } else if (action === "toggle_hud") {
        revealRemoteHud();
      } else if (action === "toggle_play_pause") {
        const video = activeVideoRef.current;
        if (video) {
          if (video.paused) {
            setVideoManualPaused(false);
            void video.play().catch(() => { });
          } else {
            setVideoManualPaused(true);
            video.pause();
          }
          revealRemoteHud();
        }
      } else if (action === "exit" && demoMode) {
        setDemoMode(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeItems.length,
    demoMode,
    deviceToken,
    toggleMuted,
    toggleFullscreen,
    revealRemoteHud,
  ]);

  // Record Proof-of-Play event into offline-safe queue whenever a slide finishes
  useEffect(() => {
    if (!deviceToken || !currentItem || demoMode) return;
    const startedAt = new Date().toISOString();
    const playlistId = manifest?.playlist?.id ?? null;

    return () => {
      const elapsedSec = Math.max(
        1,
        Math.round((Date.now() - new Date(startedAt).getTime()) / 1000)
      );
      try {
        const existingRaw = safeLocalGet("crown_canvas_telemetry_queue");
        const existing = existingRaw ? (JSON.parse(existingRaw) as unknown[]) : [];
        existing.push({
          playlistId,
          mediaAssetId:
            currentItem.kind === "media_asset" ? currentItem.assetId : null,
          quickPostId:
            currentItem.kind === "quick_post" ? currentItem.quickPostId : null,
          startedAt,
          durationPlayedSeconds: elapsedSec,
          completed: true,
        });
        safeLocalSet(
          "crown_canvas_telemetry_queue",
          JSON.stringify(existing.slice(-200))
        );
      } catch {
        // Ignore storage quota errors
      }
    };
  }, [deviceToken, currentItem, demoMode, manifest?.playlist?.id]);

  // Synchronized Multi-TV Showroom Playback ("Sync-Lock Mode"):
  // When enabled on the playlist, locks side-by-side showroom TVs to the exact same slide
  // and second using deterministic UTC cycle modulo math!
  const isSyncLocked = Boolean(
    !demoMode &&
      manifest?.playlist?.sidebarConfig?.syncPlayback &&
      activeItems.length > 1
  );

  useEffect(() => {
    if (!isSyncLocked) return;

    const alignToClock = () => {
      const serverNow = Date.now() + serverClockOffsetRef.current;
      const cursor = computeSyncedPlaybackCursor(activeItems, serverNow);
      setCurrentIndex((prev) =>
        prev === cursor.slideIndex ? prev : cursor.slideIndex
      );
    };

    alignToClock();
    const timer = setInterval(alignToClock, 2000);
    return () => clearInterval(timer);
  }, [isSyncLocked, activeItems]);

  // Advance timer for images and Quick Posts (videos advance via onEnded)
  useEffect(() => {
    if (!currentItem || isSyncLocked) return;
    if (
      currentItem.kind === "media_asset" &&
      currentItem.mediaType === "video"
    ) {
      return;
    }
    const ms = Math.max(5, currentItem.durationSeconds || 15) * 1000;
    const t = setTimeout(() => {
      setCurrentIndex((prev) => (prev + 1) % Math.max(1, activeItems.length));
    }, ms);
    return () => clearTimeout(t);
  }, [currentItem, activeItems.length, isSyncLocked]);

  const isPairingScreen = !deviceToken && !demoMode;
  const pairingCodeChars = (pairingCode || "------").slice(0, 6).split("");

  const slideDurationSec = Math.max(5, currentItem?.durationSeconds || 15);
  const isVideoSlide =
    currentItem?.kind === "media_asset" && currentItem.mediaType === "video";

  const zones = manifest?.layout?.zonesConfig ?? [];
  const sidebarZone = zones.find(
    (z) => z.role === "sidebar" || z.role === "qr_promo" || z.role === "weather_clock"
  );
  const hasSidebarZone = demoMode ? demoSplitView : Boolean(sidebarZone);
  const sidebarSide: "left" | "right" =
    sidebarZone && sidebarZone.xPercent === 0 ? "left" : "right";
  const hasTickerOnlyLayout =
    !hasSidebarZone &&
    (zones.some((z) => z.role === "ticker") ||
      Boolean(
        manifest?.playlist?.tickerText &&
        manifest.playlist.tickerText.trim().length > 0
      ));
  const hasMultiZoneLayout = hasSidebarZone;

  const displayMode = manifest?.screen?.displayMode ?? "";
  const rotationStyle: React.CSSProperties | undefined =
    displayMode === "portrait_rotate_90"
      ? {
        position: "fixed",
        top: "50%",
        left: "50%",
        width: "100vh",
        height: "100vw",
        transform: "translate(-50%, -50%) rotate(90deg)",
      }
      : displayMode === "portrait_rotate_270"
        ? {
          position: "fixed",
          top: "50%",
          left: "50%",
          width: "100vh",
          height: "100vw",
          transform: "translate(-50%, -50%) rotate(-90deg)",
        }
        : undefined;

  const isScreenPaused = !demoMode && Boolean(manifest?.screenPaused);
  const activeFullscreenBroadcast =
    manifest?.emergencyOverride &&
      manifest.emergencyOverride.overrideKind !== "playlist"
      ? manifest.emergencyOverride
      : null;
  const isEcoStandby =
    !demoMode &&
    !isScreenPaused &&
    !activeFullscreenBroadcast &&
    isStandby &&
    !standbyBypass &&
    Boolean(manifest?.branch);

  // 24/7 Unattended Memory Hygiene: after 6+ hours of continuous signage playback,
  // perform one clean page refresh ONLY while closed in Eco-Standby so Smart TV browsers
  // (Samsung Tizen, LG webOS, Hisense) begin every morning with zero RAM fragmentation.
  useEffect(() => {
    if (!isEcoStandby || !deviceToken) return;
    const uptimeMs =
      sessionStartedAtRef.current > 0
        ? Date.now() - sessionStartedAtRef.current
        : 0;
    if (uptimeMs >= 6 * 60 * 60 * 1000) {
      markPlayerSessionCleanExit();
      window.location.reload();
    }
  }, [isEcoStandby, deviceToken]);

  const mediaFitMode = effectiveMediaFitMode;
  const stageBackdrop = effectiveStageBackdrop;
  const stageBackdropClass =
    stageBackdrop === "crown_navy"
      ? "bg-gradient-to-br from-[#16306e] via-[#0f2354] to-[#0b1940]"
      : stageBackdrop === "showroom_light"
        ? "bg-gradient-to-br from-[#f8f7f4] via-[#ffffff] to-amber-50/60"
        : "bg-[#f4f6fa]";

  const isColdFirstBoot = Boolean(deviceToken && !demoMode && !manifest);

  const mainStageContent = isColdFirstBoot ? (
    <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#f8f7f4] via-white to-amber-50/50 p-12 text-center text-zinc-900">
      <div className="mb-5 rounded-2xl border border-zinc-200 bg-white px-6 py-3 shadow-md">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={CROWN_OFFICIAL_LOGO_URL}
          alt="Crown Paints"
          className="h-14 w-auto object-contain"
        />
      </div>
      <p className="text-xl font-bold tracking-tight text-zinc-900">
        Preparing Display Content
      </p>
      <p className="mt-1.5 text-xs text-zinc-500">
        {syncProgress.totalCount > 0
          ? `Saving media locally (${syncProgress.cachedCount}/${syncProgress.totalCount}) for zero-lag playback...`
          : "Connecting to Crown Canvas playlist..."}
      </p>
    </div>
  ) : !currentItem ? (
    <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#16306e] via-[#0f2354] to-[#0b1940] p-12 text-center text-white">
      <div className="mb-5 rounded-2xl bg-white px-6 py-3 shadow-xl">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={CROWN_OFFICIAL_LOGO_URL}
          alt="Crown Paints"
          className="h-14 w-auto object-contain"
        />
      </div>
      <h2 className="text-3xl font-black">
        {manifest?.screen.name || "Screen Paired"}
      </h2>
      <p className="mt-2 text-slate-300">
        Waiting for a playlist or schedule to be assigned in Crown Canvas CMS.
      </p>
    </div>
  ) : currentItem.kind === "employee_recognition_wall" ? (
    <EmployeeRecognitionWallSlide
      key={currentItem.id}
      page={currentItem.page}
      totalPages={currentItem.totalPages}
      totalEmployees={currentItem.totalEmployees}
      awardPeriodType={currentItem.awardPeriodType}
      awardPeriodLabel={currentItem.awardPeriodLabel}
      employees={currentItem.employees}
      orientation={manifest?.screen?.orientation ?? "landscape"}
    />
  ) : currentItem.kind === "employee_recognition" ? (
    <EmployeeSpotlightSlide
      key={currentItem.id}
      employeeName={currentItem.employeeName}
      locationName={currentItem.locationName}
      departmentName={currentItem.departmentName}
      awardPeriodType={currentItem.awardPeriodType}
      awardPeriodLabel={currentItem.awardPeriodLabel}
      citation={currentItem.citation}
      avatarStyle={currentItem.avatarStyle}
      avatarSeed={currentItem.avatarSeed}
      accentColor={currentItem.accentColor}
    />
  ) : currentItem.kind === "quick_post" ? (
    <QuickPostSlide
      key={currentItem.id}
      title={currentItem.title}
      departmentName={currentItem.departmentName}
      templateType={currentItem.templateType}
      config={currentItem.slideConfig}
      branchName={
        manifest?.branch?.name ||
        (demoMode ? "Nairobi Likoni Rd HQ & Showroom" : undefined)
      }
      countryCode={manifest?.country?.code || (demoMode ? "KE" : undefined)}
      screenId={!demoMode ? manifest?.screen?.id : undefined}
      branchId={!demoMode ? manifest?.branch?.id : undefined}
      quickPostId={!demoMode ? currentItem.quickPostId : undefined}
      qrSignatures={!demoMode ? manifest?.qrSignatures : undefined}
    />
  ) : currentItem.mediaType === "video" ? (
    (() => {
      const cachedSlotUrl = currentMediaKey ? slotUrls[currentMediaKey] : undefined;
      // Native Smart TV browsers stream directly from Cloudflare R2 ($0 egress, <12 MB RAM)
      // with zero local-cache lookup delay; Mini PCs wait up to ~40ms for local flash blob:.
      const isCacheLookupReady = tvProfile.streamVideosDirect
        ? true
        : Boolean(
            cachedSlotUrl || (currentMediaKey && hydratedMediaKey === currentMediaKey)
          );
      const videoSrc = tvProfile.streamVideosDirect
        ? currentItem.publicUrl
        : cachedSlotUrl || currentItem.publicUrl;
      const videoContentKey = `${currentItem.assetId}:${currentItem.sha256Checksum}`;
      const allowCors =
        corsFallbackKey !== videoContentKey &&
        shouldUseVideoCrossOrigin(
          videoSrc,
          typeof window !== "undefined" ? window.location.origin : undefined,
          undefined,
          tvProfile.isTvBrowser
        );
      const itemFitOverride = currentItem.displayFitMode;
      const videoFit = resolveVideoObjectFit({
        mediaFitMode,
        itemFitOverride,
        stageAspect,
        videoAspect,
      });
      const isFullCover = videoFit === "cover";
      const effectiveVideoBackdrop =
        itemFitOverride === "showroom_light"
          ? "showroom_light"
          : itemFitOverride === "ambient_blur"
            ? "ambient_blur"
            : stageBackdrop;
      const isFrameReady = videoFrameReadyKey === videoContentKey;

      return (
        <div
          ref={videoStageRef}
          className={`relative flex h-full w-full items-center justify-center overflow-hidden ${stageBackdropClass}`}
        >
          {/* Optional Bright-Frame Ambient Backdrop ONLY when uncropped (`contain`) on Desktop/Mini PC
              (never rendered behind full-height cover videos or on native Smart TVs, preserving
              native 1:1 DirectComposition & AVPlay hardware video overlay crispness!) */}
          {!isFullCover &&
            !tvProfile.isTvBrowser &&
            effectiveVideoBackdrop === "ambient_blur" && (
              <>
                <canvas
                  ref={ambilightCanvasRef}
                  width={48}
                  height={27}
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover blur-2xl saturate-125 brightness-100 transition-opacity duration-500 ${
                    ambilightActive ? "opacity-85" : "opacity-0"
                  }`}
                />
                <div className="pointer-events-none absolute inset-0 bg-white/15" />
              </>
            )}
          {!isFullCover && effectiveVideoBackdrop === "crown_navy" && (
            <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top,_rgba(56,189,248,0.18),_transparent_52%),radial-gradient(circle_at_bottom,_rgba(251,191,36,0.16),_transparent_52%)]" />
          )}

          {/* Freeze-Frame Handoff Underlay (Desktop/Mini PC only — skipped on Smart TVs for zero GPU overhead) */}
          {!tvProfile.isTvBrowser &&
            videoFreezeFrame &&
            (!isFrameReady || !isCacheLookupReady) && (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={videoFreezeFrame}
                alt=""
                aria-hidden="true"
                className={`pointer-events-none absolute inset-0 z-[5] h-full w-full ${
                  isFullCover ? "object-cover" : "object-contain"
                }`}
              />
            )}

          {/* Single Persistent Hardware-Overlay <video> Node:
              Direct h-full w-full + translateZ(0) with zero box-shadow/opacity-transition barriers
              lets Windows Chrome/Edge promote <video> to a native 1:1 DirectComposition overlay
              and lets Samsung Tizen / LG webOS / Hisense use native AVPlay hardware decoding! */}
          {isCacheLookupReady && (
            <video
              ref={activeVideoRef}
              key={allowCors ? "persistent-stage-video-cors" : "persistent-stage-video-plain"}
              src={videoSrc}
              style={{ transform: "translateZ(0)" }}
              className={`relative z-10 h-full w-full ${
                isFullCover ? "object-cover" : "object-contain"
              }`}
              autoPlay
              muted={isMuted || audioBlocked}
              playsInline
              preload="auto"
              crossOrigin={allowCors ? "anonymous" : undefined}
              disablePictureInPicture
              controlsList="nodownload nofullscreen"
              onContextMenu={(e) => e.preventDefault()}
              onDoubleClick={toggleFullscreen}
              loop={activeItems.length === 1}
              onLoadedMetadata={(e) => {
                const v = e.currentTarget;
                if (v.videoWidth > 0 && v.videoHeight > 0) {
                  setVideoAspect(v.videoWidth / v.videoHeight);
                }
                if (isSyncLocked && Number.isFinite(v.duration) && v.duration > 3) {
                  const cursor = computeSyncedPlaybackCursor(
                    activeItems,
                    Date.now() + serverClockOffsetRef.current
                  );
                  if (
                    cursor.offsetSeconds > 1.5 &&
                    cursor.offsetSeconds < v.duration - 1.5 &&
                    Math.abs(v.currentTime - cursor.offsetSeconds) > 1.5
                  ) {
                    try {
                      v.currentTime = cursor.offsetSeconds;
                    } catch {
                      // Ignore seek errors on older TV engines
                    }
                  }
                }
              }}
              onLoadedData={(e) => {
                setVideoFrameReadyKey(videoContentKey);
                if (!isFullCover) {
                  sampleStaticVideoAmbilight(e.currentTarget, videoContentKey);
                }
              }}
              onTimeUpdate={(e) => {
                // If Frame 0 was a black fade-in, sample once at t >= 1.5s for bright ambient backdrop
                if (
                  !isFullCover &&
                  !tvProfile.isTvBrowser &&
                  ambilightSampledKeyRef.current !== videoContentKey &&
                  e.currentTarget.currentTime >= 1.5
                ) {
                  sampleStaticVideoAmbilight(e.currentTarget, videoContentKey);
                }
              }}
              onCanPlay={(e) => {
                if (!videoManualPaused && e.currentTarget.paused) {
                  void e.currentTarget.play().catch(() => { });
                }
              }}
              onPlaying={() => {
                setVideoFrameReadyKey(videoContentKey);
              }}
              onEnded={(e) => {
                const v = e.currentTarget;
                captureVideoFreezeFrame(v);
                setVideoManualPaused(false);
                // On Samsung Tizen / LG webOS / Android TV (singleVideoDecoder), explicitly
                // flush native AVPlay hardware decoder surfaces between clips with a 150ms GC
                // pause so multi-video playlists NEVER leak RAM and crash at minute 2!
                if (tvProfile.singleVideoDecoder && activeItems.length > 1) {
                  try {
                    v.pause();
                    v.removeAttribute("src");
                    v.load();
                  } catch {
                    // Non-fatal
                  }
                  setTimeout(() => {
                    setCurrentIndex(
                      (prev) => (prev + 1) % Math.max(1, activeItems.length)
                    );
                  }, 150);
                  return;
                }
                setCurrentIndex(
                  (prev) => (prev + 1) % Math.max(1, activeItems.length)
                );
              }}
              onError={(e) => {
                const v = e.currentTarget;
                if (allowCors && !videoSrc.startsWith("blob:")) {
                  setCorsFallbackKey(videoContentKey);
                  return;
                }
                const mediaErrCode = v.error?.code;
                const errLabel =
                  mediaErrCode === 1
                    ? "MEDIA_ERR_ABORTED"
                    : mediaErrCode === 2
                      ? "MEDIA_ERR_NETWORK"
                      : mediaErrCode === 3
                        ? "MEDIA_ERR_DECODE"
                        : mediaErrCode === 4
                          ? "MEDIA_ERR_SRC_NOT_SUPPORTED"
                          : "MEDIA_ERR_UNKNOWN";
                postPlayerDiagnosticEvent({
                  eventType: "video_error",
                  severity: "critical",
                  platformLabel: tvProfile.label,
                  assetTitle: currentItem.title,
                  assetUrl: currentItem.publicUrl,
                  errorCode: errLabel,
                  errorMessage: `${errLabel}: ${v.error?.message || "Browser could not decode or stream video"}`,
                  videoEl: v,
                });
                captureVideoFreezeFrame(v);
                setVideoManualPaused(false);
                if (tvProfile.singleVideoDecoder) {
                  try {
                    v.pause();
                    v.removeAttribute("src");
                    v.load();
                  } catch {
                    // Non-fatal
                  }
                }
                setCurrentIndex(
                  (prev) => (prev + 1) % Math.max(1, activeItems.length)
                );
              }}
            />
          )}
        </div>
      );
    })()
  ) : currentItem.mediaType === "pdf" ? (
    <PdfSignageViewer
      key={currentItem.id}
      url={currentPlaybackUrl || currentItem.publicUrl}
      title={currentItem.title}
      durationSeconds={currentItem.durationSeconds}
      stageBackdrop={
        currentItem.displayFitMode === "showroom_light"
          ? "showroom_light"
          : stageBackdrop
      }
    />
  ) : currentItem.mediaType === "web_url" ? (
    <iframe
      key={currentItem.id}
      src={currentItem.publicUrl}
      title={currentItem.title}
      className="h-full w-full border-0 bg-white"
      allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
      allowFullScreen
      referrerPolicy="no-referrer-when-downgrade"
    />
  ) : (() => {
    /* Orientation-Aware Image / Promotion / Multi-Page Newsletter Stage:
       - `magazine_spread` (2-page side-by-side editorial spread): ~95% width fill, zero cropping!
       - `widescreen_pan` (zoomed 88% width slow vertical GPU glide): 2x larger readable text!
       - Landscape images (aspect >= 1.35): display naturally full-frame with zero alteration.
       - Portrait / A4 / Square posters (aspect < 1.35): bright color-bleed blur or clean gallery matte. */
    const imgKey = currentMediaKey || currentItem.id;
    const imgSrc = currentPlaybackUrl || currentItem.publicUrl;
    const itemFitOverride = currentItem.displayFitMode;

    // 1. Wide 2-Page Magazine Spread (e.g. Pages 1–2 side-by-side)
    if (
      itemFitOverride === "magazine_spread" &&
      currentSecondaryPlaybackUrl
    ) {
      return (
        <div
          key={currentItem.id}
          className="animate-crown-slide relative flex h-full w-full items-center justify-center overflow-hidden bg-[#eef1f6] p-[calc(0.85*var(--u,1vw))]"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={imgSrc}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full scale-110 object-cover opacity-30 blur-2xl"
          />
          <div className="relative z-10 flex h-full w-full items-center justify-center gap-[calc(0.75*var(--u,1vw))]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={imgSrc}
              alt={`${currentItem.title} — Left Page`}
              className="h-full max-h-full max-w-[49%] w-auto rounded-[calc(0.35*var(--u,1vw))] bg-white object-contain ring-1 ring-zinc-300/80 shadow-[0_12px_32px_rgba(15,23,42,0.16)]"
            />
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={currentSecondaryPlaybackUrl}
              alt={`${currentItem.title} — Right Page`}
              className="h-full max-h-full max-w-[49%] w-auto rounded-[calc(0.35*var(--u,1vw))] bg-white object-contain ring-1 ring-zinc-300/80 shadow-[0_12px_32px_rgba(15,23,42,0.16)]"
            />
          </div>
          {currentItem.pageRangeLabel && (
            <span className="pointer-events-none absolute bottom-[calc(0.7*var(--u,1vw))] right-[calc(0.9*var(--u,1vw))] z-20 rounded-full bg-zinc-950/75 px-[calc(0.65*var(--u,1vw))] py-[calc(0.22*var(--u,1vw))] text-[calc(0.62*var(--u,1vw))] font-semibold tracking-wide text-white">
              {currentItem.pageRangeLabel}
            </span>
          )}
        </div>
      );
    }

    // 2. Widescreen Auto-Scroll (Zoomed 88% width with smooth top-to-bottom GPU glide)
    if (itemFitOverride === "widescreen_pan") {
      return (
        <WidescreenPanImage
          key={currentItem.id}
          src={imgSrc}
          alt={currentItem.title}
          durationSeconds={currentItem.durationSeconds}
          pageRangeLabel={currentItem.pageRangeLabel}
        />
      );
    }

    const detectedAspect = imageAspects[imgKey];
    const isNaturalLandscape =
      typeof detectedAspect === "number" && detectedAspect >= 1.35;
    const useEdgeCover =
      itemFitOverride === "edge_cover" ||
      (itemFitOverride !== "ambient_blur" &&
        itemFitOverride !== "showroom_light" &&
        itemFitOverride !== "magazine_spread" &&
        mediaFitMode === "edge_cover");
    const effectiveImgBackdrop =
      itemFitOverride === "showroom_light"
        ? "showroom_light"
        : itemFitOverride === "ambient_blur"
          ? "ambient_blur"
          : stageBackdrop;
    const showVibrantBlurBackdrop =
      !useEdgeCover &&
      effectiveImgBackdrop === "ambient_blur" &&
      !isNaturalLandscape;

    return (
      <div
        key={currentItem.id}
        className={`animate-crown-slide relative flex h-full w-full items-center justify-center overflow-hidden ${stageBackdropClass}`}
      >
        {showVibrantBlurBackdrop && (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={imgSrc}
              alt=""
              aria-hidden="true"
              className={`pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-100 brightness-95 saturate-125 ${
                tvProfile.isTvBrowser ? "blur-2xl" : "blur-3xl"
              }`}
            />
            <div
              className={`pointer-events-none absolute inset-0 bg-white/15 ${
                tvProfile.isTvBrowser ? "" : "backdrop-blur-xl"
              }`}
            />
          </>
        )}
        {effectiveImgBackdrop === "crown_navy" && !isNaturalLandscape && (
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top_right,_rgba(251,191,36,0.22),_transparent_52%),radial-gradient(circle_at_bottom_left,_rgba(56,189,248,0.22),_transparent_52%)]" />
        )}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={imgSrc}
          alt={currentItem.title}
          onLoad={(e) => {
            const nw = e.currentTarget.naturalWidth;
            const nh = e.currentTarget.naturalHeight;
            if (nw > 0 && nh > 0) {
              const ratio = nw / nh;
              setImageAspects((prev) =>
                prev[imgKey] === ratio ? prev : { ...prev, [imgKey]: ratio }
              );
            }
          }}
          className={`relative z-10 ${useEdgeCover
            ? "h-full w-full object-cover"
            : isNaturalLandscape
              ? "h-full w-full object-contain"
              : "h-full w-auto max-w-full object-contain ring-1 ring-white/40 shadow-[0_20px_60px_rgba(15,23,42,0.28)]"
            }`}
        />
        {currentItem.pageRangeLabel && (
          <span className="pointer-events-none absolute bottom-[calc(0.7*var(--u,1vw))] right-[calc(0.9*var(--u,1vw))] z-20 rounded-full bg-zinc-950/75 px-[calc(0.65*var(--u,1vw))] py-[calc(0.22*var(--u,1vw))] text-[calc(0.62*var(--u,1vw))] font-semibold tracking-wide text-white">
            {currentItem.pageRangeLabel}
          </span>
        )}
      </div>
    );
  })();

  return (
    <div
      ref={playerContainerRef}
      style={isPairingScreen ? undefined : rotationStyle}
      className={`relative h-screen w-screen overflow-hidden select-none ${isPairingScreen ? "bg-[#FAFAFA] text-zinc-950" : "bg-[#f4f6fa] text-white"
        } ${!isPairingScreen && cursorHidden ? "player-cursor-hidden" : ""}`}
    >
      {/* Persistent Background Music Engine (Auto-Ducks on Video/Broadcast/Standby) */}
      <audio
        ref={bgAudioRef}
        loop
        preload="auto"
        className="hidden"
        aria-hidden="true"
      />

      {/* Single Eternal Fullscreen Stage: Pairing Code, Paused, Emergency Broadcast, Eco-Standby,
          and Normal Playback ALL render INSIDE playerContainerRef so Delete/Unpair, Reload,
          Clear Cache, Playlist Rotation, Employee Spotlights & Broadcasts NEVER exit Fullscreen!
          Only ONE hardware <video> decoder ever exists at a time (no hidden dual preloader). */}
      {isPairingScreen ? (
        <div className="studio-dot-grid animate-crown-slide relative flex h-full w-full flex-col items-center justify-between overflow-y-auto bg-[#FAFAFA] p-6 text-zinc-950 md:p-12">
          {/* Top Minimalist Header */}
          <header className="relative z-10 flex w-full max-w-5xl items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="rounded-xl border border-zinc-200 bg-white px-3.5 py-1.5 shadow-2xs">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={CROWN_OFFICIAL_LOGO_URL}
                  alt="Crown Paints"
                  className="h-9 w-auto object-contain"
                />
              </div>
              <div className="hidden sm:block">
                <p className="text-sm font-semibold tracking-tight text-zinc-950">
                  Crown Canvas
                </p>
                <p className="text-[11px] text-zinc-500">
                  Digital Signage Display Player
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 shadow-2xs">
                {tvProfile.isTvBrowser ? (
                  <Tv className="size-3.5 text-zinc-900" />
                ) : (
                  <Monitor className="size-3.5 text-zinc-900" />
                )}
                <span>{tvProfile.label}</span>
              </div>
              <div className="flex items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-3 py-1.5 font-mono text-xs font-medium text-zinc-700 shadow-2xs">
                <Clock className="size-3.5 text-zinc-400" />
                <span>{clockText}</span>
              </div>
              <button
                type="button"
                onClick={toggleFullscreen}
                title={isFullscreen ? "Exit Fullscreen" : "Enter Fullscreen"}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-xs font-semibold text-zinc-800 shadow-2xs transition hover:border-zinc-300 hover:bg-zinc-50"
              >
                {isFullscreen ? (
                  <>
                    <Minimize2 className="size-3.5 text-blue-600" />
                    <span className="hidden sm:inline">Exit FS</span>
                  </>
                ) : (
                  <>
                    <Maximize2 className="size-3.5 text-zinc-800" />
                    <span className="hidden sm:inline">Fullscreen</span>
                  </>
                )}
              </button>
            </div>
          </header>

          {/* Center Minimalist Pairing Card */}
          <main className="relative z-10 my-auto w-full max-w-2xl rounded-3xl border border-zinc-200 bg-white p-8 text-center shadow-[0_8px_30px_rgba(0,0,0,0.04)] md:p-12">
            <span className="inline-flex items-center gap-2 rounded-full border border-zinc-200 bg-zinc-50 px-3.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-700">
              <span className="size-2 rounded-full bg-emerald-500" />
              Ready to Pair Display
            </span>

            <h1 className="mt-5 text-3xl font-bold tracking-tight text-zinc-950 md:text-5xl">
              Connect This Screen
            </h1>
            <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-zinc-500 md:text-base">
              Enter this 6-digit pairing code in the Crown Canvas CMS under{" "}
              <strong className="font-semibold text-zinc-800">
                Fleet &amp; Pairing
              </strong>{" "}
              to link this display.
            </p>

            <div
              className={`mt-8 flex items-center justify-center gap-2.5 transition-opacity duration-200 md:gap-3.5 ${refreshingPin ? "opacity-45" : "opacity-100"
                }`}
            >
              {pairingCodeChars.map((ch, idx) => (
                <div
                  key={`${idx}-${ch}`}
                  className="flex h-16 w-12 items-center justify-center rounded-2xl border border-zinc-200 bg-zinc-50 font-mono text-3xl font-black tracking-tight text-zinc-950 shadow-2xs md:h-24 md:w-20 md:text-5xl"
                >
                  {ch}
                </div>
              ))}
            </div>

            {!pairingConfigured && (
              <p className="mx-auto mt-6 max-w-md rounded-xl border border-zinc-200 bg-zinc-50 px-4 py-2.5 text-xs text-zinc-600">
                Backend database credentials are not configured yet. Add your
                cloud environment variables to activate screen pairing.
              </p>
            )}

            <div className="mt-8 flex items-center justify-center">
              <button
                type="button"
                disabled={refreshingPin}
                onClick={() => void handleRefreshPairingCode()}
                className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl border border-zinc-200 bg-white px-5 text-xs font-semibold text-zinc-800 shadow-2xs transition hover:border-zinc-300 hover:bg-zinc-50 disabled:opacity-60"
              >
                <RefreshCw
                  className={`size-3.5 ${refreshingPin ? "animate-spin" : ""}`}
                />
                {refreshingPin ? "Generating New Code..." : "Refresh Pairing Code"}
              </button>
            </div>
          </main>

          {/* Bottom Minimalist Footer */}
          <footer className="relative z-10 flex w-full max-w-5xl items-center justify-between text-xs text-zinc-400">
            <span>Offline-First Local Cache • Multi-Zone Display Engine</span>
            <span>Universal Screen Pairing</span>
          </footer>
        </div>
      ) : !demoMode && manifest?.license?.isBlocked ? (
        <div
          onDoubleClick={toggleFullscreen}
          className="flex h-full w-full flex-col items-center justify-center bg-[#09090b] p-12 text-center text-white select-none"
        >
          <div className="mb-6 rounded-2xl bg-white px-6 py-3 shadow-xl">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={CROWN_OFFICIAL_LOGO_URL}
              alt="Crown Paints"
              className="h-11 w-auto object-contain"
            />
          </div>
          <span className="rounded-full border border-rose-500/40 bg-rose-500/15 px-4 py-1 text-xs font-bold uppercase tracking-widest text-rose-300">
            License Activation Required
          </span>
          <h1 className="mt-5 text-3xl font-extrabold tracking-tight md:text-5xl">
            Crown Canvas Trial License Expired
          </h1>
          <p className="mt-3 max-w-xl text-sm text-zinc-400 md:text-base">
            Please contact your IT or System Administrator to activate a Production
            Lifetime Key under <strong>Team &amp; Access → Application Authentication</strong>.
            Playback will resume automatically once activated.
          </p>
          {manifest.license.expiresAt && (
            <p className="mt-4 font-mono text-xs text-zinc-500">
              Trial ended on {manifest.license.expiresAt.slice(0, 10)} • Display: {manifest.screen.name}
            </p>
          )}
        </div>
      ) : isScreenPaused && manifest ? (
        <div
          onDoubleClick={toggleFullscreen}
          className="flex h-full w-full flex-col items-center justify-center bg-[#09090b] p-12 text-center text-zinc-400 select-none"
        >
          <div className="mb-6 rounded-2xl bg-white px-5 py-2.5 shadow-lg">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={CROWN_OFFICIAL_LOGO_URL}
              alt="Crown Paints"
              className="h-10 w-auto object-contain"
            />
          </div>
          <p className="font-mono text-6xl font-black tracking-tight text-zinc-200">
            {clockText}
          </p>
          <p className="mt-4 text-base font-semibold text-zinc-300">
            {manifest.screen.name} — Display Paused
          </p>
          <p className="mt-1 text-xs text-zinc-500">
            Re-activate this screen in Fleet &amp; Pairing to resume playback immediately.
          </p>
        </div>
      ) : activeFullscreenBroadcast ? (
        (() => {
          const ov = activeFullscreenBroadcast;
          const badgeColor =
            ov.severity === "critical"
              ? "bg-rose-600 text-white"
              : ov.severity === "warning"
                ? "bg-amber-500 text-zinc-950"
                : "bg-blue-600 text-white";

          if (ov.overrideKind === "media_asset" && ov.mediaAsset) {
            return (
              <div
                onDoubleClick={toggleFullscreen}
                className="relative h-full w-full overflow-hidden bg-black text-white select-none"
              >
                <div className="absolute left-5 top-5 z-30 flex items-center gap-2 rounded-full bg-black/75 px-3.5 py-1.5 backdrop-blur-md">
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${badgeColor}`}
                  >
                    LIVE BROADCAST
                  </span>
                  <span className="text-xs font-semibold text-white">
                    {ov.title}
                  </span>
                </div>
                {ov.mediaAsset.mediaType === "video" ? (
                  <video
                    src={ov.mediaAsset.publicUrl}
                    className="h-full w-full bg-black object-contain"
                    autoPlay
                    loop
                    muted={isMuted || audioBlocked}
                    playsInline
                    disablePictureInPicture
                    controlsList="nodownload nofullscreen"
                    onContextMenu={(e) => e.preventDefault()}
                  />
                ) : ov.mediaAsset.mediaType === "web_url" ||
                  ov.mediaAsset.mediaType === "pdf" ? (
                  <iframe
                    src={ov.mediaAsset.publicUrl}
                    title={ov.title}
                    className="h-full w-full border-0 bg-white"
                    allow="autoplay; fullscreen"
                  />
                ) : (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    src={ov.mediaAsset.publicUrl}
                    alt={ov.title}
                    className="h-full w-full bg-black object-contain"
                  />
                )}
              </div>
            );
          }

          const bg =
            ov.severity === "critical"
              ? "bg-rose-950 text-rose-50"
              : ov.severity === "warning"
                ? "bg-amber-950 text-amber-50"
                : "bg-blue-950 text-blue-50";
          return (
            <div
              onDoubleClick={toggleFullscreen}
              className={`flex h-full w-full flex-col items-center justify-center p-16 text-center ${bg}`}
            >
              <span
                className={`mb-5 rounded-full px-4 py-1 text-xs font-bold uppercase tracking-widest ${badgeColor}`}
              >
                EMERGENCY BROADCAST • {ov.severity}
              </span>
              <h1 className="max-w-4xl text-5xl font-black tracking-tight md:text-7xl">
                {ov.title}
              </h1>
              {ov.message && (
                <p className="mt-6 max-w-3xl text-2xl opacity-90">
                  {ov.message}
                </p>
              )}
            </div>
          );
        })()
      ) : isEcoStandby && manifest?.branch ? (
        <div
          onDoubleClick={toggleFullscreen}
          className="flex h-full w-full flex-col items-center justify-center bg-[#02040a] p-12 text-center text-slate-400 select-none"
        >
          <p className="font-mono text-7xl font-black tracking-tight text-slate-200/80">
            {clockText}
          </p>
          <p className="mt-4 text-lg font-semibold text-slate-300">
            {manifest.branch.name} — Eco-Standby Mode
          </p>
          <p className="mt-1.5 text-sm text-slate-400">
            {standbyReason ||
              `Operating Hours: ${manifest.branch.openingTime} – ${manifest.branch.closingTime}`}{" "}
            ({manifest.country?.timezone ?? "EAT"})
          </p>
          <button
            type="button"
            onClick={() => setStandbyBypass(true)}
            className="mt-8 rounded-full border border-white/15 bg-white/5 px-5 py-2 text-xs font-semibold text-slate-300 transition hover:bg-white/15"
          >
            Wake Display (After-Hours Override)
          </button>
        </div>
      ) : hasMultiZoneLayout ? (
        <MultiZoneFrame
          branchName={
            manifest?.branch?.name || "Nairobi Likoni Rd HQ & Showroom"
          }
          city={manifest?.branch?.city || "Nairobi"}
          countryCode={manifest?.country?.code || "KE"}
          currencyCode={manifest?.country?.currencyCode || "KES"}
          clockText={clockText}
          orientation={manifest?.screen?.orientation ?? "landscape"}
          sidebarSide={sidebarSide}
          sidebarConfig={manifest?.playlist?.sidebarConfig ?? null}
          sidebarProfile={manifest?.sidebarProfile ?? null}
          showcaseProducts={manifest?.showcaseProducts}
          qrSignatures={manifest?.qrSignatures}
          screenId={!demoMode ? manifest?.screen?.id : undefined}
          branchId={!demoMode ? manifest?.branch?.id : undefined}
          tickerMessages={
            manifest?.tickerMessages ??
            DEMO_QUICK_POSTS.map((p) => `${p.departmentName}: ${p.title}`)
          }
          partnerLogos={
            manifest?.playlist?.showPartnerLogos !== false
              ? (manifest?.partnerLogos ?? [])
              : []
          }
          partnerTickerMode={
            manifest?.playlist?.partnerTickerMode ?? "pinned_right"
          }
          isTvBrowser={tvProfile.isTvBrowser}
          overscanPercent={manifest?.screen?.overscanPercent ?? 0}
        >
          {mainStageContent}
        </MultiZoneFrame>
      ) : hasTickerOnlyLayout ? (
        <div
          style={{ "--u": "min(1vw, 1.7778vh)" } as React.CSSProperties}
          className={`flex h-full w-full flex-col overflow-hidden ${
            manifest?.screen?.overscanPercent === 3
              ? "bg-black p-[3%]"
              : manifest?.screen?.overscanPercent === 2
                ? "bg-black p-[2%]"
                : "bg-[#f4f6fa]"
          }`}
        >
          <div className="relative min-h-0 flex-1 overflow-hidden bg-[#f4f6fa]">
            {mainStageContent}
          </div>
          <TickerBar
            messages={manifest?.tickerMessages ?? []}
            partnerLogos={
              manifest?.playlist?.showPartnerLogos !== false
                ? (manifest?.partnerLogos ?? [])
                : []
            }
            partnerMode={
              manifest?.playlist?.partnerTickerMode ?? "pinned_right"
            }
          />
        </div>
      ) : (
        <div
          style={{ "--u": "min(1vw, 1.7778vh)" } as React.CSSProperties}
          className={`h-full w-full overflow-hidden ${
            manifest?.screen?.overscanPercent === 3
              ? "bg-black p-[3%]"
              : manifest?.screen?.overscanPercent === 2
                ? "bg-black p-[2%]"
                : ""
          }`}
        >
          {mainStageContent}
        </div>
      )}

      {/* Remote Identify Overlay */}
      {identifyBanner && (
        <div className="absolute inset-0 z-40 flex flex-col items-center justify-center bg-blue-950/90 backdrop-blur-md">
          <p className="text-sm font-bold uppercase tracking-widest text-blue-300">
            Screen Identification
          </p>
          <h2 className="mt-2 text-5xl font-black">{manifest?.screen.name}</h2>
          <p className="mt-2 text-xl text-blue-200">
            {manifest?.branch?.name} ({manifest?.country?.code})
          </p>
        </div>
      )}

      {/* Brief Auto-Dismissing Smart TV Remote Hint (6s on launch when not fullscreen or sound blocked) */}
      {!isPairingScreen && showRemoteHint && !isFullscreen && (
        <div className="pointer-events-none fixed bottom-20 left-1/2 z-30 -translate-x-1/2 rounded-full border border-white/15 bg-black/80 px-4 py-2 text-xs font-medium text-white/95 shadow-2xl backdrop-blur-md">
          Press <span className="rounded bg-white/20 px-1.5 py-0.5 font-mono font-bold">OK</span> on remote for Fullscreen &amp; Sound •{" "}
          <span className="rounded bg-white/20 px-1.5 py-0.5 font-mono font-bold">↑</span> for Controls
        </div>
      )}

      {/* Hover & TV-Remote Broadcast Telemetry & Controls (reveals on mouse hover or Up/Info remote key) */}
      {!isPairingScreen && (
        <div
          className={`group/hud pointer-events-auto absolute right-0 z-30 flex items-end justify-end p-4 ${hasMultiZoneLayout ||
            Boolean(
              manifest?.playlist?.tickerText &&
              manifest.playlist.tickerText.trim().length > 0
            )
            ? "bottom-16"
            : "bottom-0"
            }`}
        >
          <div
            className={`flex items-center gap-2 rounded-full border border-white/15 bg-black/80 px-3.5 py-1.5 text-[11px] font-medium text-white/95 shadow-2xl backdrop-blur-md transition-all duration-200 ${remoteHudVisible
              ? "pointer-events-auto translate-y-0 opacity-100"
              : "pointer-events-none translate-y-1 opacity-0 group-hover/hud:pointer-events-auto group-hover/hud:translate-y-0 group-hover/hud:opacity-100 focus-within:pointer-events-auto focus-within:translate-y-0 focus-within:opacity-100"
              }`}
          >
            {isOnline ? (
              <Wifi className="size-3 text-emerald-400" />
            ) : (
              <WifiOff className="size-3 text-amber-400" />
            )}
            {!hasMultiZoneLayout && (
              <>
                <span className="font-mono text-white/80">{clockText} EAT</span>
                <span className="text-white/30">•</span>
              </>
            )}
            <span
              className="flex items-center gap-1"
              title={
                demoMode
                  ? "Built-in 6-slide Demo Showcase — click Exit to pair this screen to your live CMS playlist"
                  : "Live paired playlist & local Cache Storage status"
              }
            >
              <HardDrive className="size-3 text-sky-400" />
              {demoMode
                ? `Showcase ${safeIndex + 1}/${activeItems.length} (Demo)`
                : `${manifest?.playlist?.name ? `${manifest.playlist.name} v${manifest.playlist.version} • ` : ""}${activeItems.length > 0 ? `${safeIndex + 1}/${activeItems.length} • ` : ""}${syncProgress.status === "synced"
                  ? `Cached (${syncProgress.cachedCount})`
                  : `Syncing ${syncProgress.cachedCount}/${syncProgress.totalCount}`
                } • ${PLAYER_BUILD_VERSION.split("-")[0]}`}
            </span>
            <button
              type="button"
              onClick={toggleMuted}
              title={isMuted || audioBlocked ? "Enable Video Audio (M)" : "Mute Video Audio (M)"}
              className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium transition hover:bg-white/25"
            >
              {isMuted || audioBlocked ? (
                <>
                  <VolumeX className="size-3 text-amber-300" />
                  <span>Muted</span>
                </>
              ) : (
                <>
                  <Volume2 className="size-3 text-emerald-400" />
                  <span>Sound</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={toggleFullscreen}
              title={isFullscreen ? "Exit Fullscreen (F)" : "Fullscreen Player (Keeps Split Sidebar) (F)"}
              className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium transition hover:bg-white/25"
            >
              {isFullscreen ? (
                <>
                  <Minimize2 className="size-3 text-sky-300" />
                  <span>Exit FS</span>
                </>
              ) : (
                <>
                  <Maximize2 className="size-3 text-white/90" />
                  <span>Fullscreen</span>
                </>
              )}
            </button>
            {!demoMode && deviceToken && (
              <button
                type="button"
                onClick={resetLocalPairing}
                title="Reset Screen Pairing"
                className="rounded-full bg-white/10 p-1 transition hover:bg-red-500/40"
              >
                <RotateCcw className="size-3 text-slate-300" />
              </button>
            )}
            {demoMode && activeItems.length > 1 && (
              <div className="ml-1 flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setDemoSplitView((prev) => !prev)}
                  className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-semibold transition hover:bg-white/25"
                  title="Toggle Multi-Zone Split Canvas"
                >
                  <LayoutPanelLeft className="size-3 text-amber-400" />
                  {demoSplitView ? "Split" : "Full"}
                </button>
                <button
                  type="button"
                  aria-label="Previous slide"
                  onClick={() =>
                    setCurrentIndex(
                      (prev) =>
                        (prev - 1 + activeItems.length) % activeItems.length
                    )
                  }
                  className="rounded-full bg-white/10 p-1 transition hover:bg-white/25"
                >
                  <ChevronLeft className="size-3" />
                </button>
                <button
                  type="button"
                  aria-label="Next slide"
                  onClick={() =>
                    setCurrentIndex((prev) => (prev + 1) % activeItems.length)
                  }
                  className="rounded-full bg-white/10 p-1 transition hover:bg-white/25"
                >
                  <ChevronRight className="size-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setDemoMode(false)}
                  className="ml-0.5 rounded-full bg-white/15 px-2.5 py-0.5 text-[10px] font-semibold transition hover:bg-white/25"
                >
                  Exit
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Subtle Bottom Edge Slide Progress Indicator (only in fullscreen mode) */}
      {!isPairingScreen && currentItem && !isVideoSlide && !hasMultiZoneLayout && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-30 h-1 bg-white/10">
          <div
            key={`progress-${currentItem.id}-${safeIndex}`}
            className="animate-crown-progress h-full w-full bg-gradient-to-r from-amber-400 via-sky-400 to-emerald-400"
            style={{ animationDuration: `${slideDurationSec}s` }}
          />
        </div>
      )}
    </div>
  );
}
