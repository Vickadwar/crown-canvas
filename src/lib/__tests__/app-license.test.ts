import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_TRIAL_KEY,
  OFFICIAL_ENTERPRISE_OEM_KEY,
  evaluateLicenseEnforcement,
  formatLicenseKeyDisplay,
  generateOemLicenseKey,
  generateTrialLicenseKey,
  maskLicenseKey,
  verifyLicenseKey,
  verifyOemLicenseKey,
} from "../app-license";

describe("Application Authentication — Signed Trial Expiry & Lifetime OEM Licensing", () => {
  it("generates and verifies cryptographically signed 32-char Lifetime OEM keys", () => {
    assert.equal(OFFICIAL_ENTERPRISE_OEM_KEY.length, 32);
    const dashed = formatLicenseKeyDisplay(OFFICIAL_ENTERPRISE_OEM_KEY);
    assert.equal(verifyOemLicenseKey(OFFICIAL_ENTERPRISE_OEM_KEY).valid, true);
    assert.equal(verifyOemLicenseKey(dashed).valid, true);

    const fresh = generateOemLicenseKey("TESTCORP2026OEM");
    assert.equal(fresh.length, 32);
    assert.equal(verifyOemLicenseKey(fresh).valid, true);

    const enforced = evaluateLicenseEnforcement({
      mode: "oem_lifetime",
      expiresAt: null,
    });
    assert.equal(enforced.enforcementState, "lifetime_active");
    assert.equal(enforced.isBlocked, false);
    assert.equal(enforced.daysRemaining, null);
  });

  it("generates and enforces signed 32-char Trial keys with tamper-proof embedded expiry dates", () => {
    const trialKey = generateTrialLicenseKey("2027-01-31", "CROWN");
    assert.equal(trialKey.length, 32);
    assert.ok(trialKey.startsWith("CCTRL20270131"));

    // Valid before expiry (Jan 10, 2027)
    const beforeMs = Date.parse("2027-01-10T12:00:00Z");
    const validCheck = verifyLicenseKey(formatLicenseKeyDisplay(trialKey), {
      nowMs: beforeMs,
    });
    assert.equal(validCheck.valid, true);
    assert.equal(validCheck.mode, "trial");
    assert.equal(validCheck.expiresAt?.slice(0, 10), "2027-01-31");

    const activeState = evaluateLicenseEnforcement(
      { mode: "trial", expiresAt: validCheck.expiresAt },
      beforeMs
    );
    assert.equal(activeState.enforcementState, "trial_active");
    assert.equal(activeState.isBlocked, false);
    assert.ok((activeState.daysRemaining ?? 0) >= 21);

    // Tampering with embedded expiry date (2027 -> 2029) MUST fail signature verification
    const tamperedDate = trialKey.replace("20270131", "20290131");
    assert.equal(verifyLicenseKey(tamperedDate, { nowMs: beforeMs }).valid, false);

    // After expiry (Feb 2, 2027) -> verification rejects & enforcement blocks!
    const afterMs = Date.parse("2027-02-02T08:00:00Z");
    const expiredCheck = verifyLicenseKey(trialKey, { nowMs: afterMs });
    assert.equal(expiredCheck.valid, false);
    assert.equal(expiredCheck.expired, true);

    const expiredState = evaluateLicenseEnforcement(
      { mode: "trial", expiresAt: validCheck.expiresAt },
      afterMs
    );
    assert.equal(expiredState.enforcementState, "trial_expired");
    assert.equal(expiredState.isBlocked, true);
    assert.equal(expiredState.daysRemaining, 0);
  });

  it("rejects forged, truncated, or trial keys as OEM lifetime keys", () => {
    assert.equal(verifyOemLicenseKey(DEFAULT_TRIAL_KEY).valid, false);
    assert.equal(verifyOemLicenseKey("SHORT123").valid, false);
    const trialKey = generateTrialLicenseKey("2028-06-30", "PILOT");
    assert.equal(verifyOemLicenseKey(trialKey).valid, false);

    const tampered =
      OFFICIAL_ENTERPRISE_OEM_KEY.slice(0, 31) +
      (OFFICIAL_ENTERPRISE_OEM_KEY.endsWith("A") ? "B" : "A");
    assert.equal(verifyOemLicenseKey(tampered).valid, false);
  });

  it("masks keys cleanly so non-Super-Admins never see the full code", () => {
    const masked = maskLicenseKey(OFFICIAL_ENTERPRISE_OEM_KEY);
    assert.ok(masked.includes("••••"));
    assert.ok(!masked.includes(OFFICIAL_ENTERPRISE_OEM_KEY));
  });
});
