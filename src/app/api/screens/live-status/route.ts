/**
 * @file src/app/api/screens/live-status/route.ts
 * @description Ultra-fast (<20ms) live fleet telemetry endpoint queried by Fleet & Pairing
 * and Overview tabs every 8 seconds, on tab switch, and on browser focus/visibility restore.
 * Avoids hitting the 25-table `/api/dashboard/overview` aggregation just to refresh live
 * Online/Degraded/Offline heartbeats and incoming pairing codes, and returns `serverNowMs`
 * so admin browsers compute exact server-anchored health with zero client clock skew.
 */

import { desc } from "drizzle-orm";
import { connection } from "next/server";
import {
  branches,
  db,
  isDatabaseConfigured,
  pairingCodes,
  screens,
  withDbRetry,
} from "@/db";
import { matchesUserScopes, requireAdminAccess } from "@/lib/auth-guard";
import { computeScreenHealth } from "@/lib/screen-health";

export async function GET() {
  await connection();
  const { session, errorResponse } = await requireAdminAccess();
  if (errorResponse) return errorResponse;

  const nowMs = Date.now();
  if (!isDatabaseConfigured()) {
    return Response.json(
      { serverNowMs: nowMs, screens: [], pendingPairings: [] },
      { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
    );
  }

  try {
    const [screenRows, branchRows, pairingRows] = await withDbRetry(() =>
      Promise.all([
        db.select().from(screens).orderBy(desc(screens.createdAt)),
        db
          .select({ id: branches.id, countryId: branches.countryId })
          .from(branches),
        db
          .select()
          .from(pairingCodes)
          .orderBy(desc(pairingCodes.createdAt))
          .limit(25),
      ])
    );

    const branchById = new Map(branchRows.map((b) => [b.id, b]));
    const scopedScreens = screenRows
      .filter((scr) => {
        const br = branchById.get(scr.branchId);
        return matchesUserScopes(session, {
          countryId: br?.countryId ?? null,
          branchId: scr.branchId,
          departmentId: scr.departmentId,
        });
      })
      .map((scr) => {
        const health = computeScreenHealth(scr.lastHeartbeatAt, nowMs);
        const explicitlyOffline = scr.isOnline === false;
        return {
          ...scr,
          isOnline: explicitlyOffline ? false : health.isOnline,
          healthStatus: explicitlyOffline
            ? ("offline" as const)
            : health.healthStatus,
          lastSeenSeconds: health.ageSeconds,
        };
      });

    const nowDate = new Date(nowMs);
    const pendingPairings = pairingRows.filter(
      (p) => !p.claimedAt && p.expiresAt > nowDate
    );

    return Response.json(
      {
        serverNowMs: nowMs,
        screens: scopedScreens,
        pendingPairings,
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate",
        },
      }
    );
  } catch (err) {
    return Response.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Could not read live fleet status",
      },
      {
        status: 500,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }
}
