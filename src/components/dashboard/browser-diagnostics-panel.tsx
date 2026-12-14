"use client";

/**
 * @file src/components/dashboard/browser-diagnostics-panel.tsx
 * @description Fleet-wide Browser Crash, Silent Samsung TV OOM & Video Stall Diagnostics
 * Monitor rendered inside Analytics & Reports. Fetches `GET /api/player/diagnostics`,
 * shows 7-day stability metrics by TV platform, lists offending videos/errors, and
 * supports 1-click CSV export for engineering review.
 */

import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertOctagon,
  Download,
  RefreshCw,
  ShieldAlert,
  Tv,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

interface DiagnosticEventRow {
  id: string;
  screenId: string | null;
  screenName: string;
  branchName: string;
  eventType: string;
  severity: string;
  platform: string;
  resolution: string | null;
  assetTitle: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  uptimeSeconds: number | null;
  heapUsedMb: number | null;
  droppedFrames: number | null;
  totalFrames: number | null;
  createdAt: string;
}

interface DiagnosticsPayload {
  summary: {
    totalLast7d: number;
    oomCrashes7d: number;
    videoErrors7d: number;
    watchdogSkips7d: number;
    topAffectedPlatform: string | null;
  };
  events: DiagnosticEventRow[];
}

function formatEventLabel(eventType: string): {
  label: string;
  variant: "danger" | "warning" | "info" | "secondary";
} {
  switch (eventType) {
    case "tab_crash_or_oom":
      return { label: "OOM / Tab Crash", variant: "danger" };
    case "react_crash":
      return { label: "Player Crash", variant: "danger" };
    case "video_error":
      return { label: "Video Decode Error", variant: "danger" };
    case "watchdog_skip":
      return { label: "Hung Video Auto-Skip", variant: "warning" };
    case "watchdog_recovery":
      return { label: "Stall Recovered", variant: "warning" };
    case "js_error":
      return { label: "Browser JS Error", variant: "warning" };
    default:
      return { label: "Health Snapshot", variant: "info" };
  }
}

export function BrowserDiagnosticsPanel() {
  const [payload, setPayload] = useState<DiagnosticsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [filterType, setFilterType] = useState<"all" | "crashes" | "video">(
    "all"
  );

  const fetchDiagnostics = useCallback(async () => {
    try {
      const res = await fetch("/api/player/diagnostics", { cache: "no-store" });
      if (!res.ok) return null;
      return (await res.json()) as DiagnosticsPayload;
    } catch {
      return null;
    }
  }, []);

  const handleManualRefresh = useCallback(async () => {
    setLoading(true);
    try {
      const next = await fetchDiagnostics();
      if (next) setPayload(next);
    } finally {
      setLoading(false);
    }
  }, [fetchDiagnostics]);

  useEffect(() => {
    let active = true;
    void fetchDiagnostics().then((next) => {
      if (!active) return;
      if (next) setPayload(next);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [fetchDiagnostics]);

  const events = payload?.events ?? [];
  const filteredEvents = events.filter((ev) => {
    if (filterType === "crashes") {
      return (
        ev.eventType === "tab_crash_or_oom" ||
        ev.eventType === "react_crash" ||
        ev.eventType === "js_error"
      );
    }
    if (filterType === "video") {
      return (
        ev.eventType === "video_error" ||
        ev.eventType === "watchdog_skip" ||
        ev.eventType === "watchdog_recovery"
      );
    }
    return true;
  });

  function handleExportCsv() {
    if (filteredEvents.length === 0) {
      toast.info("No browser diagnostic events to export yet.");
      return;
    }
    const headers = [
      "Timestamp",
      "Screen",
      "Location",
      "Platform",
      "Resolution",
      "Event Type",
      "Offending Video / Slide",
      "Error Code",
      "Details",
      "Uptime (s)",
      "Heap (MB)",
      "Dropped Frames",
    ];
    const escape = (v: unknown) =>
      `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = filteredEvents.map((e) =>
      [
        e.createdAt,
        e.screenName,
        e.branchName,
        e.platform,
        e.resolution ?? "",
        e.eventType,
        e.assetTitle ?? "",
        e.errorCode ?? "",
        e.errorMessage ?? "",
        e.uptimeSeconds ?? "",
        e.heapUsedMb ?? "",
        e.droppedFrames ?? "",
      ]
        .map(escape)
        .join(",")
    );
    const csv = [headers.join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `crown-canvas-browser-diagnostics-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast.success("Exported Browser Crash & Playback Diagnostics CSV");
  }

  return (
    <Card className="border-zinc-200 bg-white">
      <CardHeader className="flex flex-wrap flex-row items-start justify-between gap-3 pb-3">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldAlert className="size-4 text-rose-600" />
            Browser Crash, Silent OOM &amp; Video Stall Telemetry
          </CardTitle>
          <CardDescription>
            Automatically captures Smart TV OOM tab kills (Samsung Tizen, LG webOS, Android TV),
            video decode failures, and watchdog auto-skips across your fleet.
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex rounded-lg border border-zinc-200 bg-zinc-50 p-0.5 text-[11px]">
            {(
              [
                { id: "all", label: "All Events" },
                { id: "crashes", label: "OOM / Crashes" },
                { id: "video", label: "Video Stalls" },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilterType(f.id)}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  filterType === f.id
                    ? "bg-white text-zinc-950 shadow-2xs"
                    : "text-zinc-500 hover:text-zinc-900"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
          <Button
            size="xs"
            variant="outline"
            disabled={loading}
            onClick={() => void handleManualRefresh()}
          >
            <RefreshCw className={`size-3 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button size="xs" variant="outline" onClick={handleExportCsv}>
            <Download className="size-3" />
            Export CSV
          </Button>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* 7-Day Stability KPI Strip */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3">
            <p className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-500">
              <AlertOctagon className="size-3.5 text-rose-600" />
              OOM / Tab Crashes (7d)
            </p>
            <p className="mt-1 text-2xl font-bold text-zinc-950">
              {payload?.summary.oomCrashes7d ?? 0}
            </p>
          </div>
          <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3">
            <p className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-500">
              <Activity className="size-3.5 text-amber-600" />
              Video Decode Errors (7d)
            </p>
            <p className="mt-1 text-2xl font-bold text-zinc-950">
              {payload?.summary.videoErrors7d ?? 0}
            </p>
          </div>
          <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3">
            <p className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-500">
              <RefreshCw className="size-3.5 text-blue-600" />
              Watchdog Stalls / Skips (7d)
            </p>
            <p className="mt-1 text-2xl font-bold text-zinc-950">
              {payload?.summary.watchdogSkips7d ?? 0}
            </p>
          </div>
          <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3">
            <p className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-500">
              <Tv className="size-3.5 text-zinc-600" />
              Most Affected Platform
            </p>
            <p className="mt-1 truncate text-sm font-bold text-zinc-950">
              {payload?.summary.topAffectedPlatform || "All Healthy (0 Issues)"}
            </p>
          </div>
        </div>

        {/* Recent Crash / Diagnostic Events Table */}
        <div className="overflow-x-auto rounded-xl border border-zinc-200">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-zinc-200 bg-zinc-50 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
              <tr>
                <th className="px-3.5 py-2.5">Display &amp; Platform</th>
                <th className="px-3.5 py-2.5">Event</th>
                <th className="px-3.5 py-2.5">Video / Context</th>
                <th className="px-3.5 py-2.5">Details</th>
                <th className="px-3.5 py-2.5 text-right">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {loading && !payload ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-zinc-400">
                    Loading browser telemetry...
                  </td>
                </tr>
              ) : filteredEvents.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-zinc-500">
                    No browser crashes, OOM kills, or video stalls reported — fleet is running smoothly!
                  </td>
                </tr>
              ) : (
                filteredEvents.slice(0, 30).map((ev) => {
                  const badge = formatEventLabel(ev.eventType);
                  return (
                    <tr key={ev.id} className="hover:bg-zinc-50/70">
                      <td className="px-3.5 py-2.5">
                        <p className="font-semibold text-zinc-950">
                          {ev.screenName}
                        </p>
                        <p className="text-[11px] text-zinc-500">
                          {ev.branchName} • {ev.platform}
                          {ev.resolution ? ` (${ev.resolution})` : ""}
                        </p>
                      </td>
                      <td className="px-3.5 py-2.5">
                        <Badge variant={badge.variant} className="text-[10px]">
                          {badge.label}
                        </Badge>
                      </td>
                      <td className="max-w-[220px] truncate px-3.5 py-2.5 font-medium text-zinc-800">
                        {ev.assetTitle || "—"}
                      </td>
                      <td className="max-w-[280px] truncate px-3.5 py-2.5 text-[11px] text-zinc-600">
                        {ev.errorMessage ||
                          (ev.uptimeSeconds !== null
                            ? `Uptime: ${Math.round(ev.uptimeSeconds / 60)}m`
                            : "—")}
                        {ev.heapUsedMb !== null ? ` • ${ev.heapUsedMb} MB RAM` : ""}
                      </td>
                      <td className="whitespace-nowrap px-3.5 py-2.5 text-right text-[11px] text-zinc-400">
                        {new Date(ev.createdAt).toLocaleString()}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
