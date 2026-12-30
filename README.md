# MailTracking

A tiny self-hosted email open tracker for **Outlook** (an Office Add-in that works in
Classic, New Outlook, Outlook on the web, Mac and Mobile) and **Gmail's web UI** (a
Chrome extension) — both report to the same backend and dashboard.

You get an email when:

- a tracked message is **opened for the first time** (with how long after sending),
- a message is **still not opened** after N hours (default 24),
- a message is **opened many times in a short window** (default: 3+ opens in 30 min).

No subscription. Runs on Vercel + Upstash + Resend free tiers.

> **The old Outlook VBA macro is retired.** The add-in covers every Outlook client,
> including Classic, so the macro is no longer needed (it is kept in
> [`alt/outlook-macro/`](alt/outlook-macro/) for reference). See
> [Retiring the macro](#retiring-the-vba-macro).

## How it works

1. The Outlook add-in (or the Gmail extension) runs on every send: it generates
   a unique ID, POSTs the subject + recipients + sending account to `/register`,
   and drops a 1x1 invisible image into the HTML body pointing at `/o/<id>.gif`.
2. When the recipient's mail client loads that image, the Vercel function logs the
   hit to Upstash Redis and emails you via Resend.
3. A Vercel cron calls `/api/cron` to nag about messages that were never opened
   (or, in digest mode, to send one daily summary — see below).

```
Outlook/Gmail ──register──▶ Vercel /register ──▶ Upstash Redis
      │                                             ▲
      └── pixel in email ──▶ Vercel /o/<id>.gif ────┘──▶ Resend ──▶ your inbox
```

## Project layout

```
api/pixel.js       GET  /o/<id>.gif   log open + alerts, return the pixel
api/register.js    POST /register     called by the Outlook add-in / Gmail extension
api/dashboard.js   GET  /dashboard    every tracked email: search, filters, details panel, snooze, star, delete
api/important.js   POST /api/important  star a row: extra not-opened reminders at 3 and 7 days
api/addin-switch.js GET/POST /api/addin-switch  Outlook tracking on/off (add-in reads it on every send; dashboard button flips it)
api/delete.js      POST /api/delete  permanently remove tracked emails (dashboard bulk delete)
api/snooze.js      POST /api/snooze   stop the "not opened" nudge for one message
api/export.js      GET  /api/export   every tracked message as a CSV download
api/cron.js        GET  /api/cron     "not opened" sweep / digest send (Vercel cron)
api/addin-commands.js  GET /outlook-addin/commands.js   Office Add-in handler (generated per-request)
lib/tracker.js     shared: Redis client, config, Resend sender, sweep, digest
vercel.json        routes (/o, /register, /dashboard, /outlook-addin/commands.js) + cron
alt/outlook-macro/    the retired Outlook Classic VBA macro (kept for reference)
public/outlook-addin/  Office Add-in manifest + icons — see "Office Add-in" below
alt/cloudflare/       the same tool as a single Cloudflare Worker (not needed for Vercel)
alt/gmail-extension/  Chrome extension covering Gmail's web UI — see its own README
```

**Gmail:** if your Gmail account is added inside Outlook, the add-in tracks it like any
other account. If you compose directly at mail.google.com, install
`alt/gmail-extension/` (unpacked, a couple of minutes) — details in that folder's README.

---

## Setup (~15 min, one time)

### 1. Resend (sends the alert emails)

1. Sign up at <https://resend.com> **using the address you want alerts delivered to**
   (this is your `NOTIFY_TO`). On the free plan the built-in `onboarding@resend.dev`
   sender can only email your own account address — fine for self-alerts. To send
   elsewhere, verify a domain later and set `NOTIFY_FROM`.
2. **API Keys → Create API Key**, copy it.
   If this Resend account is shared with other apps, give this one its own key
   (sending access only). Every email it sends is also tagged `app=mailtracking`,
   so webhooks and logs can tell tracker mail apart.

### 2. Deploy to Vercel

The repo is already on GitHub, so use the Git integration:

1. <https://vercel.com/new> → **Import** `oded-ben/MailTracking`.
2. Framework preset: **Other**. Leave build/output settings empty. Click **Deploy**
   (the first deploy will 500 until env vars + storage are set — that's expected).
3. **Storage** tab → **Create Database** → **Upstash Redis** (Marketplace) →
   connect it to this project. This auto-adds `KV_REST_API_URL` /
   `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL` / `_TOKEN`) — the code accepts
   either.
4. **Settings → Environment Variables** — add:

   | name | value | required |
   |---|---|---|
   | `DASHBOARD_PASSWORD` | your `/login` password | yes |
   | `SESSION_SECRET` | long random string; signs the login cookie (change it to log out every device) | yes |
   | `ADMIN_KEY` | long random string; `X-Track-Key` for scripted dashboard actions and `?k=` for a manual `/api/cron` run | yes |
   | `GMAIL_KEY` | long random string; goes in the Gmail extension, can only register Gmail sends | if using the Gmail extension |
   | `SHARED_SECRET` | legacy all-in-one secret: any of the four above that is unset falls back to it. Remove once they are all set | no |
   | `RESEND_API_KEY` | from step 1 | yes |
   | `NOTIFY_TO` | where alerts are sent | yes |
   | `CRON_SECRET` | long random string (Vercel sends it to `/api/cron`) | recommended |
   | `NOTIFY_FROM` | `Email Tracker <onboarding@resend.dev>` | no |
   | `TRACKER_TZ` | e.g. `Asia/Jerusalem` (default `UTC`; `TZ` is reserved on Vercel) | no |
   | `UNOPENED_HOURS` | default `24` | no |
   | `BURST_WINDOW_MIN` / `BURST_COUNT` | default `30` / `3` | no |
   | `IGNORE_FIRST_SECONDS` | default `15` | no |
   | `RETENTION_DAYS` | how long each tracked email is kept (default `180`) | no |
   | `REGISTER_LIMIT_PER_HOUR` | max `/register` calls per IP per hour (default `200`); sign-in is capped at 10 attempts per IP per 15 min | no |
   | `STALE_DAYS` | dashboard warns when the Outlook add-in or the Gmail extension has registered nothing for this many days (default `7`) | no |
   | `NOTIFY_EVERY_OPEN` | `1` = email on every re-open (noisy) | no |
   | `DIGEST_MODE` | `1` = one daily summary email instead of instant alerts (default `0`) | no |
   | `NOTIFY_SENDER_TOO` | `1` = also cc the sending account on instant alerts (default `0`) | no |
   | `ADDIN_KEY` | long random string, separate from the others — only needed for the Office Add-in (New Outlook/web/Mac/Mobile) | only if using the Office Add-in |

5. **Deployments → Redeploy** so the new env vars take effect.
6. Note your domain, e.g. `https://mailtracking-xxxx.vercel.app`.

> CLI alternative: `npm i -g vercel`, then `vercel link`, `vercel env add ...`,
> `vercel --prod`. Still need the Upstash store from the dashboard.

### 3. Smoke-test

- `https://<domain>/o/test.gif` → a blank 1x1 image (200)
- `https://<domain>/login` → a sign-in form; the password is your `DASHBOARD_PASSWORD` (see "Signing in" below)
- `https://<domain>/api/cron?k=<ADMIN_KEY>` → `{"ok":true,"candidates":0,"sent":0}`

### 4. Outlook add-in (adds the pixel)

Deploy the Office Add-in as described in [Office Add-in](#office-add-in-classic-new-outlook-outlook-on-the-web-mac-mobile)
below (admin center → Integrated apps → upload `manifest.xml`). Nothing to paste into
Outlook itself.

### 5. Send yourself a test

From another account, email your tracked mailbox, open it, and watch for the alert
plus a row on `/dashboard`.

---

## Cron frequency

`vercel.json` runs the sweep once a day (`0 9 * * *`). **Vercel Hobby rejects the
entire deploy** if a cron is scheduled more than once/day — this isn't a soft
throttle, the build fails outright. Upgrade to Pro to run it hourly instead. Either
way you can hit `/api/cron?k=<ADMIN_KEY>` manually any time, and the
first-open / burst alerts are real-time regardless (they fire from the pixel, not
the cron) — only the "not opened" nudge (and digest sending) is affected by the
schedule.

## Tuning

Change any env var in Vercel → **Settings → Environment Variables**, then redeploy.

## Digest mode

By default every first-open, burst, and not-opened event emails you the moment it
happens. Set `DIGEST_MODE=1` to switch to **one email a day** instead, sent from
the same daily cron: a single message listing everything that opened since the
last digest plus anything newly crossing the not-opened threshold. Quiet days
(nothing to report) send nothing. Switching modes takes effect immediately — it
only changes how already-detected events get delivered, not detection itself.

## Notifying the sender's own address

By default every alert goes to the single `NOTIFY_TO` address, regardless of
which of your accounts (Outlook or Gmail) sent the tracked email. Set
`NOTIFY_SENDER_TOO=1` to also cc the *sending* account on instant alerts (not
digest mode) whenever that account looks like a real email address.

**Read this before enabling it:** Resend's free `onboarding@resend.dev` sender
can only deliver to the one address your Resend account was signed up with.
If your Outlook and Gmail accounts use different addresses, alerts to whichever
one *isn't* your Resend signup address will be silently dropped by Resend, not
by this code — `NOTIFY_TO` will still get every alert either way, so nothing is
lost, but the second address won't reliably receive anything until you verify a
real sending domain in Resend (removes the one-recipient restriction entirely).

## Signing in

On the dashboard, **click an email** to see its activity (each load, whether it counted, which
client; the raw User-Agent is under Technical details). Tick any rows (the header box selects
all shown) and press **Delete** to remove them permanently (handy for test sends and
duplicates); **Snooze** only silences the not-opened nudge for that row (it also leaves it out
of the digest). The **star** marks a row Important: if it is still unopened you get extra
reminders at 3 and 7 days, not just the one at 24 h. Every Sunday the daily cron also emails you a CSV backup of the whole table (`/api/cron?k=<ADMIN_KEY>&backup=1` sends one on demand). Records are kept
`RETENTION_DAYS` (180) days, and the daily not-opened sweep only looks at the past week
so its cost stays flat as history grows.

`/dashboard` and `/api/export` require signing in at **`/login`** — the password
is your `DASHBOARD_PASSWORD`. On success you get a signed, HttpOnly session cookie
(30 days) instead of a secret sitting in the URL, so `/dashboard` is now safe to
bookmark, share a screenshot of by accident, or leave in browser history.
**Log out** on the dashboard clears it. There's no separate user database or
password to manage — the cookie is just an expiry timestamp signed with
`SESSION_SECRET`, verified on every request; nothing is stored server-side.
Changing `SESSION_SECRET` signs out every browser. Snooze, star, delete and the
Outlook switch accept either that session (the dashboard's own calls use it
automatically) or an `X-Track-Key: <ADMIN_KEY>` header, kept as an escape hatch
for calling them outside the browser. Sign-in is limited to 10 attempts per IP
per 15 minutes.

### Moving off `SHARED_SECRET`

Older deployments used one `SHARED_SECRET` for all of the above. It still works
as a fallback, so nothing breaks on deploy. To split it:

1. In Vercel, add `DASHBOARD_PASSWORD`, `SESSION_SECRET`, `ADMIN_KEY` and
   `GMAIL_KEY` (each a different long random string), then redeploy.
2. In the Gmail extension's popup, replace the key with `GMAIL_KEY` and save.
   Once `GMAIL_KEY` is set, the old `SHARED_SECRET` can no longer register sends.
3. Sign in again at `/login` with `DASHBOARD_PASSWORD` (the new
   `SESSION_SECRET` signs out existing sessions).
4. Update anything that calls `/api/cron?k=` or sends `X-Track-Key` to an admin
   endpoint to use `ADMIN_KEY`.
5. Delete `SHARED_SECRET` from Vercel and redeploy.

## Dashboard: search, sort, snooze, export

`/dashboard` has:
- **filters with counts**: All, Waiting (no open yet and not snoozed), Opened, Important, Snoozed,
- a **status label** per email: *Opened* with the latest open, *Not opened*, or *Maybe opened*
  when the only loads came from Apple Mail, which can load images by itself,
- a **search box** that filters by subject/account/recipient/status as you type,
- **sortable columns** (click Email, Sent or Status, click again to reverse),
- a **Snooze** button per row that permanently stops the "not opened" nudge for
  that one message — use it for cold outreach you don't expect a reply to, so it
  stops nagging you without lying about whether it was actually opened. Doesn't
  affect first-open/burst alerts, which still fire normally if it is opened later.
  Click **Unsnooze** to undo. Opened emails have no such button: there is no nudge left to stop.
- an **Export CSV** link that downloads every tracked message as a CSV: sent
  time, subject, from, to, open count, first-open time, snoozed, status.
- **cards instead of a table** on narrow screens, and a light/dark mode that follows your
  system until you pick one with the Dark/Light button.

Snooze, star, delete and the Outlook switch update the page in place, so your search and
filter stay. All but delete offer Undo.

## Alert email details

- Every alert subject gets a consistent **`[MailTracking] `** prefix (including
  digests), so it's a one-line filter/label rule in your inbox.
- **Bcc recipients are never logged.** Both the Outlook add-in and the Gmail
  extension exclude Bcc addresses when building the recipient list that gets
  stored and shown — the whole point of Bcc is that recipients don't see each
  other, so it shouldn't end up sitting in a log column either. (One narrow
  exception: the Gmail extension's fallback recipient-detection path, used only
  when Gmail hasn't synced its hidden form fields yet, can't reliably isolate
  Bcc chips and may include them in that specific fallback case.)

## Office Add-in (Classic, New Outlook, Outlook on the web, Mac, Mobile)

Covers every Outlook client: **Classic and New Outlook for Windows**, Outlook on
the web, Mac and Mobile, since they all share this add-in platform. **Requires an Exchange/Microsoft 365-backed mailbox** — it will not
load on a plain IMAP/POP account (confirmed for `oded@humalign.ai` via its
`*.mail.protection.outlook.com` MX record).

Files: `public/outlook-addin/manifest.xml`, `commands.html`, `icon-*.png`, and
`api/addin-commands.js` (the actual handler logic — see why it's a dynamic
function and not a static file, below).

### How it works

Uses Microsoft's event-based "Smart Alerts" extensibility: the manifest
registers an `OnMessageSend` handler that runs when you hit Send, before the
message goes out — the same job `Application_ItemSend` does for Classic, via
a completely different framework (`Office.js`, async/callback-based instead
of VBA's synchronous calls). It reads the subject/recipients, injects the
same invisible pixel, calls `/register`, then **always** calls
`event.completed({ allowEvent: true })` — never blocks or delays sending,
even if the network call fails, guarded by a 4-second safety timeout.

### Why `api/addin-commands.js` is a function, not a static file

Real Outlook clients fetch this script over the open internet — unlike the
Gmail extension (its key lives in
`chrome.storage.sync`, entered via the popup, never in code), anything this
serves is effectively public; anyone can view-source it. So it can't embed
any of the private secrets. Instead it's generated per-request with a separate,
deliberately low-privilege `ADDIN_KEY` — if that leaks, the only thing it
enables is creating junk `/register` entries; it cannot read the dashboard,
export data, or snooze/unsnooze anything, since those still require the
dashboard session or `ADMIN_KEY`, never embedded in anything publicly servable.
`api/register.js` accepts `ADDIN_KEY` for `addin-` ids only and `GMAIL_KEY` for
`gmail-` ids only.

### Setup

1. Add the env var: `ADDIN_KEY` — a long random string, separate from
   the other secrets (already generated and set for this deployment).
2. Sideload the manifest for your mailbox: **Outlook on the web → Settings
   (gear icon) → General → Manage add-ins → My add-ins → Add a custom add-in
   → Add from URL** → paste `https://<domain>/outlook-addin/manifest.xml`.
3. It then applies across New Outlook on Windows, Outlook on the web, Mac,
   and Mobile for that mailbox — no separate install per client.
4. Send a test and check the dashboard.

### Known risks worth knowing about

- **`OnMessageSend` async-timing quirks are documented, not theoretical** —
  Microsoft's own GitHub issues describe cases where the handler doesn't
  reliably complete before Outlook proceeds. If tracking seems to
  intermittently miss sends from New Outlook specifically (but Classic/Gmail
  are fine), this event's timing behavior is the first place to look.
- **While the macro was still installed, Classic sends were registered twice**
  (macro + add-in). `api/register.js` still collapses such pairs: registrations for
  the same subject and the same recipients (matched by display name, since the
  macro could report an internal Exchange path instead of an email address) within
  10 seconds count as one message. It's harmless now and protects you if the macro
  is ever re-enabled.
- `SendMode="PromptUser"` was chosen deliberately: if the add-in fails to
  load at all, Outlook asks once whether to send anyway rather than silently
  blocking — consistent with this project's "never block the actual send"
  rule throughout.

## What this cannot do (true of every pixel tracker, paid ones included)

- **Recipient blocks remote images** → the open is never recorded. Outlook blocks
  images by default until the user clicks "Download pictures".
- **Security gateways / image proxies** (Mimecast, Proofpoint, Gmail's proxy) fetch
  the pixel themselves → a *false* open, often seconds after you send. The function
  ignores hits inside `IGNORE_FIRST_SECONDS` and sends only **one** burst alert,
  but can't perfectly tell a scanner from a keen reader. It also reads each hit's
  **User-Agent** (never the IP) to label who fetched the pixel: hits from known
  scanners/bots/scripts are discarded as non-opens, and the dashboard and first-open
  alert say *via Gmail / Outlook / browser / Apple Mail*. Apple Mail hits are counted
  but flagged "maybe prefetch", because Apple's Mail Privacy Protection loads images
  on delivery and looks like a real client.
- **Gmail recipients**: Google caches the proxied pixel, so re-opens undercount.
  "Opened many times" is most reliable when the recipient is on Outlook/Apple Mail.
- **Plain-text emails** can't carry a pixel.
- **Multi-recipient sends are tracked in aggregate, not per-recipient** — with
  one shared pixel per email, "opened" means *someone* on the recipient list
  opened it, not which one. True per-recipient attribution would require
  splitting the message into individual sends, which this project deliberately
  doesn't do.
- The recipient is **not told** they're tracked — same as every commercial tracker.
  Consider your local rules / company policy.

## Free-tier headroom

Vercel Hobby: 100 GB-hrs/mo of function time. Upstash free: 10k commands/day
(~a few Redis ops per open). Resend free: 100 emails/day, 3k/month. All far above
one person's send volume.

## Turning Outlook tracking on and off

The dashboard has an **Outlook on / off** switch at the top. While it
is OFF the add-in adds no pixel and registers nothing, so mail you send is simply not
tracked; click it again to resume. The add-in checks `/api/addin-switch` on every send
(in parallel with reading the message, so no extra wait). If that check fails or times
out, tracking stays ON, and sending is never blocked either way. The switch only covers
the Outlook add-in; Gmail is switched off in `chrome://extensions`. **Silent mode:** emails sent while it was ON are still recorded when opened, so the dashboard stays accurate, but while it is OFF no alert or reminder emails go out for them (Gmail rows are unaffected). Reminders for still-unopened mail resume after you switch back ON. `/register` also refuses Outlook registrations while the switch is OFF, because Outlook
caches the add-in script and an out-of-date copy never asks: a message sent that way may
still carry an invisible pixel, but it matches nothing, so no row and no alert. Restart
Outlook to get the current script, which adds no pixel at all. The dashboard
doesn't warn about a silent add-in while the switch is OFF.

## Retiring the VBA macro

The add-in registered every Outlook send over a two-week check (88 add-in rows, no
macro-only sends), so the macro is redundant. To remove it from Outlook: **Alt+F11 →
Project1 → Microsoft Outlook Objects → ThisOutlookSession**, select all, delete, save,
restart Outlook. The old code lives in `alt/outlook-macro/ThisOutlookSession.vba`.

> **Vercel Hobby limit:** a deployment may contain at most 12 serverless functions (every file in `api/`). The project is at that limit, so new endpoints should be folded into existing files.
