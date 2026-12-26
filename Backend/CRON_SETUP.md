# Automation, Brevo Email & Deployment Runbook

GitHub Actions (`.github/workflows/monthly-reports.yml`) is the **primary production scheduler** because Render free-tier web services sleep after 15 minutes of inactivity.
In-process `node-cron` is disabled by default (`ENABLE_INTERNAL_CRON=false`) to prevent redundant overlapping executions.

## 1. Brevo HTTPS Email Setup (Render Free-Tier Compatible)

Render free tier blocks outbound SMTP ports (`25`, `465`, `587`). Use **Brevo's HTTPS transactional email API** (`POST https://api.brevo.com/v3/smtp/email`):

1. Create a free account at https://www.brevo.com/ (Free tier: **300 emails/day**, up to 20 MB total email payload; recommended attachment size < 4 MB).
2. In Brevo dashboard, go to **Senders, Domains & Dedicated IPs → Senders** and add/verify the sender address used in `EMAIL_FROM`.
3. Go to **SMTP & API → API Keys → Generate a new API key**.
   - **Important**: Generate a **v3 REST API key** (starts with `xkeysib-`), **not** an SMTP relay key.
4. Store the key securely in Render environment variables as `BREVO_API_KEY`. Never commit it to Git.

## 2. Required Render Environment Variables

Configure these in **Render Dashboard → Service → Environment**:

| Variable | Value / Description |
| --- | --- |
| `MONGO_URI` | MongoDB Atlas connection string (rotated) |
| `NODE_ENV` | `production` |
| `CLIENT_URL` | `https://leet-code-status-tracker.vercel.app` |
| `ADMIN_TRIGGER_SECRET` | Strong 64-char hex secret (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`) |
| `ENABLE_INTERNAL_CRON` | `false` (GitHub Actions is primary scheduler) |
| `EMAIL_PROVIDER` | `brevo` |
| `BREVO_API_KEY` | Brevo v3 REST API key |
| `EMAIL_FROM` | Verified Brevo sender email address |
| `EMAIL_FROM_NAME` | `LeetCode Status Tracker` |
| `REPORT_RECIPIENT` | Comma-separated recipient email address(es) |

> **Fail-Closed Auth**: When `NODE_ENV=production` and `ADMIN_TRIGGER_SECRET` is missing, `/api/admin/*` endpoints return `HTTP 503` and refuse all requests.

## 3. Required GitHub Repository Secrets

Configure in **GitHub Repository → Settings → Secrets and variables → Actions**:

- `ADMIN_TRIGGER_SECRET` — **Exact same value** configured on Render.
- `BACKEND_URL` *(optional)* — Defaults to `https://leetcode-status-tracker.onrender.com`.

## 4. Credential Rotation Procedure

Because `Backend/.env` was previously tracked in Git history, rotate all exposed credentials after deployment preparation:

1. **MongoDB Atlas**: Create a new database user / rotate password in **Database Access**, update `MONGO_URI` in Render and local `Backend/.env`, then revoke the old password.
2. **Gmail (legacy SMTP)**: Revoke the old App Password in Google Account **Security → App passwords** (and remove `EMAIL_PASS` from Render if migrating fully to Brevo).
3. **Admin Secret**: Generate a fresh `ADMIN_TRIGGER_SECRET` and set it on both Render and GitHub Secrets.
4. **Git History Remediation (requires explicit approval)**: Because `.env` exists in historical commits (`46bfbf3`, `976ff74`, `650cb5c`, `4bd8e53`, `0bf74b9`), simply untracking it only stops *future* commits. Rotating the credentials above neutralizes the exposed values. If the repo is public or widely shared, also plan an approved `git filter-repo` purge and force-push.

## 5. GitHub Actions Schedule & Reactivation

Schedule in `.github/workflows/monthly-reports.yml`:
- `30 12 4 * *` — Week 1 stats (4th, 6:00 PM IST)
- `30 12 11 * *` — Week 2 stats (11th, 6:00 PM IST)
- `30 12 18 * *` — Week 3 stats (18th, 6:00 PM IST)
- `30 12 25 * *` — Week 4 stats (25th, 6:00 PM IST)
- `30 12 2 * *` — Week 5 stats (2nd, 6:00 PM IST — closes previous month)
- `30 13 2 * *` — Monthly email delivery (2nd, 7:00 PM IST — 60 min after Week 5)

To reactivate after repo inactivity (>60 days disables scheduled workflows):
1. Push approved changes to GitHub.
2. Open **Actions → Monthly Report Generation**.
3. Click **Enable workflow**.

## 6. Safe Production Verification Steps

Do **not** send test emails to placement coordinators until approved.

1. **Health & DB readiness**: `GET /health` → confirm `vcetConnected: true`, `monthlyConnected: true`, `primaryScheduler: "github_actions"`.
2. **Auth fail-closed check**: `GET /api/admin/automation-status` without header → confirm `HTTP 401`.
3. **Automation status**: `GET /api/admin/automation-status` with `x-admin-secret` header → inspect `missedSchedules`, `emailConfig`, `recentRuns`.
4. **Safe email API verification** (sends NO email): `POST /api/admin/verify-email` with `x-admin-secret` header → confirm `{ ok: true, provider: "brevo" }`.
5. **Manual recovery** (when ready): Use GitHub Actions **Run workflow** with `type=stats` and explicit `dayOverride`/`weekNumber`/`month`.

## 7. Rollback Procedure

1. In Render, roll back to the previous deployment commit if an unexpected runtime issue occurs.
2. To temporarily pause automated triggers without code changes, disable the **Monthly Report Generation** workflow in GitHub Actions.
3. To revert email provider without code changes, set `EMAIL_PROVIDER=smtp` (only works on hosting tiers that allow outbound SMTP ports).
4. Historical `Monthly` DB records are never auto-deleted (Day 3 auto-cleanup is disabled).
