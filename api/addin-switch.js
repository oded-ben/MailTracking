// /api/addin-switch — the master switch for Outlook tracking.
//   GET   -> { enabled }  asked by the Outlook add-in on every send. Public on
//            purpose (the add-in has no secret); it only reveals on/off.
//   POST  { enabled: true|false }  dashboard button. Same auth as /api/snooze:
//            the dashboard's session cookie, or the X-Track-Key header.
// (One file for both because the Vercel Hobby plan caps a deployment at 12
// serverless functions.)
import { isAddinEnabled, setAddinEnabled, safeEqual, securityHeaders, hasValidSession } from "../lib/tracker.js";

export default async function handler(req, res) {
  securityHeaders(res);
  res.setHeader("Cache-Control", "no-store, max-age=0");

  if (req.method === "GET") {
    return res.status(200).json({ enabled: await isAddinEnabled() });
  }
  if (req.method !== "POST") return res.status(405).json({ error: "GET or POST only" });

  const viaKey = safeEqual(req.headers["x-track-key"] || "", process.env.SHARED_SECRET || "");
  if (!viaKey && !hasValidSession(req)) {
    console.warn("[addin-switch] rejected: no valid session or key", { ip: req.headers["x-forwarded-for"] });
    return res.status(403).json({ error: "forbidden" });
  }

  let b = req.body;
  if (typeof b === "string") {
    try {
      b = JSON.parse(b);
    } catch {
      b = null;
    }
  }
  if (!b || typeof b.enabled !== "boolean") return res.status(400).json({ error: "enabled must be true or false" });

  await setAddinEnabled(b.enabled);
  res.status(200).json({ ok: true, enabled: b.enabled });
}
