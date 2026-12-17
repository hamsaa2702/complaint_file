<div align="center">
  <h1>ResolveTrack</h1>
  <p><strong>A clear path from community complaint to reviewed resolution.</strong></p>
  <p><code>Node.js 26</code> · <code>Express 5</code> · <code>SQLite</code> · <code>Optional Gemini chat</code></p>
</div>

ResolveTrack is a complaint-handling workspace for reporting local issues, organizing evidence, and reviewing every action through resolution. The server-backed site provides role-based accounts and persistent complaint records. Opening `squid4/index.html` directly launches a fictional, read-only demo without a login.

> **Demo notice:** Sample complaints, locations, departments, activity, and evidence are fictional. The local/static demo does not submit or store real complaints.

**Static preview:** https://hamsaa2702.github.io/complaint_file/?demo=1

## Explore the pages

| Page | What it contains |
| --- | --- |
| **Overview** | Complaint totals, status snapshots, department workload, and recently updated reports for the signed-in user or staff queue. |
| **Complaint register** | Search and filter complaints; citizens see their own reports while staff see their department queue. |
| **Complaint details** | Complaint summary, attached evidence and descriptions, and an oldest-to-newest timeline with the author and time of each update. Authorized staff can record actions and assignments. |
| **Track by ID** | Look up a complaint’s current status, then open its full authorized history. |
| **Performance analytics** | Filter workload and resolution metrics, review overdue reports, and export selected summaries. |
| **Departments** | Browse suggested routing destinations. The included labels are illustrative, not verified government contacts. |
| **Issue map** | View an illustrative sample map; locations are not geocoded and no live map provider is connected. |
| **Smart complaint assistant** | Get local category/routing suggestions and, when configured, ask the server-backed AI assistant questions. |
| **Account & security** | Manage verified contacts, privacy and notification preferences, passwords, active sessions, and recent security activity. |
| **How it works** | Read the complaint workflow and privacy/reporting notes. |
| **New complaint** | Submit a title, category, location, description, optional single evidence file, and optional evidence description. |

## Project map

| Path | Purpose |
| --- | --- |
| `squid4/` | Browser UI, local fictional demo, and its sample assets. |
| `server.js` | Express app, authentication, complaint APIs, access control, and SQLite migrations. |
| `schema.sql` | Current database schema reference. |
| `test/` | API, authentication, AI, evidence, and rate-limit tests. |
| `render.yaml` | Render web-service and persistent-storage blueprint. |

## Contents

- [Run locally](#run-the-website-locally)
- [Pages and features](#explore-the-pages)
- [Accounts and authentication](#accounts-and-authentication)
- [Database, backups, and storage](#database-migrations-and-demo-data)
- [Configuration](#configuration)
- [Deployment checklist](#deployment-checklist)
- [Verification](#verification)

## Run the website locally

Use Node.js 26 on Windows (64-bit) with the bundled npm. The project requires Node 26 and uses `better-sqlite3` 13.2 or newer in the 13.x range for its native SQLite binding. Install Node.js 26 from the [official Node.js 26 archive](https://nodejs.org/dist/latest-v26.x/) if needed. In PowerShell, from the project directory, confirm the runtime, install the locked dependencies, and verify SQLite before starting:

```powershell
node --version # Should print v26.x.x
npm.cmd --version
npm.cmd ci
npm.cmd run check:sqlite
$env:NODE_ENV = "development"
$env:AUTH_EMAIL_MODE = "local-test"
$env:AUTH_CODE_SECRET = (node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")
$env:GEMINI_API_KEY = "set-your-key-in-this-terminal"
npm.cmd start
```

Open <http://localhost:3000> and register an account. In local-test mode, email verification codes are shown only to localhost. The chatbot uses Gemini when `GEMINI_API_KEY` is configured; without it, the app clearly uses local rule-based guidance. Do not put an API key in browser code or commit it to source control.

In PowerShell, use `npm.cmd` rather than `npm` if script execution policy blocks the `npm.ps1` shim. After changing Node versions, run `npm.cmd ci` under Node 26 to reinstall the native addon, then `npm.cmd run check:sqlite`. This Windows Node 26 setup built the addon successfully with Python and Visual Studio Build Tools. If installation reports `node-gyp` errors, install Python 3 and Visual Studio Build Tools with the **Desktop development with C++** workload and a Windows SDK, then rerun `npm.cmd ci`.

The fictional UI preview also opens explicitly at `squid4/index.html?demo=1`. Neither the local-file nor static preview submits or stores real complaints or uses live Gemini.

## Deploy as a website

The `squid4` folder is published as a fictional, read-only demo on GitHub Pages by the workflow in `.github/workflows/pages.yml`. Before the first deployment, open this repository's **Settings → Pages** and choose **GitHub Actions** as the build and deployment source. After the workflow succeeds, open <https://hamsaa2702.github.io/complaint_file/?demo=1>. This static preview does not run the Node server, accept accounts or complaints, save changes, or use live Gemini. The server-backed application keeps its existing login.

For the full server-backed application, `render.yaml` defines a Node web service with persistent storage for SQLite and evidence files. Create a Render Blueprint from this repository and provide `GEMINI_API_KEY` and the SMTP settings as private environment values when prompted. The service uses a persistent disk, which may incur hosting charges. Set up SMTP before allowing account registration; production verification codes are not shown in the browser.

To enable question-specific live AI chat, configure `GEMINI_API_KEY` from [Google AI Studio](https://aistudio.google.com/apikey). The default model is `gemini-3.6-flash`, using Google's OpenAI-compatible chat endpoint. Optionally set `AI_MODEL` or `AI_API_URL`. `OPENAI_API_KEY` is also supported as a fallback; Gemini is preferred when both keys are set. The live chat endpoint requires an authenticated account and allows up to 10 requests per account per minute.

## Accounts and authentication

- Citizens register with an email address and optional international-format mobile number. Accounts remain inactive until the correct email verification code is entered. Codes are single-use, expire after 10 minutes, allow five guesses, and can be requested at most five times per hour with at least one minute between requests.
- Passwords must contain at least 8 characters, one uppercase and lowercase letter, one number, and one special character. The same rules are enforced in the UI and API. Passwords are hashed with Node.js `scrypt`; passwords and verification codes are not stored or logged in plaintext.
- Sign-in requires the verified email and password. Repeated failed sign-ins trigger a 15-minute lock. Authentication and verification requests are limited to 20 per IP per 15 minutes; AI chat is limited to 10 requests per account per minute. Configure the shared Redis settings below to enforce these limits across server instances; without Redis, the local in-memory limiter is per process.
- Admin sign-in requires a second, short-lived code after the password. Admins must have a working email delivery provider to sign in.
- Staff and admin accounts are provisioned by an operator from an interactive terminal. Password entry is masked:

  ```powershell
  npm.cmd run create-user -- --email staff@example.test --role staff --department "Water Supply Department" --name "A. Staff"
  npm.cmd run create-user -- --email admin@example.test --role admin --name "Portal Admin"
  ```

- New staff accounts must verify their email before signing in. Admin email ownership is verified by its mandatory sign-in code.
- Sessions use random opaque tokens whose hashes are stored in SQLite. The browser cookie is `HttpOnly`, `SameSite=Lax`, and secure in production. Users can review active sessions, sign out individual sessions, or revoke all other devices. Password changes revoke other sessions and send a security alert when a verified provider is available.
- Users can change primary and backup email/phone contacts after confirming their password and verifying the new contact. Password recovery accepts only a verified primary or backup contact. Recovery requests use a neutral response; reset codes are limited, expire after 10 minutes, and must be exchanged for a single-use, 10-minute password-change grant.
- If an account holder loses all recovery methods, use the operator recovery command only after following an independently verified identity-recovery procedure and recording an operator ID:

  ```powershell
  $env:RESOLVETRACK_OPERATOR_ID = "operator.name"
  npm.cmd run recover-account -- user@example.org
  ```

  The command prompts for identity confirmation and a masked password, revokes active sessions, invalidates outstanding codes/grants, and records the operator ID in the security event log. The account holder should sign in, change contacts, and verify a new recovery method. Operators must not use this as a substitute for identity proof.
- The server scopes citizens to their own complaints and staff to their department. Admins can access all departments. Staff assignment is limited to provisioned staff in the complaint's department.
- There are no demo credentials or public staff/admin registration routes.

## Database, migrations, and demo data

`schema.sql` documents the current schema. On startup, `server.js` applies additive migrations to the configured SQLite database. Existing complaint rows are preserved. Legacy history is moved to the action-history table. Legacy inline evidence that has an allowed file type, a valid signature, and is within the current size limit is moved to the private evidence directory; skipped legacy attachments are counted in the server log. Existing complaints without an owner remain visible to admins only; they are not silently attributed to a citizen.

The former browser demo records are not automatically inserted into a real database. Start with an empty database or import records through a deliberate, reviewed migration rather than overwriting current data. Do not copy real data into the sample UI.

### Backup and restore

Back up the SQLite database and evidence directory together: evidence rows in SQLite refer to files in that directory. Stop the app/service first so no complaint or upload changes during the snapshot, then run this from the project folder. Use a new backup folder on a separate, access-controlled drive:

```powershell
npm.cmd run backup -- "D:\ResolveTrackBackups\snapshot-2026-12-17"
```

The command uses SQLite's online backup API (safe with WAL databases) and copies the evidence directory into the same snapshot. The target must not already exist and must be outside the public website and evidence directories. Protect backups like the live database because they contain complaint details and private evidence. Keep multiple dated snapshots and periodically test a restore.

To restore, stop the service and first preserve the current database and evidence directory under new `.before-restore-<date>` names. Copy the snapshot's database file back to `DATABASE_PATH` and its `evidence` folder back to `EVIDENCE_DIR`, keeping the configured directory names. Restore both from the same snapshot; never restore only one. Confirm ownership, permissions, and free disk space before restarting. Keep the pre-restore copies until the app has been checked.

### Storage and SQLite safeguards

The database and evidence directory are rejected at startup if they resolve inside the publicly served `squid4` directory. SQLite uses WAL journaling, full synchronous commits, a busy timeout, secure-delete, and a bounded WAL journal size. Keep both data paths on persistent storage, not the deploy's temporary filesystem.

Evidence remains limited to one file per complaint and 5 MB per file. `MAX_EVIDENCE_STORAGE_BYTES` caps total uploaded evidence (default 512 MiB), and `MIN_FREE_DISK_BYTES` reserves free space on the evidence volume (default 50 MiB). When either limit is reached, new uploads receive an explicit insufficient-storage response; existing complaints and evidence remain available.

Monitor the full data volume, not just the evidence folder: SQLite database, WAL activity, backups, logs, and evidence all consume disk. On Windows, inspect evidence usage with:

```powershell
(Get-ChildItem $env:EVIDENCE_DIR -File -Recurse | Measure-Object -Property Length -Sum).Sum
$volume = (Split-Path $env:EVIDENCE_DIR -Qualifier).TrimEnd(':')
Get-PSDrive -Name $volume
```

On Render, monitor the persistent disk in the service dashboard and keep backup snapshots on separate storage. Leave room for database growth, temporary uploads, WAL checkpoints, and restores; do not treat the evidence cap as the disk's total capacity.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `DATABASE_PATH` | `./resolvetrack.db` | SQLite database file |
| `EVIDENCE_DIR` | `./private-evidence` | Private evidence-file directory |
| `MAX_EVIDENCE_STORAGE_BYTES` | `536870912` | Maximum total evidence-file storage (512 MiB) |
| `MIN_FREE_DISK_BYTES` | `52428800` | Minimum free bytes required on evidence volume before uploads (50 MiB) |
| `SESSION_HOURS` | `12` | Session lifetime |
| `RESPONSE_TARGET_HOURS` | `72` | Overdue threshold shown in the UI and reports |
| `COOKIE_SECURE` | `true` in production, otherwise `false` | Force Secure session cookies |
| `TRUST_PROXY` | `false` | Set to `true` only behind a trusted TLS reverse proxy |
| `AUTH_CODE_SECRET` | random per process outside production | HMAC key for one-time code and lockout hashes; required in production, at least 32 characters |
| `AUTH_EMAIL_MODE` | provider mode | Set to `local-test` only for localhost development without SMTP |
| `APP_BASE_URL` | unset | Public HTTPS base URL for complaint email unsubscribe links |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` | unset | Transactional email provider settings |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_MESSAGING_SERVICE_SID` | unset | Twilio SMS provider credentials |
| `GEMINI_API_KEY` | unset | Optional Google AI Studio API key for live assistant replies |
| `OPENAI_API_KEY` | unset | Optional OpenAI fallback key; Gemini is preferred if both are set |
| `AI_MODEL` | `gemini-3.6-flash` | Chat completion model name |
| `AI_API_URL` | Gemini OpenAI-compatible chat URL | Optional chat completion endpoint override |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | unset | Optional shared rate-limit store; configure both for multi-instance deployments |

Use a persistent, access-controlled volume for both SQLite and `EVIDENCE_DIR`; back them up together. Keep the database and evidence directory out of public/static hosting.

The server sends a Content Security Policy and standard browser security headers. The policy permits the app's same-origin JavaScript and API requests, its inline styles, and the image/video preview formats used by the current UI; it blocks inline scripts, plugins, and framing. HSTS is sent only in production.

### Email and SMS providers

Email verification, administrator codes, recovery codes, security alerts, and optional complaint updates require a configured SMTP-compatible transactional email provider. Set all SMTP settings and use the provider's API/SMTP credential (for example, an account-scoped API key); **do not use a normal Gmail account password**. The public `/api/meta` endpoint checks provider readiness, and the UI clearly distinguishes local testing, configured providers, and unavailable delivery. A provider outage does not block saving a complaint; the user receives an in-app delivery-failure notice.

SMS uses the Twilio Messaging Service API. Configure an account SID, auth token, and Messaging Service SID in environment variables. Twilio account setup, sender/number verification, regional rules, and carrier/message charges apply. No SMS is sent when those credentials are missing or the provider check fails. Phone verification and SMS notifications require a verified phone and an available provider.

The app does not load `.env` files. Keep credentials in the deployment platform's secret manager or protected process environment, never in source control or logs. `APP_BASE_URL` should be the canonical HTTPS origin so optional email notifications can include an unsubscribe link.

## Evidence and personal data

Evidence uploads are limited to one file per complaint and 5 MB per file, and accepted only for JPEG, PNG, GIF, WebP, MP4, and WebM files after a signature check. Each uploaded file may include an optional description of up to 240 characters. Files are stored outside SQLite under generated opaque names with restrictive file permissions. Downloads pass through an authenticated, complaint-scoped endpoint; the evidence directory is never mounted as static content.

Citizens can opt in to sharing their verified primary email or phone with department staff handling their complaint. Staff receive only opted-in, verified details; they never receive backup contacts. Complaint contact text and account contact data are not included in CSV/JSON exports. Evidence contents and history notes are also excluded. Live AI chat sends conversation text to the configured model provider; it does not include complaint records or account contact details. Without a provider, assistant messages stay in the browser. Tell users about provider processing and applicable retention before enabling live chat in production. Review retention, privacy notices, consent, and lawful handling of uploaded data before production.

## Workflow, reports, and notifications

New reports are routed by category. Staff see their department queue and can assign complaints to staff in that department, add an action note, and update status. Citizens can track, escalate, or reopen their own complaints. Submission, assignment, escalation, reopening, and status changes generate in-app notifications; optional email/SMS delivery follows each user's preferences. Security alerts are separate from optional complaint notifications. Users may disable optional email/SMS in account settings or use an unsubscribe link. Delivery failures are shown in-app and logged without storing credentials or codes.

The first-response target is configurable with `RESPONSE_TARGET_HOURS` and displayed in the dashboard and analytics. A complaint is overdue only if no department staff/admin action has been recorded before the target; resolving time is reported separately. Reports support submission-date and department filters, status/category/department counts, overdue counts, and average resolution time where resolved-date data is available.

## Deployment checklist

This project includes local account authentication but is not a turnkey public-sector production deployment. Before exposing it publicly:

1. Terminate TLS at a trusted reverse proxy and set `NODE_ENV=production` (or `COOKIE_SECURE=true`). Set `TRUST_PROXY=true` only when the app is reachable exclusively through that trusted proxy.
2. Set and test secure `DATABASE_PATH` and `EVIDENCE_DIR` persistent storage, backups, restore procedures, file permissions, disk quotas, and retention. Keep both paths outside `squid4`.
3. Use a process supervisor and a supported Node.js release; restrict direct network access to the app and SQLite/evidence volumes.
4. Configure a persistent `AUTH_CODE_SECRET` of at least 32 random characters. Do not rotate it casually: outstanding code hashes will stop validating.
5. Configure and test SMTP delivery and, if used, Twilio SMS. Confirm admin code delivery, verification, reset, complaint updates, unsubscribe behavior, and delivery-failure handling.
6. Configure both `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` from an Upstash Redis REST database to share the app's atomic authentication and AI rate limits across instances. Without these values, limits are in-memory and per process, which is convenient for local development and suitable only for a single server instance. If the configured Redis service is unavailable, rate-limited auth and AI requests fail closed with a temporary error.
7. Establish and document identity checks, operator authorization and dual-control expectations for account recovery, staff offboarding, audit retention, operational alerts, and privacy/legal policies.
8. Existing installations receive additive schema migrations and complaint data is preserved. Existing accounts must verify their email the next time they sign in; previously stored addresses are not automatically treated as verified.
9. Replace sample department routing labels with verified service areas and operational ownership. The map and rule-based complaint helper are illustrative, not connected to official data.

## Verification

```powershell
npm.cmd test
```

This runs the API, security-header, evidence-quota, AI, and shared-rate-limit tests using Node's built-in test runner. `npm.cmd ci` runs the `better-sqlite3` native install and the `postinstall` SQLite smoke check; dependency installation fails explicitly if the binding cannot be loaded.
