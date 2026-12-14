/**
 * @file src/app/api/player/diagnostics/route.ts
 * @description Fleet-wide Browser Crash, Silent OOM & Playback Stall Diagnostics Collector.
 * - `POST` (device Bearer token): receives structured crash, video decode error, watchdog stall,
 *   and silent OOM reboot markers from Smart TV & Mini PC browsers, storing cleanly inside
 *   existing `audit_logs` (`entity_type = "player_diagnostic"`) with zero DB migration!
 * - `GET` (CMS Admin): returns recent 150 diagnostic events + 7-day rollups by platform & severity.
 */

import { desc, eq } from "drizzle-orm";
import { connection } from "next/server";
import { z } from "zod";
import {
  auditLogs,
  branches,
  db,
  isDatabaseConfigured,
  screens,
  withDbRetry,
} from "@/db";
import { requireAdminAccess } from "@/lib/auth-guard";
import { checkRateLimit } from "@/lib/rate-limit";
import { hashDeviceToken } from "@/lib/security";

const diagnosticEventSchema = z.object({
  eventType: z.enum([
    "tab_crash_or_oom",
    "video_error",
    "watchdog_recovery",
    "watchdog_skip",
    "js_error",
    "react_crash",
    "memory_snapshot",
  ]),
  severity: z.enum(["info", "warning", "critical"]).default("warning"),
  platform: z.string().max(60).optional(),
  userAgent: z.string().max(320).optional(),
  resolution: z.string().max(32).optional(),
  appVersion: z.string().max(32).optional(),
  assetTitle: z.string().max(200).optional().nullable(),
  assetUrl: z.string().max(500).optional().nullable(),
  errorCode: z.string().max(64).optional().nullable(),
  errorMessage: z.string().max(500).optional().nullable(),
  uptimeSeconds: z.number().nonnegative().max(10_000_000).optional(),
  heapUsedMb: z.number().nonnegative().max(32_768).optional().nullable(),
  droppedFrames: z.number().int().nonnegative().optional().nullable(),
  totalFrames: z.number().int().nonnegative().optional().nullable(),
});

export async function POST(request: Request) {
  const authHeader = request.headers.get("authorization");
  const bearer = authHeader?.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : null;

  if (!bearer) {
    return Response.json({ error: "Missing device token" }, { status: 401 });
  }

  // Throttle diagnostic bursts per device (max 20 events / 5 minutes)
  const rl = checkRateLimit(`diag:${bearer.slice(-16)}`, 20, 5 * 60_000);
  if (!rl.allowed) {
    return Response.json({ ok: true, throttled: true });
  }

  if (!isDatabaseConfigured()) {
    return Response.json({ ok: true, stored: false });
  }

  try {
    const tokenHash = hashDeviceToken(bearer);
    const [screen] = await withDbRetry(() =>
      db
        .select({ id: screens.id, name: screens.name, branchId: screens.branchId })
        .from(screens)
        .where(eq(screens.deviceTokenHash, tokenHash))
        .limit(1)
    );

    if (!screen) {
      return Response.json({ error: "Invalid device token" }, { status: 401 });
    }

    const body = await request.json().catch(() => ({}));
    const parsed = diagnosticEventSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: "Invalid diagnostic event payload" },
        { status: 400 }
      );
    }

    await withDbRetry(() =>
      db.insert(auditLogs).values({
        userId: null,
        action: `player.${parsed.data.eventType}`,
        entityType: "player_diagnostic",
        entityId: screen.id,
        metadata: {
          ...parsed.data,
          screenName: screen.name,
          branchId: screen.branchId,
          reportedAt: new Date().toISOString(),
        },
      })
    );

    return Response.json({ ok: true, stored: true });
  } catch (err) {
    return Response.json(
      {
        error:
          err instanceof Error ? err.message : "Failed to store diagnostic event",
      },
      { status: 500 }
    );
  }
}

export async function GET() {
  await connection();
  const { errorResponse } = await requireAdminAccess();
  if (errorResponse) return errorResponse;

  if (!isDatabaseConfigured()) {
    return Response.json({
      summary: {
        totalLast7d: 0,
        oomCrashes7d: 0,
        videoErrors7d: 0,
        watchdogSkips7d: 0,
        topAffectedPlatform: null,
      },
      events: [],
    });
  }

  try {
    const [diagRows, screenRows, branchRows] = await withDbRetry(() =>
      Promise.all([
        db
          .select()
          .from(auditLogs)
          .where(eq(auditLogs.entityType, "player_diagnostic"))
          .orderBy(desc(auditLogs.createdAt))
          .limit(150),
        db
          .select({ id: screens.id, name: screens.name, branchId: screens.branchId })
          .from(screens),
        db.select({ id: branches.id, name: branches.name }).from(branches),
      ])
    );

    const screenById = new Map(screenRows.map((s) => [s.id, s]));
    const branchById = new Map(branchRows.map((b) => [b.id, b]));
    const sevenDaysAgo = Date.now() - 7 * 86_400_000;

    let totalLast7d = 0;
    let oomCrashes7d = 0;
    let videoErrors7d = 0;
    let watchdogSkips7d = 0;
    const platformCounts = new Map<string, number>();

    const events = diagRows.map((row) => {
      const meta = (row.metadata ?? {}) as Record<string, unknown>;
      const scr = row.entityId ? screenById.get(row.entityId) : undefined;
      const brId = scr?.branchId || (typeof meta.branchId === "string" ? meta.branchId : "");
      const branchName = brId ? branchById.get(brId)?.name ?? "Unknown Location" : "Unknown Location";
      const eventType =
        typeof meta.eventType === "string"
          ? meta.eventType
          : row.action.replace(/^player\./, "");
      const platform =
        typeof meta.platform === "string" ? meta.platform : "Unknown Display";
      const createdMs = row.createdAt.getTime();

      if (createdMs >= sevenDaysAgo && eventType !== "memory_snapshot") {
        totalLast7d += 1;
        if (eventType === "tab_crash_or_oom" || eventType === "react_crash") {
          oomCrashes7d += 1;
        } else if (eventType === "video_error") {
          videoErrors7d += 1;
        } else if (eventType === "watchdog_skip" || eventType === "watchdog_recovery") {
          watchdogSkips7d += 1;
        }
        platformCounts.set(platform, (platformCounts.get(platform) ?? 0) + 1);
      }

      return {
        id: row.id,
        screenId: row.entityId,
        screenName:
          scr?.name ||
          (typeof meta.screenName === "string" ? meta.screenName : "Paired Screen"),
        branchName,
        eventType,
        severity: typeof meta.severity === "string" ? meta.severity : "warning",
        platform,
        resolution: typeof meta.resolution === "string" ? meta.resolution : null,
        assetTitle: typeof meta.assetTitle === "string" ? meta.assetTitle : null,
        errorCode: typeof meta.errorCode === "string" ? meta.errorCode : null,
        errorMessage:
          typeof meta.errorMessage === "string" ? meta.errorMessage : null,
        uptimeSeconds:
          typeof meta.uptimeSeconds === "number" ? meta.uptimeSeconds : null,
        heapUsedMb: typeof meta.heapUsedMb === "number" ? meta.heapUsedMb : null,
        droppedFrames:
          typeof meta.droppedFrames === "number" ? meta.droppedFrames : null,
        totalFrames:
          typeof meta.totalFrames === "number" ? meta.totalFrames : null,
        createdAt: row.createdAt.toISOString(),
      };
    });

    let topAffectedPlatform: string | null = null;
    let maxPlatformCount = 0;
    for (const [plat, count] of platformCounts.entries()) {
      if (count > maxPlatformCount) {
        maxPlatformCount = count;
        topAffectedPlatform = plat;
      }
    }

    return Response.json(
      {
        summary: {
          totalLast7d,
          oomCrashes7d,
          videoErrors7d,
          watchdogSkips7d,
          topAffectedPlatform,
        },
        events,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return Response.json(
      {
        error:
          err instanceof Error ? err.message : "Failed to load diagnostics",
      },
      { status: 500 }
    );
  }
}
