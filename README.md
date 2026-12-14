# ResolveTrack

ResolveTrack is a server-backed Express/SQLite website with real authentication, complaint workflows, and an optional Gemini-powered chatbot. The regular site requires the Node.js server; opening `squid4/index.html` directly is not a working deployment.

**Live demo:** <https://complaintfile013.netlify.app>

The live demo uses the built-in example account:
`citizen@example.com` / `ResolveTrack123!`

## Run the website locally

Use Node.js 22 LTS on Windows (64-bit) with the bundled npm. If you have Node.js 26 installed, install the latest Node.js 22.x Windows x64 MSI from the [official Node.js 22 archive](https://nodejs.org/dist/latest-v22.x/) and reopen PowerShell. `better-sqlite3` is a native Node addon; the project pins Node 22 because the current lockfile's version has Windows prebuilt binaries for this supported runtime. The current Node.js 26 runtime is not supported by this dependency version. In PowerShell, from the project directory, confirm the runtime, install the locked dependencies, and verify SQLite before starting:

```powershell
node --version # Should print v22.x.x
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

In PowerShell, use `npm.cmd` rather than `npm` if script execution policy blocks the `npm.ps1` shim. To repair the native addon after changing Node versions, use Node 22 and run `npm.cmd rebuild better-sqlite3`, then `npm.cmd run check:sqlite`. Normal Windows x64 installs use the package's prebuilt addon and do not require a compiler. If installation must build from source (for example, on an unsupported architecture or without access to the prebuilt binary), install Python 3 and Visual Studio Build Tools with the **Desktop development with C++** workload and a Windows SDK, then run `npm.cmd rebuild better-sqlite3 --build-from-source`.

The fictional UI preview is opt-in at `squid4/index.html?demo=1`. It does not submit or store real complaints and cannot use live Gemini.

## Deploy as a website

This project is not configured for static hosting. `render.yaml` defines a Node web service with persistent storage for SQLite and evidence files. Create a Render Blueprint from this repository and provide `GEMINI_API_KEY` and the SMTP settings as private environment values when prompted. The service uses a persistent disk, which may incur hosting charges. Set up SMTP before allowing account registration; production verification codes are not shown in the browser.

To enable question-specific live AI chat, configure `GEMINI_API_KEY` from [Google AI Studio](https://aistudio.google.com/apikey). The default model is `gemini-3.6-flash`, using Google's OpenAI-compatible chat endpoint. Optionally set `AI_MODEL` or `AI_API_URL`. `OPENAI_API_KEY` is also supported as a fallback; Gemini is preferred when both keys are set. The live chat endpoint requires an authenticated account and allows up to 10 requests per account per minute.

## Accounts and authentication

- Citizens register with an email address and optional international-format mobile number. Accounts remain inactive until the correct email verification code is entered. Codes are single-use, expire after 10 minutes, allow five guesses, and can be requested at most five times per hour with at least one minute between requests.
- Passwords must contain at least 8 characters, one uppercase and lowercase letter, one number, and one special character. The same rules are enforced in the UI and API. Passwords are hashed with Node.js `scrypt`; passwords and verification codes are not stored or logged in plaintext.
- Sign-in requires the verified email and password. Repeated failed sign-ins trigger a 15-minute lock; authentication and verification requests are rate-limited per process and per IP.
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

`schema.sql` documents the current schema. Back up an existing database before upgrading. On startup, `server.js` applies additive migrations to the configured SQLite database. Existing complaint rows are preserved. Legacy history is moved to the action-history table. Legacy inline evidence that has an allowed file type, a valid signature, and is within the current size limit is moved to the private evidence directory; skipped legacy attachments are counted in the server log. Existing complaints without an owner remain visible to admins only; they are not silently attributed to a citizen.

The former browser demo records are not automatically inserted into a real database. Start with an empty database or import records through a deliberate, reviewed migration rather than overwriting current data. Do not copy real data into the sample UI.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `DATABASE_PATH` | `./resolvetrack.db` | SQLite database file |
| `EVIDENCE_DIR` | `./private-evidence` | Private evidence-file directory |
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

Use a persistent, access-controlled volume for both SQLite and `EVIDENCE_DIR`; back them up together. Keep the database and evidence directory out of public/static hosting.

### Email and SMS providers

Email verification, administrator codes, recovery codes, security alerts, and optional complaint updates require a configured SMTP-compatible transactional email provider. Set all SMTP settings and use the provider's API/SMTP credential (for example, an account-scoped API key); **do not use a normal Gmail account password**. The public `/api/meta` endpoint checks provider readiness, and the UI clearly distinguishes local testing, configured providers, and unavailable delivery. A provider outage does not block saving a complaint; the user receives an in-app delivery-failure notice.

SMS uses the Twilio Messaging Service API. Configure an account SID, auth token, and Messaging Service SID in environment variables. Twilio account setup, sender/number verification, regional rules, and carrier/message charges apply. No SMS is sent when those credentials are missing or the provider check fails. Phone verification and SMS notifications require a verified phone and an available provider.

The app does not load `.env` files. Keep credentials in the deployment platform's secret manager or protected process environment, never in source control or logs. `APP_BASE_URL` should be the canonical HTTPS origin so optional email notifications can include an unsubscribe link.

## Evidence and personal data

Evidence uploads are limited to 5 MB per file and five files per complaint, and accepted only for JPEG, PNG, GIF, WebP, MP4, and WebM files after a signature check. Files are stored outside SQLite under generated opaque names with restrictive file permissions. Downloads pass through an authenticated, complaint-scoped endpoint; the evidence directory is never mounted as static content.

Citizens can opt in to sharing their verified primary email or phone with department staff handling their complaint. Staff receive only opted-in, verified details; they never receive backup contacts. Complaint contact text and account contact data are not included in CSV/JSON exports. Evidence contents and history notes are also excluded. Live AI chat sends conversation text to the configured model provider; it does not include complaint records or account contact details. Without a provider, assistant messages stay in the browser. Tell users about provider processing and applicable retention before enabling live chat in production. Review retention, privacy notices, consent, and lawful handling of uploaded data before production.

## Workflow, reports, and notifications

New reports are routed by category. Staff see their department queue and can assign complaints to staff in that department, add an action note, and update status. Citizens can track, escalate, or reopen their own complaints. Submission, assignment, escalation, reopening, and status changes generate in-app notifications; optional email/SMS delivery follows each user's preferences. Security alerts are separate from optional complaint notifications. Users may disable optional email/SMS in account settings or use an unsubscribe link. Delivery failures are shown in-app and logged without storing credentials or codes.

The first-response target is configurable with `RESPONSE_TARGET_HOURS` and displayed in the dashboard and analytics. A complaint is overdue only if no department staff/admin action has been recorded before the target; resolving time is reported separately. Reports support submission-date and department filters, status/category/department counts, overdue counts, and average resolution time where resolved-date data is available.

## Deployment checklist

This project includes local account authentication but is not a turnkey public-sector production deployment. Before exposing it publicly:

1. Terminate TLS at a trusted reverse proxy and set `NODE_ENV=production` (or `COOKIE_SECURE=true`). Set `TRUST_PROXY=true` only when the app is reachable exclusively through that trusted proxy.
2. Set and test secure `DATABASE_PATH` and `EVIDENCE_DIR` persistent storage, backups, restore procedures, file permissions, disk quotas, and retention.
3. Use a process supervisor and a supported Node.js release; restrict direct network access to the app and SQLite/evidence volumes.
4. Configure a persistent `AUTH_CODE_SECRET` of at least 32 random characters. Do not rotate it casually: outstanding code hashes will stop validating.
5. Configure and test SMTP delivery and, if used, Twilio SMS. Confirm admin code delivery, verification, reset, complaint updates, unsubscribe behavior, and delivery-failure handling.
6. Put rate limiting for login/verification, monitoring, and abuse protection at a trusted proxy or add a shared rate-limit store before running multiple app instances. The included attempt limiter is per process and is not sufficient as the only public-facing abuse control.
7. Establish and document identity checks, operator authorization and dual-control expectations for account recovery, staff offboarding, audit retention, operational alerts, and privacy/legal policies.
8. Existing installations receive additive schema migrations and complaint data is preserved. Existing accounts must verify their email the next time they sign in; previously stored addresses are not automatically treated as verified.
9. Replace sample department routing labels with verified service areas and operational ownership. The map and rule-based complaint helper are illustrative, not connected to official data.

## Verification

```powershell
npm.cmd test
```

This runs the focused API integration tests using Node's built-in test runner. `npm.cmd ci` runs the `better-sqlite3` native install and the `postinstall` SQLite smoke check; dependency installation fails explicitly if the binding cannot be loaded.
