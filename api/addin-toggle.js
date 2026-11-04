// POST /api/addin-toggle  — dashboard button: switch Outlook tracking on or off.
// Body: { enabled: true|false }. Same auth as /api/snooze: the dashboard's
// session cookie, or the X-Track-Key header (SHARED_SECRET).
import { setAddinEnabled, safeEqual, securityHeaders, hasValidSession } from "../lib/tracker.js";

export default async function handler(req, res) {
  securityHeaders(res);
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const viaKey = safeEqual(req.headers["x-track-key"] || "", process.env.SHARED_SECRET || "");
  if (!viaKey && !hasValidSession(req)) {
    console.warn("[addin-toggle] rejected: no valid session or key", { ip: req.headers["x-forwarded-for"] });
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
