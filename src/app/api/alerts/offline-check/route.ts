/**
 * @file src/app/api/alerts/offline-check/route.ts
 * @description Operating-hours-aware offline display outage detector & optional outbound
 * webhook dispatcher (Slack, Microsoft Teams, Google Chat, n8n, Zapier, or Make).
 * Guarded by `CRON_SECRET` Bearer token (for scheduled Vercel/external cron checks) OR
 * authenticated CMS admin session. Never fires false alarms during closed Eco-Standby hours.
 */

import crypto from "crypto";
import { connection } from "next/server";
import {
  branches,
  countries,
  db,
  isDatabaseConfigured,
  screens,
  withDbRetry,
} from "@/db";
import { requireAdminAccess } from "@/lib/auth-guard";
import { detectOpenHoursOfflineIncidents } from "@/lib/screen-health";

function safeTokenMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function GET(request: Request) {
  await connection();

  // Allow either scheduled CRON_SECRET Bearer auth OR logged-in CMS admin access
  const cronSecret = process.env.CRON_SECRET?.trim();
  const authHeader = request.headers.get("authorization");
  const bearer = authHeader?.startsWith("Bearer ")
    ? authHeader.slice(7).trim()
    : null;
  const authorizedByCron = Boolean(
    cronSecret && bearer && safeTokenMatch(cronSecret, bearer)
  );

  if (!authorizedByCron) {
    const { errorResponse } = await requireAdminAccess();
    if (errorResponse) return errorResponse;
  }

  const url = new URL(request.url);
  const minOfflineMinutes = Math.max(
    5,
    Math.min(240, Number(url.searchParams.get("minMinutes") || 15))
  );
  const dispatchWebhook = url.searchParams.get("notify") !== "false";

  if (!isDatabaseConfigured()) {
    return Response.json({
      checkedAt: new Date().toISOString(),
      incidentCount: 0,
      incidents: [],
      webhookDispatched: false,
    });
  }

  try {
    const [screenRows, branchRows, countryRows] = await withDbRetry(() =>
      Promise.all([
        db.select().from(screens),
        db.select().from(branches),
        db.select().from(countries),
      ])
    );

    const nowMs = Date.now();
    const incidents = detectOpenHoursOfflineIncidents({
      screens: screenRows,
      branches: branchRows,
      countries: countryRows,
      nowMs,
      minOfflineMinutes,
    });

    let webhookDispatched = false;
    const webhookUrl = process.env.ALERT_WEBHOOK_URL?.trim();
    if (dispatchWebhook && webhookUrl && incidents.length > 0) {
      const summaryLines = incidents
        .slice(0, 10)
        .map(
          (inc) =>
            `• ${inc.screenName} (${inc.branchName}, ${inc.countryCode}) — offline ${
              inc.offlineMinutes !== null ? `${inc.offlineMinutes}m` : "never connected"
            } during ${inc.branchWindowLabel}`
        )
        .join("\n");

      const text = `⚠️ Crown Canvas Outage Alert: ${incidents.length} showroom display${
        incidents.length === 1 ? "" : "s"
      } offline during open hours:\n${summaryLines}`;

      try {
        const res = await fetch(webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text,
            content: text,
            source: "crown-canvas",
            checkedAt: new Date(nowMs).toISOString(),
            incidentCount: incidents.length,
            incidents,
          }),
        });
        webhookDispatched = res.ok;
      } catch {
        webhookDispatched = false;
      }
    }

    return Response.json(
      {
        checkedAt: new Date(nowMs).toISOString(),
        minOfflineMinutes,
        incidentCount: incidents.length,
        incidents,
        webhookConfigured: Boolean(webhookUrl),
        webhookDispatched,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return Response.json(
      {
        error:
          err instanceof Error ? err.message : "Failed to evaluate fleet outages",
      },
      { status: 500 }
    );
  }
}
