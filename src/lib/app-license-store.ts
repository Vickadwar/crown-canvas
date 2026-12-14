/**
 * @file src/lib/app-license-store.ts
 * @description Server-side shared persistence for Crown Canvas Commercial Licensing
 * (Signed Trial Keys with Expiry Date & Signed Lifetime OEM Production Keys), stored
 * in existing `audit_logs` (`entity_type = "app_license"`) — zero DB migrations required.
 */

import { desc, eq } from "drizzle-orm";
import { auditLogs, db, isDatabaseConfigured, withDbRetry } from "@/db";
import {
  DEFAULT_TRIAL_DAYS,
  DEFAULT_TRIAL_KEY,
  SINGLE_INSTANCE_NOTICE,
  evaluateLicenseEnforcement,
  formatLicenseKeyDisplay,
  maskLicenseKey,
  type AppLicenseInfo,
  type LicenseMode,
} from "./app-license";

interface StoredLicenseMetadata {
  mode?: LicenseMode;
  licenseKey?: string;
  expiresAt?: string | null;
  activatedAt?: string;
  activatedByName?: string;
}

export async function getSharedAppLicense(
  includeFullKey: boolean
): Promise<AppLicenseInfo> {
  let mode: LicenseMode = "trial";
  let rawKey = DEFAULT_TRIAL_KEY;
  let expiresAt: string | null = process.env.TRIAL_EXPIRES_AT?.trim() || null;
  let activatedAt: string | null = null;
  let activatedByName: string | null = null;

  if (isDatabaseConfigured()) {
    try {
      const [latest] = await withDbRetry(() =>
        db
          .select({
            metadata: auditLogs.metadata,
            createdAt: auditLogs.createdAt,
          })
          .from(auditLogs)
          .where(eq(auditLogs.entityType, "app_license"))
          .orderBy(desc(auditLogs.createdAt))
          .limit(1)
      );

      const meta = (latest?.metadata ?? null) as StoredLicenseMetadata | null;
      if (meta?.mode === "oem_lifetime" && meta.licenseKey) {
        mode = "oem_lifetime";
        rawKey = meta.licenseKey;
        expiresAt = null;
        activatedAt = meta.activatedAt ?? latest?.createdAt?.toISOString() ?? null;
        activatedByName = meta.activatedByName ?? "Super Admin";
      } else if (meta?.mode === "trial") {
        mode = "trial";
        rawKey = meta.licenseKey || DEFAULT_TRIAL_KEY;
        expiresAt = meta.expiresAt ?? expiresAt;
        activatedAt = meta.activatedAt ?? latest?.createdAt?.toISOString() ?? null;
        activatedByName = meta.activatedByName ?? null;
      } else if (!expiresAt) {
        // Fresh installation with no saved key yet: default 14-day pilot from today
        const defaultEnd = new Date(Date.now() + DEFAULT_TRIAL_DAYS * 86_400_000);
        expiresAt = defaultEnd.toISOString();
      }
    } catch {
      // Fall back safely to active trial if DB momentarily unreachable
    }
  }

  const enforced = evaluateLicenseEnforcement({ mode, expiresAt });

  return {
    mode,
    statusLabel: enforced.statusLabel,
    maskedKey: maskLicenseKey(rawKey),
    fullKey: includeFullKey ? formatLicenseKeyDisplay(rawKey) : null,
    activatedAt,
    activatedByName,
    expiresAt: mode === "oem_lifetime" ? null : expiresAt,
    daysRemaining: enforced.daysRemaining,
    enforcementState: enforced.enforcementState,
    isBlocked: enforced.isBlocked,
    singleInstanceNotice: SINGLE_INSTANCE_NOTICE,
  };
}

export async function saveSharedAppLicense(params: {
  mode: LicenseMode;
  licenseKey: string;
  expiresAt?: string | null;
  userId?: string | null;
  activatedByName: string;
}): Promise<AppLicenseInfo> {
  const nowIso = new Date().toISOString();
  const normalizedExpiry =
    params.mode === "oem_lifetime" ? null : params.expiresAt ?? null;

  if (isDatabaseConfigured()) {
    await withDbRetry(() =>
      db.insert(auditLogs).values({
        userId: params.userId ?? null,
        action:
          params.mode === "oem_lifetime"
            ? "license.oem_activated"
            : "license.trial_activated",
        entityType: "app_license",
        entityId: null,
        metadata: {
          mode: params.mode,
          licenseKey: params.licenseKey,
          maskedKey: maskLicenseKey(params.licenseKey),
          expiresAt: normalizedExpiry,
          activatedAt: nowIso,
          activatedByName: params.activatedByName,
        },
      })
    );
  }

  const enforced = evaluateLicenseEnforcement({
    mode: params.mode,
    expiresAt: normalizedExpiry,
  });

  return {
    mode: params.mode,
    statusLabel: enforced.statusLabel,
    maskedKey: maskLicenseKey(params.licenseKey),
    fullKey: formatLicenseKeyDisplay(params.licenseKey),
    activatedAt: nowIso,
    activatedByName: params.activatedByName,
    expiresAt: normalizedExpiry,
    daysRemaining: enforced.daysRemaining,
    enforcementState: enforced.enforcementState,
    isBlocked: enforced.isBlocked,
    singleInstanceNotice: SINGLE_INSTANCE_NOTICE,
  };
}
