/**
 * @file scripts/generate-license-key.ts
 * @description Vendor-only CLI tool for minting cryptographically signed 32-character
 * Crown Canvas License Keys (Trial Keys with embedded Expiry Dates & Lifetime OEM Production Keys).
 *
 * Usage:
 *   npx tsx scripts/generate-license-key.ts --type trial --days 30 --customer CROWN
 *   npx tsx scripts/generate-license-key.ts --type trial --expires 2027-01-31 --customer CROWN
 *   npx tsx scripts/generate-license-key.ts --type lifetime --customer CROWN
 *
 * Reads `LICENSE_SIGNING_SECRET` (or `SIGNAGE_TOKEN_SECRET`) from `.env.local` / environment
 * so minted keys match your production Vercel deployment cryptographically.
 */

import fs from "node:fs";
import path from "node:path";
import {
  formatLicenseKeyDisplay,
  generateOemLicenseKey,
  generateTrialLicenseKey,
  verifyLicenseKey,
} from "../src/lib/app-license";

// Load .env.local automatically if present
const envPath = path.resolve(process.cwd(), ".env.local");
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*"?(.*?)"?\s*$/.exec(line);
    if (m && !process.env[m[1]]) {
      process.env[m[1]] = m[2];
    }
  }
}

const args = process.argv.slice(2);
function getArg(flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : undefined;
}

const type = (getArg("--type") || "lifetime").toLowerCase();
const customer = (getArg("--customer") || "CROWN").toUpperCase();
const daysArg = Number(getArg("--days") || 30);
const expiresArg = getArg("--expires");

if (type === "trial") {
  const expiryDate = expiresArg
    ? expiresArg
    : new Date(Date.now() + Math.max(1, daysArg) * 86_400_000);
  const rawKey = generateTrialLicenseKey(expiryDate, customer);
  const verified = verifyLicenseKey(rawKey);

  console.log("\n=== CROWN CANVAS SIGNED TRIAL LICENSE KEY ===");
  console.log(`Customer Tag : ${customer}`);
  console.log(`Expires On   : ${verified.expiresAt?.slice(0, 10) ?? "Unknown"}`);
  console.log(`32-Char Key  : ${formatLicenseKeyDisplay(rawKey)}`);
  console.log(`Raw Key      : ${rawKey}`);
  console.log(`Verified     : ${verified.valid ? "PASS" : "FAIL"}`);
  console.log("=============================================\n");
} else if (type === "lifetime" || type === "oem") {
  const stamp = new Date().toISOString().slice(0, 4);
  const seed = `${customer}${stamp}EDGE`;
  const rawKey = generateOemLicenseKey(seed);
  const verified = verifyLicenseKey(rawKey);

  console.log("\n=== CROWN CANVAS PRODUCTION LIFETIME OEM KEY ===");
  console.log(`Customer Tag : ${customer}`);
  console.log(`License Type : Permanent Single-Instance Lifetime`);
  console.log(`32-Char Key  : ${formatLicenseKeyDisplay(rawKey)}`);
  console.log(`Raw Key      : ${rawKey}`);
  console.log(`Verified     : ${verified.valid ? "PASS" : "FAIL"}`);
  console.log("================================================\n");
} else {
  console.error("Usage: npx tsx scripts/generate-license-key.ts --type [trial|lifetime] [--days 30 | --expires YYYY-MM-DD] [--customer CROWN]");
  process.exit(1);
}
