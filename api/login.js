// GET /login   — the sign-in page (redirects to /dashboard if already signed in)
// POST /login  — { password } -> sets the session cookie, or 401
import {
  safeEqual,
  securityHeaders,
  createSessionToken,
  sessionCookieHeader,
  hasValidSession,
  clientIp,
  rateLimit,
  readJsonBody,
  secret,
} from "../lib/tracker.js";
import { BASE_CSS, HEAD, LOGO } from "../lib/ui.js";

// Password guesses allowed per IP per 15 minutes (successful sign-ins count too;
// you sign in about once a month, so this never gets in the way).
const LOGIN_ATTEMPTS_PER_15_MIN = 10;

export default async function handler(req, res) {
  securityHeaders(res, { noStore: true, html: true });

  if (req.method === "GET") {
    if (hasValidSession(req)) {
      res.setHeader("Location", "/dashboard");
      return res.status(302).end();
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.status(200).send(loginPage());
  }

  if (req.method !== "POST") return res.status(405).json({ error: "GET/POST only" });

  if (!(await rateLimit("login", clientIp(req), LOGIN_ATTEMPTS_PER_15_MIN, 900))) {
    console.warn("[login] rate limited", { ip: clientIp(req) });
    return res.status(429).json({ ok: false, error: "Too many attempts. Try again in 15 minutes." });
  }

  const b = readJsonBody(req);
  const password = String((b && b.password) || "");

  if (!safeEqual(password, secret("DASHBOARD_PASSWORD"))) {
    console.warn("[login] rejected: wrong password", { ip: req.headers["x-forwarded-for"] });
    return res.status(401).json({ ok: false, error: "Wrong password." });
  }

  res.setHeader("Set-Cookie", sessionCookieHeader(createSessionToken()));
  res.status(200).json({ ok: true });
}

function loginPage() {
  return `${HEAD}<title>Sign in</title>
<style>${BASE_CSS}
  body{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:16px}
  form{width:328px;max-width:100%;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:28px;display:flex;flex-direction:column;gap:18px}
  h1{font-size:18px;font-weight:650}
  label{display:block;font-weight:600;margin-bottom:6px}
  .field{display:flex;border:1px solid var(--field);border-radius:8px}
  .field.bad{border-color:var(--bad)}
  .field input{flex:1;min-width:0;height:44px;padding:0 12px;font-size:16px;border:0;border-radius:8px;background:none}
  #show{min-width:60px;color:var(--acc);font-weight:600}
  #err{color:var(--bad);font-size:13px;margin-top:6px}
  #go{border-radius:8px;background:var(--acc);color:var(--onacc);font-weight:600}
</style></head><body>
<form id="f">
  <div class="brand">${LOGO}<h1>MailTracking</h1></div>
  <div>
    <label for="p">Password</label>
    <div class="field" id="field"><input type="password" id="p" autofocus autocomplete="current-password" aria-describedby="err"><button type="button" id="show" aria-label="Show password">Show</button></div>
    <div id="err" role="alert"></div>
  </div>
  <button type="submit" id="go">Sign in</button>
</form>
<script src="/login.js" defer></script></body></html>`;
}
