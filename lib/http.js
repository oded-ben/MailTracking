// HTTP plumbing shared by the handlers: constant-time compares, security
// headers, the dashboard session cookie, and the caller's IP.
import crypto from "node:crypto";
import { secret } from "./config.js";

// Constant-time string comparison for secrets (see secret() in config.js). A plain `===` short-circuits on the first mismatched byte,
// which is a textbook timing side-channel - impractical to exploit over the
// internet given normal network jitter, but the fix is free, so do it right.
export function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length === 0) return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// Content-Security-Policy for the two HTML pages (dashboard, login): scripts
// only from this origin (public/dashboard.js, public/login.js), so even if
// escaping ever missed something, injected markup can't run script. Inline
// <style> stays allowed; data: is for the emoji favicon.
const PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:; " +
  "connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
// Everything else (JSON, the pixel, CSV) is never rendered as a page.
const API_CSP = "default-src 'none'; frame-ancestors 'none'";

// Baseline security headers for every response. Endpoints that render
// user-influenced data (dashboard, export) also pass noStore to prevent any
// shared/proxy caching of a response reachable via a secret in the URL.
export function securityHeaders(res, { noStore = false, html = false } = {}) {
  res.setHeader("Content-Security-Policy", html ? PAGE_CSP : API_CSP);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  if (noStore) res.setHeader("Cache-Control", "private, no-store, must-revalidate");
}

// --- Dashboard login session -----------------------------------------------
// Replaces the old ?k=SHARED_SECRET-in-the-URL pattern for /dashboard and
// /api/export. A real login (POST the password once) sets a signed, expiring
// cookie instead - nothing secret ever sits in a URL, browser history, or a
// screenshot again. Stateless on purpose: no session store, no new secret to
// manage - the token is just an expiry timestamp HMAC-signed with
// SESSION_SECRET, verified with the same safeEqual() used everywhere else.
const SESSION_COOKIE = "mt_session";
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days - a personal tool, not a bank

function hmac(payload) {
  return crypto.createHmac("sha256", secret("SESSION_SECRET")).update(payload).digest("hex");
}

export function createSessionToken() {
  const payload = String(Date.now() + SESSION_TTL_MS);
  return Buffer.from(`${payload}.${hmac(payload)}`).toString("base64url");
}

export function verifySessionToken(token) {
  if (typeof token !== "string" || !token) return false;
  try {
    const decoded = Buffer.from(token, "base64url").toString("utf8");
    const dot = decoded.lastIndexOf(".");
    if (dot === -1) return false;
    const payload = decoded.slice(0, dot);
    const sig = decoded.slice(dot + 1);
    if (!safeEqual(sig, hmac(payload))) return false;
    const exp = Number(payload);
    return Number.isFinite(exp) && Date.now() < exp;
  } catch {
    return false;
  }
}

export function parseCookies(req) {
  const header = req.headers.cookie || "";
  const out = {};
  header.split(";").forEach((pair) => {
    const i = pair.indexOf("=");
    if (i === -1) return;
    const k = pair.slice(0, i).trim();
    const v = pair.slice(i + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  });
  return out;
}

export function hasValidSession(req) {
  return verifySessionToken(parseCookies(req)[SESSION_COOKIE]);
}

export function sessionCookieHeader(token) {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

export function clearSessionCookieHeader() {
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}

// The caller's IP as Vercel reports it (first x-forwarded-for hop). Used only
// as a rate-limit bucket key with a short expiry; never stored on a record.
export function clientIp(req) {
  const xff = String(req.headers["x-forwarded-for"] || "");
  return xff.split(",")[0].trim() || String(req.headers["x-real-ip"] || "").trim() || "unknown";
}

// Parsed JSON request body, or null. Vercel usually parses it already; a raw
// string (wrong Content-Type) is parsed here.
export function readJsonBody(req) {
  let b = req.body;
  if (typeof b === "string") {
    try {
      b = JSON.parse(b);
    } catch {
      return null;
    }
  }
  return b && typeof b === "object" ? b : null;
}

// Dashboard-level actions (snooze, star, delete, the Outlook switch): allowed
// with the signed-in session cookie, or the ADMIN_KEY in X-Track-Key for
// scripting. Sends the 403 itself; callers just `if (!requireAdmin(...)) return;`.
export function requireAdmin(req, res, name) {
  const viaKey = safeEqual(req.headers["x-track-key"] || "", secret("ADMIN_KEY"));
  if (viaKey || hasValidSession(req)) return true;
  console.warn(`[${name}] rejected: no valid session or key`, { ip: clientIp(req) });
  res.status(403).json({ error: "forbidden" });
  return false;
}
