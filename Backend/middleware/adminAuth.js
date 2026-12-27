import crypto from "node:crypto";
import { verifyStaffSessionToken, verifyAdminSessionToken } from "../services/staffAuthService.js";

/**
 * Constant-time string comparison to avoid timing attacks on shared secrets.
 */
function secretsMatch(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Enforces admin authentication on protected automation endpoints.
 * - Fails CLOSED in production (NODE_ENV === "production") if ADMIN_TRIGGER_SECRET is missing.
 * - Whenever ADMIN_TRIGGER_SECRET is set, requires a matching `x-admin-secret` header
 *   or `Authorization: Bearer <secret>` token.
 * - Allows unauthenticated access only in non-production when no secret is configured.
 */
export function verifyAdminSecret(req, res, next) {
  const configuredSecret = process.env.ADMIN_TRIGGER_SECRET;
  const isProduction = process.env.NODE_ENV === "production";

  if (!configuredSecret) {
    if (isProduction) {
      return res.status(503).json({
        message: "Server misconfiguration: ADMIN_TRIGGER_SECRET must be set in production.",
      });
    }
    return next();
  }

  const headerSecret = req.headers?.["x-admin-secret"];
  const authHeader = req.headers?.["authorization"] || "";
  const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";

  if (secretsMatch(headerSecret, configuredSecret) || secretsMatch(bearerToken, configuredSecret)) {
    return next();
  }

  return res.status(401).json({
    message: "Unauthorized: valid ADMIN_TRIGGER_SECRET is required.",
  });
}

/**
 * Restricted read-only access check for placement cohort GET endpoints.
 * Keeps the shared ADMIN_TRIGGER_SECRET strictly for mutations and automation:
 * - If GROUPS_PUBLIC_READ === "true": allow read access (owner opt-in only).
 * - If GROUPS_READ_TOKEN is set: accept matching `x-read-token` / Bearer token (read-only)
 *   OR valid `x-admin-secret`.
 * - Otherwise: fail closed in production via verifyAdminSecret.
 */
export function verifyGroupReadToken(req, res, next) {
  if (process.env.GROUPS_PUBLIC_READ === "true") {
    return next();
  }

  const authHeader = req.headers?.["authorization"] || "";
  const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";

  // 1. Accept valid short-lived staff session token (issued by POST /staffs/verify)
  const providedStaffToken = req.headers?.["x-staff-token"] || bearerToken;
  if (providedStaffToken && verifyStaffSessionToken(providedStaffToken).valid) {
    return next();
  }

  const readToken = process.env.GROUPS_READ_TOKEN;
  const adminSecret = process.env.ADMIN_TRIGGER_SECRET;

  const providedRead = req.headers?.["x-read-token"];
  const providedAdmin = req.headers?.["x-admin-secret"];

  if (readToken && (secretsMatch(providedRead, readToken) || secretsMatch(bearerToken, readToken))) {
    return next();
  }
  if (adminSecret && (secretsMatch(providedAdmin, adminSecret) || secretsMatch(bearerToken, adminSecret))) {
    return next();
  }

  return res.status(401).json({
    message: "Unauthorized: staff verification is required to access placement reports.",
  });
}

/**
 * Protects Admin Panel management endpoints (`/api/admin/manage/*`).
 * Accepts either:
 * 1. Valid `x-admin-secret` / Bearer matching ADMIN_TRIGGER_SECRET (server automation)
 * 2. Valid short-lived `admin:manage` session token (`x-admin-token` / Bearer)
 * Ordinary `placement:read` staff tokens are strictly REJECTED.
 * Fails closed in production when secrets are missing.
 */
export function verifyAdminPanelAccess(req, res, next) {
  const configuredSecret = process.env.ADMIN_TRIGGER_SECRET;
  const configuredPanelPwd = process.env.ADMIN_PANEL_PASSWORD;
  const isProduction = process.env.NODE_ENV === "production";

  if (!configuredSecret && !configuredPanelPwd && isProduction) {
    return res.status(503).json({
      message: "Server misconfiguration: ADMIN_PANEL_PASSWORD or ADMIN_TRIGGER_SECRET must be set in production.",
    });
  }

  const authHeader = req.headers?.["authorization"] || "";
  const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";

  const adminToken = req.headers?.["x-admin-token"] || bearerToken;
  if (adminToken && verifyAdminSessionToken(adminToken).valid) {
    return next();
  }

  const headerSecret = req.headers?.["x-admin-secret"];
  if (
    configuredSecret &&
    (secretsMatch(headerSecret, configuredSecret) || secretsMatch(bearerToken, configuredSecret))
  ) {
    return next();
  }

  if (!configuredSecret && !configuredPanelPwd && !isProduction) {
    return next();
  }

  return res.status(401).json({
    message: "Unauthorized: administrator authentication required.",
  });
}
