// GET /api/addin-status  — asked by the Outlook add-in on every send: is Outlook
// tracking switched on? Public on purpose (the add-in has no secret) and it only
// reveals on/off. The switch itself is /api/addin-toggle, behind the login.
import { isAddinEnabled, securityHeaders } from "../lib/tracker.js";

export default async function handler(req, res) {
  securityHeaders(res);
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.status(200).json({ enabled: await isAddinEnabled() });
}
