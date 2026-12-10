"use client";

/**
 * @file src/components/dashboard/tv-preview-modal.tsx
 * @description Live In-CMS "Preview as TV" Simulator (16:9 Landscape TV & 9:16 Portrait Totem).
 * Renders a pixel-accurate virtual 1280x720 / 450x800 TV display showing the exact 81% main stage,
 * sleek 19% sidebar profile (clock, weather, upright product showcase, crisp QR), bottom ticker
 * with rotating partner logos, Smart Broadcast Fill, Quick Posts, and 2-Page Newsletter Spreads
 * so Marketing & IT can verify visual polish before pushing live to showrooms.
 */

import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  CloudSun,
  MapPin,
  Monitor,
  Pause,
  Play,
  Smartphone,
  Tv,
  X,
} from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { QuickPostSlide } from "@/components/player/quick-post-slide";
import { TickerBar } from "@/components/player/ticker-bar";
import { WidescreenPanImage } from "@/components/player/widescreen-pan-image";
import {
  CROWN_DECORATIVE_QR_URL,
  CROWN_PRODUCT_SHOWCASE,
} from "@/lib/crown-products";
import { resolveVideoObjectFit } from "@/lib/player/tv-browser-compat";
import { pairNewsletterPagesIntoSpreads } from "@/lib/schedule-resolver";
import type {
  MediaAssetItem,
  OverviewPayload,
  PlaylistItemRecord,
  QuickPostItem,
  SidebarProfileItem,
} from "./cms-types";

interface TvPreviewModalProps {
  playlist: OverviewPayload["playlists"][number];
  data: OverviewPayload;
  onClose: () => void;
}

interface PreviewSlide {
  id: string;
  title: string;
  badge: string;
  durationSeconds: number;
  kind: "media" | "quick_post" | "spread";
  mediaType?: "video" | "image" | "web_url" | "pdf";
  publicUrl?: string;
  secondaryPublicUrl?: string | null;
  displayFitMode?: string;
  pageRangeLabel?: string;
  quickPost?: QuickPostItem;
}

export function TvPreviewModal({
  playlist,
  data,
  onClose,
}: TvPreviewModalProps) {
  const [orientation, setOrientation] = useState<"landscape" | "portrait">(
    "landscape"
  );
  const [slideIdx, setSlideIdx] = useState(0);
  const [autoPlay, setAutoPlay] = useState(true);
  const [productIdx, setProductIdx] = useState(0);
  const [scale, setScale] = useState(0.72);
  const stageHostRef = useRef<HTMLDivElement | null>(null);

  const virtualW = orientation === "landscape" ? 1280 : 450;
  const virtualH = orientation === "landscape" ? 720 : 800;

  useEffect(() => {
    const el = stageHostRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const sx = (rect.width - 24) / virtualW;
      const sy = (rect.height - 24) / virtualH;
      setScale(Math.max(0.25, Math.min(1, Math.min(sx, sy))));
    };
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [virtualW, virtualH]);

  const mediaById = useMemo(
    () => new Map<string, MediaAssetItem>(data.mediaAssets.map((a) => [a.id, a])),
    [data.mediaAssets]
  );
  const qpById = useMemo(
    () => new Map<string, QuickPostItem>(data.quickPosts.map((q) => [q.id, q])),
    [data.quickPosts]
  );

  // Build live preview slide deck: playlist items + active embedded/global promotions + newsletters
  const slides = useMemo<PreviewSlide[]>(() => {
    const out: PreviewSlide[] = [];
    const sorted = [...(playlist.items ?? [])].sort(
      (a: PlaylistItemRecord, b: PlaylistItemRecord) =>
        (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
    );

    for (const item of sorted) {
      if (item.itemKind === "media_asset" && item.mediaAssetId) {
        const asset = mediaById.get(item.mediaAssetId);
        if (!asset) continue;
        out.push({
          id: item.id || `m-${asset.id}`,
          title: asset.title,
          badge: asset.mediaType.toUpperCase(),
          durationSeconds: item.durationSeconds || asset.durationSeconds || 15,
          kind: "media",
          mediaType: asset.mediaType,
          publicUrl: asset.publicUrl,
        });
      } else if (item.itemKind === "quick_post" && item.quickPostId) {
        const qp = qpById.get(item.quickPostId);
        if (!qp) continue;
        out.push({
          id: item.id || `q-${qp.id}`,
          title: qp.title,
          badge: "CROWN STUDIO",
          durationSeconds: item.durationSeconds || qp.durationSeconds || 15,
          kind: "quick_post",
          quickPost: qp,
        });
      }
    }

    // Append active newsletters targeting this playlist or global so admins can preview spreads
    const activeNewsletters = (data.newsletters ?? []).filter((nl) => {
      if (!nl.isActive) return false;
      if (nl.targetPlaylistIds && nl.targetPlaylistIds.length > 0) {
        return nl.targetPlaylistIds.includes(playlist.id);
      }
      return nl.targetType === "global";
    });
    for (const nl of activeNewsletters.slice(0, 1)) {
      const pages = [...(nl.pages ?? [])].sort(
        (a, b) => a.pageNumber - b.pageNumber
      );
      if (nl.displayFitMode === "magazine_spread" && pages.length >= 2) {
        for (const sp of pairNewsletterPagesIntoSpreads(pages)) {
          out.push({
            id: `nl-${nl.id}-${sp.pageNumbers.join("-")}`,
            title: `${nl.title} (${nl.issueLabel})`,
            badge: "NEWSLETTER SPREAD",
            durationSeconds: sp.durationSeconds,
            kind: "spread",
            publicUrl: sp.left.publicUrl,
            secondaryPublicUrl: sp.right?.publicUrl ?? null,
            displayFitMode: "magazine_spread",
            pageRangeLabel: sp.right
              ? `Pages ${sp.left.pageNumber}–${sp.right.pageNumber} of ${pages.length}`
              : `Page ${sp.left.pageNumber} of ${pages.length}`,
          });
        }
      } else {
        for (const pg of pages) {
          out.push({
            id: `nl-${nl.id}-p${pg.pageNumber}`,
            title: `${nl.title} (${nl.issueLabel})`,
            badge: "NEWSLETTER",
            durationSeconds: pg.durationSeconds || 15,
            kind: "media",
            mediaType: "image",
            publicUrl: pg.publicUrl,
            displayFitMode: nl.displayFitMode || "auto",
            pageRangeLabel: `Page ${pg.pageNumber} of ${pages.length}`,
          });
        }
      }
    }

    return out;
  }, [playlist, mediaById, qpById, data.newsletters]);

  const safeIdx = slides.length > 0 ? slideIdx % slides.length : 0;
  const activeSlide = slides[safeIdx] ?? null;

  // Auto-advance image/slide preview when autoPlay is active
  useEffect(() => {
    if (!autoPlay || !activeSlide || slides.length <= 1) return;
    if (activeSlide.kind === "media" && activeSlide.mediaType === "video") return;
    const ms = Math.min(12000, Math.max(4000, activeSlide.durationSeconds * 1000));
    const t = setTimeout(() => {
      setSlideIdx((prev) => (prev + 1) % slides.length);
    }, ms);
    return () => clearTimeout(t);
  }, [autoPlay, activeSlide, slides.length]);

  // Rotate sidebar products every 5s in preview
  const sidebarProfile: SidebarProfileItem | null = useMemo(() => {
    const profiles = data.sidebarProfiles ?? [];
    if (playlist.sidebarProfileId) {
      const found = profiles.find((p) => p.id === playlist.sidebarProfileId);
      if (found) return found;
    }
    return profiles.find((p) => p.isDefault) ?? null;
  }, [data.sidebarProfiles, playlist.sidebarProfileId]);

  const products = useMemo(() => {
    const all =
      (data.showcaseProducts ?? []).length > 0
        ? (data.showcaseProducts ?? []).map((p) => ({
            id: p.id,
            name: p.name,
            category: p.badgeHeader,
            tagline: p.description,
            imageUrl: p.imageUrl,
          }))
        : CROWN_PRODUCT_SHOWCASE;
    if (sidebarProfile?.productIds && sidebarProfile.productIds.length > 0) {
      const byId = new Map(all.map((p) => [p.id, p]));
      const filtered = sidebarProfile.productIds
        .map((id) => byId.get(id))
        .filter((x): x is (typeof all)[number] => Boolean(x));
      if (filtered.length > 0) return filtered;
    }
    return all;
  }, [data.showcaseProducts, sidebarProfile]);

  useEffect(() => {
    if (products.length <= 1) return;
    const t = setInterval(
      () => setProductIdx((prev) => (prev + 1) % products.length),
      5000
    );
    return () => clearInterval(t);
  }, [products.length]);

  const activeProduct = products[productIdx % Math.max(1, products.length)] ?? null;
  const layout = data.layouts.find((l) => l.id === playlist.layoutId) ?? null;
  const hasSidebar = Boolean(
    layout &&
      (layout.name.toLowerCase().includes("split") ||
        layout.name.toLowerCase().includes("sidebar"))
  );
  const tickerMessages = (playlist.tickerText || "")
    .split("|")
    .map((s) => s.trim())
    .filter(Boolean);
  const partnerLogos =
    playlist.showPartnerLogos !== false ? (data.partnerLogos ?? []) : [];
  const qrUrl =
    sidebarProfile?.qrTargetUrl?.trim() ||
    playlist.sidebarConfig?.qrTargetUrl?.trim() ||
    CROWN_DECORATIVE_QR_URL;

  const isDarkSidebar =
    sidebarProfile?.theme === "navy_dark" ||
    sidebarProfile?.theme === "slate_industrial";
  const stageAspect =
    orientation === "portrait" ? 450 / 560 : hasSidebar ? 1.53 : 16 / 9;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-zinc-950/85 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Live TV Preview Simulator"
    >
      {/* Top Preview Control Bar */}
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-white shadow-xl">
        <div className="flex items-center gap-2.5">
          <span className="flex size-8 items-center justify-center rounded-lg bg-blue-600/20 text-blue-400">
            <Tv className="size-4" />
          </span>
          <div>
            <p className="text-xs font-semibold">
              Live TV Simulator — {playlist.name}
            </p>
            <p className="text-[11px] text-zinc-400">
              {activeSlide
                ? `Slide ${safeIdx + 1} of ${slides.length} • ${activeSlide.title}`
                : "Add media or slides to this playlist to preview"}
            </p>
          </div>
          {playlist.sidebarConfig?.syncPlayback && (
            <Badge variant="info" className="text-[10px]">
              Sync-Lock Active
            </Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Aspect Toggle */}
          <div className="flex items-center rounded-lg border border-zinc-700 bg-zinc-950 p-0.5">
            <button
              type="button"
              onClick={() => setOrientation("landscape")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium ${
                orientation === "landscape"
                  ? "bg-white text-zinc-950"
                  : "text-zinc-400 hover:text-white"
              }`}
            >
              <Monitor className="size-3" />
              16:9 TV
            </button>
            <button
              type="button"
              onClick={() => setOrientation("portrait")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium ${
                orientation === "portrait"
                  ? "bg-white text-zinc-950"
                  : "text-zinc-400 hover:text-white"
              }`}
            >
              <Smartphone className="size-3" />
              9:16 Totem
            </button>
          </div>

          {/* Playback Controls */}
          <div className="flex items-center gap-1">
            <Button
              size="icon-xs"
              variant="outline"
              className="border-zinc-700 bg-zinc-800 text-white hover:bg-zinc-700"
              disabled={slides.length <= 1}
              onClick={() =>
                setSlideIdx((prev) => (prev - 1 + slides.length) % slides.length)
              }
            >
              <ChevronLeft className="size-3.5" />
            </Button>
            <Button
              size="xs"
              variant="outline"
              className="border-zinc-700 bg-zinc-800 text-white hover:bg-zinc-700"
              onClick={() => setAutoPlay((v) => !v)}
            >
              {autoPlay ? (
                <>
                  <Pause className="size-3" />
                  Pause
                </>
              ) : (
                <>
                  <Play className="size-3" />
                  Auto-Play
                </>
              )}
            </Button>
            <Button
              size="icon-xs"
              variant="outline"
              className="border-zinc-700 bg-zinc-800 text-white hover:bg-zinc-700"
              disabled={slides.length <= 1}
              onClick={() => setSlideIdx((prev) => (prev + 1) % slides.length)}
            >
              <ChevronRight className="size-3.5" />
            </Button>
          </div>

          <Button
            size="icon-xs"
            variant="ghost"
            className="text-zinc-400 hover:bg-zinc-800 hover:text-white"
            onClick={onClose}
          >
            <X className="size-4" />
          </Button>
        </div>
      </div>

      {/* Scaled Virtual TV Bezel Container */}
      <div
        ref={stageHostRef}
        className="flex min-h-0 flex-1 items-center justify-center overflow-hidden py-3"
      >
        <div
          style={{
            width: virtualW * scale,
            height: virtualH * scale,
          }}
          className="relative overflow-hidden rounded-2xl border-[6px] border-zinc-800 bg-black shadow-[0_24px_80px_rgba(0,0,0,0.65)]"
        >
          <div
            style={
              {
                width: virtualW,
                height: virtualH,
                transform: `scale(${scale})`,
                transformOrigin: "top left",
                "--u": `${virtualW / 100}px`,
              } as CSSProperties
            }
            className="flex flex-col overflow-hidden bg-white text-zinc-950"
          >
            {/* Primary Row: Main Stage + Optional Sleek 19% Sidebar */}
            <div className="flex min-h-0 flex-1 flex-row">
              <div className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden bg-[#f4f6fa]">
                {!activeSlide ? (
                  <div className="text-center text-zinc-500">
                    <p className="text-lg font-bold text-zinc-800">
                      Playlist Is Empty
                    </p>
                    <p className="mt-1 text-xs">
                      Add videos, images, or Crown Studio slides to preview live.
                    </p>
                  </div>
                ) : activeSlide.kind === "quick_post" && activeSlide.quickPost ? (
                  <QuickPostSlide
                    key={activeSlide.id}
                    title={activeSlide.quickPost.title}
                    departmentName={
                      activeSlide.quickPost.departmentName || "Crown Canvas"
                    }
                    templateType={activeSlide.quickPost.templateType}
                    config={activeSlide.quickPost.slideConfig}
                  />
                ) : activeSlide.kind === "spread" &&
                  activeSlide.publicUrl &&
                  activeSlide.secondaryPublicUrl ? (
                  <div className="relative flex h-full w-full items-center justify-center gap-3 bg-[#eef1f6] p-3">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={activeSlide.publicUrl}
                      alt="Left page"
                      className="h-full max-w-[49%] w-auto rounded bg-white object-contain ring-1 ring-zinc-300"
                    />
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={activeSlide.secondaryPublicUrl}
                      alt="Right page"
                      className="h-full max-w-[49%] w-auto rounded bg-white object-contain ring-1 ring-zinc-300"
                    />
                    {activeSlide.pageRangeLabel && (
                      <span className="absolute bottom-2 right-3 rounded-full bg-zinc-950/75 px-2.5 py-0.5 text-[11px] font-semibold text-white">
                        {activeSlide.pageRangeLabel}
                      </span>
                    )}
                  </div>
                ) : activeSlide.displayFitMode === "widescreen_pan" &&
                  activeSlide.publicUrl ? (
                  <WidescreenPanImage
                    key={activeSlide.id}
                    src={activeSlide.publicUrl}
                    alt={activeSlide.title}
                    durationSeconds={activeSlide.durationSeconds}
                    pageRangeLabel={activeSlide.pageRangeLabel}
                  />
                ) : activeSlide.mediaType === "video" && activeSlide.publicUrl ? (
                  <video
                    key={activeSlide.id}
                    src={activeSlide.publicUrl}
                    autoPlay
                    muted
                    playsInline
                    loop={slides.length <= 1}
                    onEnded={() => {
                      if (autoPlay && slides.length > 1) {
                        setSlideIdx((prev) => (prev + 1) % slides.length);
                      }
                    }}
                    className={`h-full w-full ${
                      resolveVideoObjectFit({
                        mediaFitMode: playlist.mediaFitMode || "smart_fill",
                        stageAspect,
                        videoAspect: 16 / 9,
                      }) === "cover"
                        ? "object-cover"
                        : "object-contain"
                    }`}
                  />
                ) : activeSlide.publicUrl ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    src={activeSlide.publicUrl}
                    alt={activeSlide.title}
                    className={`h-full w-full ${
                      playlist.mediaFitMode === "edge_cover"
                        ? "object-cover"
                        : "object-contain"
                    }`}
                  />
                ) : null}
              </div>

              {/* Sleek 19% Preview Sidebar (when Split Layout selected in Landscape) */}
              {orientation === "landscape" && hasSidebar && (
                <aside
                  className={`flex h-full w-[calc(19*var(--u))] shrink-0 flex-col gap-2 border-l p-2.5 ${
                    isDarkSidebar
                      ? "border-white/10 bg-[#0a1329] text-white"
                      : "border-zinc-200 bg-white text-zinc-950"
                  }`}
                >
                  <div
                    className={`rounded-xl border p-2.5 ${
                      isDarkSidebar
                        ? "border-white/10 bg-white/5"
                        : "border-zinc-200 bg-zinc-50"
                    }`}
                  >
                    <p className="flex items-center gap-1 truncate text-[11px] font-semibold">
                      <MapPin className="size-3 shrink-0 text-amber-500" />
                      <span className="truncate">
                        {sidebarProfile?.displayName ||
                          data.branches[0]?.name ||
                          "Showroom Preview"}
                      </span>
                    </p>
                    <div className="mt-1 flex items-baseline justify-between">
                      <span className="font-mono text-2xl font-black tabular-nums leading-none">
                        12:00
                      </span>
                      <span className="flex items-center gap-1 text-[10px] opacity-75">
                        <CloudSun className="size-3 text-amber-500" />
                        24°C
                      </span>
                    </div>
                  </div>

                  {activeProduct && (
                    <div
                      className={`flex min-h-0 flex-1 flex-col justify-between rounded-xl border p-2.5 ${
                        isDarkSidebar
                          ? "border-white/10 bg-white/5"
                          : "border-zinc-200 bg-zinc-50/50"
                      }`}
                    >
                      <span className="inline-flex w-fit rounded-full border border-amber-400/30 bg-amber-500/15 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-amber-600">
                        {activeProduct.category}
                      </span>
                      <div className="my-2 flex min-h-0 flex-1 items-center justify-center">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={activeProduct.imageUrl}
                          alt={activeProduct.name}
                          className="max-h-full max-w-[92%] object-contain"
                        />
                      </div>
                      <p className="truncate text-xs font-extrabold">
                        {activeProduct.name}
                      </p>
                    </div>
                  )}

                  <div
                    className={`flex items-center gap-2 rounded-xl border p-2 ${
                      isDarkSidebar
                        ? "border-white/10 bg-white/5"
                        : "border-zinc-200 bg-zinc-50"
                    }`}
                  >
                    <div className="size-16 shrink-0 rounded-lg border border-zinc-200 bg-white p-1">
                      <QRCodeSVG
                        value={qrUrl}
                        size={56}
                        level="M"
                        className="h-full w-full"
                        shapeRendering="crispEdges"
                      />
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-[10px] font-bold">
                        {sidebarProfile?.qrTitle || "Explore Range"}
                      </p>
                      <p className="line-clamp-2 text-[9px] opacity-70">
                        {sidebarProfile?.promoLabel ||
                          "Scan to explore products & shades."}
                      </p>
                    </div>
                  </div>
                </aside>
              )}
            </div>

            {/* Bottom Ticker Bar */}
            {(hasSidebar || tickerMessages.length > 0) && (
              <TickerBar
                messages={
                  tickerMessages.length > 0
                    ? tickerMessages
                    : ["If you like it... Crown it!"]
                }
                compact={orientation === "portrait"}
                partnerLogos={partnerLogos}
                partnerMode={playlist.partnerTickerMode || "pinned_right"}
                rightRailWidthClass={
                  orientation === "landscape" && hasSidebar
                    ? "w-[calc(19*var(--u))]"
                    : undefined
                }
              />
            )}
          </div>
        </div>
      </div>

      {/* Bottom Quick Slide Strip */}
      {slides.length > 0 && (
        <div className="mx-auto flex w-full max-w-6xl items-center gap-1.5 overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-900/95 px-3 py-2">
          {slides.map((s, idx) => (
            <button
              key={s.id}
              type="button"
              onClick={() => {
                setAutoPlay(false);
                setSlideIdx(idx);
              }}
              className={`shrink-0 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                idx === safeIdx
                  ? "border-blue-500 bg-blue-600 text-white"
                  : "border-zinc-700 bg-zinc-800 text-zinc-300 hover:border-zinc-500"
              }`}
            >
              {idx + 1}. {s.title.slice(0, 26)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
