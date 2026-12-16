// POST /api/important  — dashboard star button: mark (or unmark) a message as
// Important, which adds extra "still not opened" reminders at 3 and 7 days.
// Body: { id, important }. Same auth as /api/snooze.
import { setFlag, securityHeaders, requireAdmin, readJsonBody } from "../lib/tracker.js";

export default async function handler(req, res) {
  securityHeaders(res);
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  if (!requireAdmin(req, res, "important")) return;

  const b = readJsonBody(req);
  if (!b || !b.id || typeof b.id !== "string") return res.status(400).json({ error: "missing id" });

  const m = await setFlag(b.id.slice(0, 200), "important", !!b.important);
  if (!m) return res.status(404).json({ error: "not found" });

  res.status(200).json({ ok: true, important: m.important });
}
