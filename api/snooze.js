// POST /api/snooze  — dashboard button: stop (or resume) the "not opened"
// nudge for one message. Body: { id, snoozed }. Accepts either the
// dashboard's own session cookie (normal case - the browser sends it
// automatically) or the X-Track-Key header (ADMIN_KEY), kept as a
// scripting escape hatch for calling this outside the dashboard.
import { setSnoozed, securityHeaders, requireAdmin, readJsonBody } from "../lib/tracker.js";

export default async function handler(req, res) {
  securityHeaders(res);
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  if (!requireAdmin(req, res, "snooze")) return;

  const b = readJsonBody(req);
  if (!b || !b.id) return res.status(400).json({ error: "missing id" });

  const m = await setSnoozed(b.id, !!b.snoozed);
  if (!m) return res.status(404).json({ error: "not found" });

  res.status(200).json({ ok: true, snoozed: m.snoozed });
}
