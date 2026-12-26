import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { monthlyDB } from "../config/db.js";
import {
  verifyStaffCredentials,
  issueStaffSessionToken,
  verifyStaffSessionToken,
} from "../services/staffAuthService.js";
import { verifyAdminSecret, verifyGroupReadToken } from "../middleware/adminAuth.js";

describe("Unified UI — Server-Side Staff Auth & Placement Isolation", () => {
  it("verifies valid staff credentials server-side and rejects invalid ones", () => {
    assert.equal(verifyStaffCredentials("Mr. G. Vinoth Chakkaravarthy", "CSE0907"), true);
    assert.equal(verifyStaffCredentials("Mr. G. Vinoth Chakkaravarthy", "WRONG"), false);
    assert.equal(verifyStaffCredentials("Unknown Staff", "CSE0907"), false);
    assert.equal(verifyStaffCredentials("Mrs. R. Pavithra", ""), false);
  });

  it("issues short-lived staff tokens and rejects expired or tampered tokens", () => {
    const now = Date.now();
    const { token } = issueStaffSessionToken("Mr. G. Vinoth Chakkaravarthy", { ttlMs: 1000, now });
    assert.equal(verifyStaffSessionToken(token, { now: now + 500 }).valid, true);
    assert.equal(verifyStaffSessionToken(token, { now: now + 2000 }).valid, false);
    assert.equal(verifyStaffSessionToken(`${token}tampered`, { now }).valid, false);
  });

  it("allows staff token for placement GET reads but strictly REJECTS it for admin mutations", () => {
    const prevEnv = process.env.NODE_ENV;
    const prevPub = process.env.GROUPS_PUBLIC_READ;
    const prevAdmin = process.env.ADMIN_TRIGGER_SECRET;
    try {
      process.env.NODE_ENV = "production";
      process.env.GROUPS_PUBLIC_READ = "false";
      process.env.ADMIN_TRIGGER_SECRET = "prod-admin-secret-xyz";

      const { token } = issueStaffSessionToken("Mrs. A. Benazir Begum");

      let readOk = false;
      verifyGroupReadToken(
        { headers: { "x-staff-token": token } },
        { status() { return this; }, json() { return this; } },
        () => { readOk = true; }
      );
      assert.equal(readOk, true);

      let adminStatus = 200;
      let adminOk = false;
      verifyAdminSecret(
        { headers: { "x-staff-token": token, "x-admin-secret": token } },
        { status(c) { adminStatus = c; return this; }, json() { return this; } },
        () => { adminOk = true; }
      );
      assert.equal(adminOk, false);
      assert.equal(adminStatus, 401);
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevPub === undefined) delete process.env.GROUPS_PUBLIC_READ;
      else process.env.GROUPS_PUBLIC_READ = prevPub;
      if (prevAdmin === undefined) delete process.env.ADMIN_TRIGGER_SECRET;
      else process.env.ADMIN_TRIGGER_SECRET = prevAdmin;
    }
  });
});

after(async () => {
  if (monthlyDB && monthlyDB.readyState !== 0) {
    await monthlyDB.close();
  }
});
