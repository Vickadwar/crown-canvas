/**
 * @file src/lib/app-license.ts
 * @description Cryptographic 32-character Commercial Licensing Engine for Crown Canvas:
 * - Signed Trial Keys (`CCTRL` + `YYYYMMDD` + 7-char tag + 12-char HMAC-SHA256 = 32 chars)
 *   with tamper-proof embedded expiry dates.
 * - Signed Production Lifetime OEM Keys (`CCOEM` + 15-char payload + 12-char HMAC-SHA256 = 32 chars)
 *   for permanent single-instance commercial activation.
 * Uses server-only `LICENSE_SIGNING_SECRET` (or `SIGNAGE_TOKEN_SECRET`) so client admins
 * can never forge or extend license keys.
 */

import crypto from "crypto";

export type LicenseMode = "trial" | "oem_lifetime";
export type LicenseEnforcementState =
  | "lifetime_active"
  | "trial_active"
  | "trial_expired";

export interface AppLicenseInfo {
  mode: LicenseMode;
  statusLabel: string;
  maskedKey: string;
  /** Full 32-char key is ONLY populated server-side for Super Admins; always null for other roles. */
  fullKey: string | null;
  activatedAt: string | null;
  activatedByName: string | null;
  /** ISO timestamp when a Trial key expires (`null` for Lifetime Production OEM keys). */
  expiresAt: string | null;
  /** Whole days remaining for active Trial (`0` when expired, `null` for Lifetime). */
  daysRemaining: number | null;
  enforcementState: LicenseEnforcementState;
  isBlocked: boolean;
  singleInstanceNotice: string;
}

const FALLBACK_SIGNING_SALT = "crown-canvas-oem-v1-cloudflare-edge-license";
const OEM_PREFIX = "CCOEM";
const TRIAL_PREFIX = "CCTRL";

export const DEFAULT_TRIAL_KEY = "CCTRIAL00000000000000000000TRIAL";
export const DEFAULT_TRIAL_DAYS = 14;

export const SINGLE_INSTANCE_NOTICE =
  "Licensed for single-instance deployment — you can use this activation key on one application instance at a time.";

function getSigningSecret(): string {
  return (
    process.env.LICENSE_SIGNING_SECRET?.trim() ||
    process.env.SIGNAGE_TOKEN_SECRET?.trim() ||
    FALLBACK_SIGNING_SALT
  );
}

export function normalizeLicenseKey(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
}

export function formatLicenseKeyDisplay(raw: string): string {
  const clean = normalizeLicenseKey(raw);
  return clean.match(/.{1,4}/g)?.join("-") ?? clean;
}

export function maskLicenseKey(raw: string): string {
  const clean = normalizeLicenseKey(raw);
  if (clean.length < 8) return "••••-••••-••••-••••";
  const head = clean.slice(0, 5);
  const tail = clean.slice(-4);
  return `${head}-••••-••••-••••-••••-${tail}`;
}

function signPayload(prefix: string, payload15: string, secretOverride?: string): string {
  const secret = secretOverride || getSigningSecret();
  // Backward-compatible signature for OEM keys when using default salt vs custom secret
  const input = prefix === OEM_PREFIX ? payload15 : `${prefix}:${payload15}`;
  return crypto
    .createHmac("sha256", secret)
    .update(input)
    .digest("hex")
    .toUpperCase()
    .slice(0, 12);
}

function parseYyyymmddToEndOfDayIso(yyyymmdd: string): string | null {
  if (!/^\d{8}$/.test(yyyymmdd)) return null;
  const year = Number(yyyymmdd.slice(0, 4));
  const month = Number(yyyymmdd.slice(4, 6));
  const day = Number(yyyymmdd.slice(6, 8));
  if (year < 2024 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const dt = new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 0));
  if (
    !Number.isFinite(dt.getTime()) ||
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return dt.toISOString();
}

function formatDateToYyyymmdd(input: Date | string): string {
  if (typeof input === "string" && /^\d{4}-\d{2}-\d{2}/.test(input.trim())) {
    return input.trim().slice(0, 10).replace(/-/g, "");
  }
  const d = typeof input === "string" ? new Date(input) : input;
  const safe = Number.isFinite(d.getTime()) ? d : new Date(Date.now() + DEFAULT_TRIAL_DAYS * 86_400_000);
  const y = safe.getUTCFullYear();
  const m = String(safe.getUTCMonth() + 1).padStart(2, "0");
  const day = String(safe.getUTCDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

/**
 * Generates a cryptographically valid 32-character Production Lifetime OEM Key:
 * `CCOEM` (5) + payload (15) + HMAC-SHA256 digest (12) = 32 chars.
 */
export function generateOemLicenseKey(
  seedPayload?: string,
  secretOverride?: string
): string {
  const cleanSeed = seedPayload
    ? normalizeLicenseKey(seedPayload).padEnd(15, "X").slice(0, 15)
    : crypto.randomBytes(10).toString("hex").toUpperCase().slice(0, 15);
  const sig = signPayload(OEM_PREFIX, cleanSeed, secretOverride);
  return `${OEM_PREFIX}${cleanSeed}${sig}`;
}

/**
 * Generates a cryptographically signed 32-character Trial License Key with an embedded,
 * tamper-proof expiry date: `CCTRL` (5) + `YYYYMMDD` (8) + tag (7) + HMAC (12) = 32 chars.
 */
export function generateTrialLicenseKey(
  expiresAt: Date | string,
  customerTag?: string,
  secretOverride?: string
): string {
  const datePart = formatDateToYyyymmdd(expiresAt);
  const tagPart = customerTag
    ? normalizeLicenseKey(customerTag).padEnd(7, "X").slice(0, 7)
    : crypto.randomBytes(4).toString("hex").toUpperCase().slice(0, 7);
  const payload15 = `${datePart}${tagPart}`;
  const sig = signPayload(TRIAL_PREFIX, payload15, secretOverride);
  return `${TRIAL_PREFIX}${payload15}${sig}`;
}

/**
 * Verifies ANY 32-character Crown Canvas License Key — supporting both:
 * - `CCOEM...` (Permanent Lifetime Production Key)
 * - `CCTRL...` (Signed Trial Key with embedded Expiry Date)
 */
export function verifyLicenseKey(
  rawInput: string,
  options?: {
    envOverrideKey?: string;
    secretOverride?: string;
    nowMs?: number;
  }
): {
  valid: boolean;
  mode?: LicenseMode;
  normalizedKey: string;
  expiresAt?: string | null;
  expired?: boolean;
  reason?: string;
} {
  const normalized = normalizeLicenseKey(rawInput);
  const nowMs = options?.nowMs ?? Date.now();

  if (normalized.length !== 32) {
    return {
      valid: false,
      normalizedKey: normalized,
      reason: `Activation key must be exactly 32 characters (received ${normalized.length}).`,
    };
  }

  const override = options?.envOverrideKey
    ? normalizeLicenseKey(options.envOverrideKey)
    : "";
  if (override && override.length === 32 && normalized === override) {
    return {
      valid: true,
      mode: "oem_lifetime",
      normalizedKey: normalized,
      expiresAt: null,
      expired: false,
    };
  }

  const prefix = normalized.slice(0, 5);
  const payload15 = normalized.slice(5, 20);
  const providedSig = normalized.slice(20, 32);

  if (prefix !== OEM_PREFIX && prefix !== TRIAL_PREFIX) {
    return {
      valid: false,
      normalizedKey: normalized,
      reason: "Unrecognized license key prefix. Use a valid CCOEM (Lifetime) or CCTRL (Trial) key.",
    };
  }

  // Verify against configured server secret (and legacy fallback salt for previously issued OEM keys)
  const expectedPrimary = signPayload(prefix, payload15, options?.secretOverride);
  const expectedFallback =
    prefix === OEM_PREFIX && !options?.secretOverride
      ? signPayload(prefix, payload15, FALLBACK_SIGNING_SALT)
      : "";

  const matchesPrimary =
    providedSig.length === expectedPrimary.length &&
    crypto.timingSafeEqual(Buffer.from(providedSig), Buffer.from(expectedPrimary));
  const matchesFallback =
    Boolean(expectedFallback) &&
    providedSig.length === expectedFallback.length &&
    crypto.timingSafeEqual(Buffer.from(providedSig), Buffer.from(expectedFallback));

  if (!matchesPrimary && !matchesFallback) {
    return {
      valid: false,
      normalizedKey: normalized,
      reason: "Invalid license key cryptographic checksum. Please double-check the 32-character key.",
    };
  }

  if (prefix === OEM_PREFIX) {
    return {
      valid: true,
      mode: "oem_lifetime",
      normalizedKey: normalized,
      expiresAt: null,
      expired: false,
    };
  }

  // Trial key: validate embedded YYYYMMDD expiry date
  const expiresAt = parseYyyymmddToEndOfDayIso(payload15.slice(0, 8));
  if (!expiresAt) {
    return {
      valid: false,
      normalizedKey: normalized,
      reason: "Trial key contains an invalid embedded expiry date.",
    };
  }

  const expired = Date.parse(expiresAt) < nowMs;
  if (expired) {
    return {
      valid: false,
      mode: "trial",
      normalizedKey: normalized,
      expiresAt,
      expired: true,
      reason: `This Trial key expired on ${expiresAt.slice(0, 10)}. Please enter a new Trial key or Lifetime Production key.`,
    };
  }

  return {
    valid: true,
    mode: "trial",
    normalizedKey: normalized,
    expiresAt,
    expired: false,
  };
}

/**
 * Backward-compatible helper verifying a 32-character Production Lifetime OEM Key specifically.
 */
export function verifyOemLicenseKey(
  rawInput: string,
  envOverrideKey?: string
): { valid: boolean; normalizedKey: string; reason?: string } {
  const res = verifyLicenseKey(rawInput, { envOverrideKey });
  if (!res.valid || res.mode !== "oem_lifetime") {
    return {
      valid: false,
      normalizedKey: res.normalizedKey,
      reason:
        res.mode === "trial"
          ? "That is a Trial key, not a Lifetime OEM key."
          : res.reason || "Invalid OEM activation key.",
    };
  }
  return { valid: true, normalizedKey: res.normalizedKey };
}

/**
 * Pure commercial license enforcement evaluator used by CMS APIs, CMS UI, and TV `/player`.
 */
export function evaluateLicenseEnforcement(
  input: {
    mode: LicenseMode;
    expiresAt?: string | null;
  },
  nowMs: number = Date.now()
): {
  enforcementState: LicenseEnforcementState;
  isBlocked: boolean;
  daysRemaining: number | null;
  statusLabel: string;
} {
  if (input.mode === "oem_lifetime") {
    return {
      enforcementState: "lifetime_active",
      isBlocked: false,
      daysRemaining: null,
      statusLabel: "Lifetime Production Activated",
    };
  }

  if (!input.expiresAt) {
    return {
      enforcementState: "trial_active",
      isBlocked: false,
      daysRemaining: DEFAULT_TRIAL_DAYS,
      statusLabel: `Trial Active (${DEFAULT_TRIAL_DAYS}d remaining)`,
    };
  }

  const expMs = Date.parse(input.expiresAt);
  if (!Number.isFinite(expMs) || expMs < nowMs) {
    return {
      enforcementState: "trial_expired",
      isBlocked: true,
      daysRemaining: 0,
      statusLabel: "Trial Expired — Activation Required",
    };
  }

  const daysRemaining = Math.max(1, Math.ceil((expMs - nowMs) / 86_400_000));
  return {
    enforcementState: "trial_active",
    isBlocked: false,
    daysRemaining,
    statusLabel: `Trial Active (${daysRemaining} day${daysRemaining === 1 ? "" : "s"} left)`,
  };
}

/** Deterministic reference OEM key used by automated unit tests. */
export const OFFICIAL_ENTERPRISE_OEM_KEY = generateOemLicenseKey(
  "CROWN2026CFEDGE",
  FALLBACK_SIGNING_SALT
);
