/**
 * @file src/app/api/auth/license/route.ts
 * @description Super-Admin-only Commercial Application Authentication & Key Activation API.
 * Supports:
 * - Signed 32-char Trial Keys (`CCTRL...`) with cryptographically embedded Expiry Dates
 * - Signed 32-char Production Lifetime OEM Keys (`CCOEM...`)
 * - Clean "Replace / Upgrade Key" workflow (e.g., Trial -> Extended Trial or Trial -> Lifetime)
 * - Optional admin-configured Trial mode with explicit expiry date when no key is pasted yet
 * Always exempt from `LICENSE_EXPIRED` HTTP 402 enforcement so Super Admins can unlock an expired instance!
 */

import { connection } from "next/server";
import { z } from "zod";
import { requireAdminAccess } from "@/lib/auth-guard";
import {
  DEFAULT_TRIAL_DAYS,
  generateTrialLicenseKey,
  verifyLicenseKey,
} from "@/lib/app-license";
import {
  getSharedAppLicense,
  saveSharedAppLicense,
} from "@/lib/app-license-store";
import { broadcastFleetSignal } from "@/lib/realtime";

const updateLicenseSchema = z.object({
  mode: z.enum(["trial", "oem_lifetime", "auto"]).default("auto"),
  licenseKey: z.string().trim().max(80).optional(),
  /** Optional YYYY-MM-DD expiry date when Super Admin configures an internal pilot trial */
  trialExpiresAt: z.string().trim().max(40).optional(),
});

export async function GET() {
  await connection();
  const { session, errorResponse } = await requireAdminAccess({
    allowExpiredLicense: true,
  });
  if (errorResponse) return errorResponse;

  const isSuper = Boolean(
    !session.enforceAuth ||
      session.scopes.some((s) => s.role === "super_admin")
  );
  const license = await getSharedAppLicense(isSuper);
  return Response.json({ license, canManage: isSuper });
}

export async function POST(request: Request) {
  const { session, errorResponse } = await requireAdminAccess({
    disallowAuditor: true,
    allowExpiredLicense: true,
  });
  if (errorResponse) return errorResponse;

  const isSuper = Boolean(
    !session.enforceAuth ||
      session.scopes.some((s) => s.role === "super_admin")
  );
  if (!isSuper) {
    return Response.json(
      {
        error:
          "Only Super Administrators can modify Application Authentication licenses.",
      },
      { status: 403 }
    );
  }

  try {
    const body = await request.json();
    const parsed = updateLicenseSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: "Invalid license update payload." },
        { status: 400 }
      );
    }

    const activatedByName = session.fullName || session.email || "Super Admin";
    const keyInput = parsed.data.licenseKey?.trim() || "";

    // 1. If a 32-char key was pasted (Trial `CCTRL...` OR Lifetime `CCOEM...`), verify cryptographically!
    if (keyInput) {
      const check = verifyLicenseKey(keyInput, {
        envOverrideKey: process.env.APP_OEM_LICENSE_KEY,
      });
      if (!check.valid || !check.mode) {
        return Response.json(
          {
            error:
              check.reason ||
              "Invalid 32-character activation key. Please verify the key.",
          },
          { status: 400 }
        );
      }

      if (
        parsed.data.mode === "oem_lifetime" &&
        check.mode !== "oem_lifetime"
      ) {
        return Response.json(
          {
            error:
              "That is a signed Trial key (CCTRL). Switch license type to Trial or enter a Production Lifetime (CCOEM) key.",
          },
          { status: 400 }
        );
      }

      const license = await saveSharedAppLicense({
        mode: check.mode,
        licenseKey: check.normalizedKey,
        expiresAt: check.mode === "oem_lifetime" ? null : check.expiresAt ?? null,
        userId: session.userId,
        activatedByName,
      });

      // Notify all paired TVs immediately so expired lock screens lift within seconds!
      await broadcastFleetSignal("manifest_refresh", {
        reason: "license_updated",
        mode: license.mode,
      });

      return Response.json({ license });
    }

    // 2. Switching to Trial mode with an explicit Expiry Date (mints a signed CCTRL key server-side)
    if (parsed.data.mode === "trial") {
      const rawExpiry = parsed.data.trialExpiresAt?.trim();
      const targetExpiryDate = rawExpiry
        ? new Date(
            rawExpiry.length === 10
              ? `${rawExpiry}T23:59:59.000Z`
              : rawExpiry
          )
        : new Date(Date.now() + DEFAULT_TRIAL_DAYS * 86_400_000);

      if (!Number.isFinite(targetExpiryDate.getTime())) {
        return Response.json(
          { error: "Please select a valid Trial expiry date." },
          { status: 400 }
        );
      }

      const trialKey = generateTrialLicenseKey(targetExpiryDate, "CROWN");
      const verified = verifyLicenseKey(trialKey, {
        // Allow saving an already-past date if admin intentionally tests expiration
        nowMs: Math.min(Date.now(), targetExpiryDate.getTime() - 1000),
      });

      const license = await saveSharedAppLicense({
        mode: "trial",
        licenseKey: trialKey,
        expiresAt: verified.expiresAt ?? targetExpiryDate.toISOString(),
        userId: session.userId,
        activatedByName,
      });

      await broadcastFleetSignal("manifest_refresh", {
        reason: "license_updated",
        mode: license.mode,
      });

      return Response.json({ license });
    }

    return Response.json(
      {
        error:
          "Please enter your 32-character Production Lifetime (CCOEM) or Trial (CCTRL) key.",
      },
      { status: 400 }
    );
  } catch (err) {
    return Response.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to update application license",
      },
      { status: 500 }
    );
  }
}
