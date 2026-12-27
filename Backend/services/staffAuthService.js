import crypto from "node:crypto";

// Ephemeral fallback signing key when neither STAFF_SESSION_SECRET nor ADMIN_TRIGGER_SECRET is set (non-prod only).
const EPHEMERAL_SECRET = crypto.randomBytes(32).toString("hex");
const TOKEN_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

// SHA-256 hashes of the existing staff verifier credentials (matches StaffVerificationModal).
// Can be overridden via env var STAFF_VERIFICATION_CREDENTIALS (JSON map of { staffName: plainPassword }).
const DEFAULT_STAFF_HASHES = {
  "Mr. G. Vinoth Chakkaravarthy": "5b9fee311b92690ff3578d104fad56f22ad5e1a7de24e92ab55dff924cd62133",
  "Mr. G. BalamuraliKrishnan": "acaac40b4af69dfc18c5553f02a3a9e5506d2240a2612363af2edd65dff7ff51",
  "Mrs. A. Benazir Begum": "3822b7f093a502a277c8f7f894abcc8b2e19450ec056998f3e9facc7653768d4",
  "Mrs. R. Pavithra": "71a3106934d9f5c4ea54616f1dcc652f074402db0e81c914a32dc7c37d76e52e",
};

function getSigningSecret() {
  return process.env.STAFF_SESSION_SECRET || process.env.ADMIN_TRIGGER_SECRET || EPHEMERAL_SECRET;
}

function sha256Hex(input) {
  return crypto.createHash("sha256").update(String(input || "")).digest("hex");
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * Verifies staff credentials server-side.
 * Supports optional STAFF_VERIFICATION_CREDENTIALS env JSON override.
 */
export function verifyStaffCredentials(staffName, password) {
  if (!staffName || typeof password !== "string" || !password) {
    return false;
  }

  let envCreds = null;
  if (process.env.STAFF_VERIFICATION_CREDENTIALS) {
    try {
      envCreds = JSON.parse(process.env.STAFF_VERIFICATION_CREDENTIALS);
    } catch {
      envCreds = null;
    }
  }

  const providedHash = sha256Hex(password);
  if (envCreds && Object.prototype.hasOwnProperty.call(envCreds, staffName)) {
    return timingSafeHexEqual(providedHash, sha256Hex(envCreds[staffName]));
  }

  const expectedHash = DEFAULT_STAFF_HASHES[staffName];
  if (!expectedHash) return false;
  return timingSafeHexEqual(providedHash, expectedHash);
}

/**
 * Issues a short-lived HMAC-signed token scoped strictly to placement report reading.
 * Cannot be used for ADMIN_TRIGGER_SECRET admin mutations.
 */
export function issueStaffSessionToken(staffName, { ttlMs = TOKEN_TTL_MS, now = Date.now() } = {}) {
  const expiresAt = now + ttlMs;
  const payload = {
    sub: staffName,
    scope: "placement:read",
    iat: now,
    exp: expiresAt,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(encoded)
    .digest("base64url");

  return {
    token: `${encoded}.${sig}`,
    expiresAt: new Date(expiresAt).toISOString(),
  };
}

/**
 * Validates a short-lived staff session token.
 */
export function verifyStaffSessionToken(token, { now = Date.now() } = {}) {
  if (!token || typeof token !== "string") return { valid: false };
  const parts = token.split(".");
  if (parts.length !== 2) return { valid: false };

  const [encoded, providedSig] = parts;
  const expectedSig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(encoded)
    .digest("base64url");

  if (!timingSafeHexEqual(providedSig, expectedSig)) {
    return { valid: false };
  }

  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (payload.scope !== "placement:read") return { valid: false };
    if (typeof payload.exp !== "number" || payload.exp <= now) return { valid: false };
    return { valid: true, staffName: payload.sub, exp: payload.exp };
  } catch {
    return { valid: false };
  }
}

/**
 * Verifies admin panel password server-side against ADMIN_PANEL_PASSWORD or ADMIN_TRIGGER_SECRET.
 * Fails closed when neither is configured in production.
 */
export function verifyAdminPanelPassword(password) {
  if (typeof password !== "string" || !password) return false;
  const expected = process.env.ADMIN_PANEL_PASSWORD || process.env.ADMIN_TRIGGER_SECRET;
  if (!expected) return false;
  return timingSafeHexEqual(sha256Hex(password), sha256Hex(expected));
}

/**
 * Issues a short-lived HMAC-signed admin session token scoped to `admin:manage`.
 */
export function issueAdminSessionToken(actor = "admin", { ttlMs = TOKEN_TTL_MS, now = Date.now() } = {}) {
  const expiresAt = now + ttlMs;
  const payload = {
    sub: actor,
    scope: "admin:manage",
    iat: now,
    exp: expiresAt,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(encoded)
    .digest("base64url");

  return {
    token: `${encoded}.${sig}`,
    expiresAt: new Date(expiresAt).toISOString(),
  };
}

/**
 * Validates an admin session token (`admin:manage` scope only).
 */
export function verifyAdminSessionToken(token, { now = Date.now() } = {}) {
  if (!token || typeof token !== "string") return { valid: false };
  const parts = token.split(".");
  if (parts.length !== 2) return { valid: false };

  const [encoded, providedSig] = parts;
  const expectedSig = crypto
    .createHmac("sha256", getSigningSecret())
    .update(encoded)
    .digest("base64url");

  if (!timingSafeHexEqual(providedSig, expectedSig)) {
    return { valid: false };
  }

  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (payload.scope !== "admin:manage") return { valid: false };
    if (typeof payload.exp !== "number" || payload.exp <= now) return { valid: false };
    return { valid: true, actor: payload.sub, exp: payload.exp };
  } catch {
    return { valid: false };
  }
}

export { DEFAULT_STAFF_HASHES };
