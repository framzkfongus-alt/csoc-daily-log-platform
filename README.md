# CSOC Security Daily Log Platform (2026)

Full-stack Central Security Operations Center (CSOC) daily log platform replacing the macro-enabled Excel workbook (`CSOC_-_Security_Daily_Log_2026.xlsm`).

## Key Capabilities
- **Append-Only Row Locking**: Every committed entry is locked server-side (`is_locked = 1`), replacing VBA `ProtectDailyLogSheet`. Operators can freely append new logs and timestamped supplemental follow-up notes without unlocking.
- **VP / SDM Admin Unlock**: Replaces VBA `UnprotectWorkbook`. Historical edits, deletions, and `.xlsm` imports require the VP / SDM password (`ADMIN_PASSWORD`, default `AskKenny`), use stateless HMAC-SHA256 tokens, and log every change with a mandatory audit reason.
- **One-Click Quick Patrols**: Live Start / Finish tracker for standard CSOC CCTV Live Patrols, SLA Live & Recording Checks, and System Checks.
- **FTS5 Full-Text Search & Classification**: Instant search across OB numbers, descriptions, ServiceNow `INC...` tickets, `補錄` retroactive entries, sites, normalized operators, and Excel data-quality anomalies.
- **Day / Night Shift Mode & 10-Min Session Timer**: Dual light/dark control-room UI plus the 10-minute session timer migrated from Excel `TakeABreakAndTimer`.
- **Excel & CSV Export**: Exports filtered or full logs as UTF-8 CSV or CSOC-formatted `.xls` preserving red `補錄` styling.

---

## Deploy on Railway (Recommended)

> **Data Privacy**: `.xlsm` workbooks and `.db` SQLite files are excluded from Git via `.gitignore` so real operational security logs never enter source control.

1. **Create a new Railway Project**:
   - Open [Railway](https://railway.com/new) → **Deploy from GitHub repo** → select `framzkfongus-alt/csoc-daily-log-platform`.
   - Railway automatically detects [Dockerfile](Dockerfile) (Node.js 22 + Python 3) and [railway.json](railway.json) (`/api/health` readiness probe).
2. **Attach a Persistent Volume** *(required so SQLite data survives redeploys)*:
   - In your Railway service → **Volumes** → **Add Volume**.
   - Set **Mount Path** to `/data`.
3. **Set Environment Variables** (Service → **Variables**):
   - `DATA_DIR` = `/data`
   - `ADMIN_PASSWORD` = `AskKenny` *(or your preferred VP / SDM password)*
   - `SESSION_SECRET` = `<any random 32+ character string>`
4. **Generate Public Domain**:
   - Service → **Settings** → **Networking** → **Generate Domain**.
   - Verify health at `https://<your-domain>.up.railway.app/api/health`.
5. **Load Historical 2026 Excel Data**:
   - Open your Railway URL, click **VP / SDM Unlock** (enter your `ADMIN_PASSWORD`), go to **Audit & Governance → Import CSOC Excel Workbook (.xlsm)**, and upload `CSOC_-_Security_Daily_Log_2026.xlsm`.
   - All 24,522 entries are parsed into `/data/csoc_daily_log.db` and persist across future deploys.

---

## Local Development

Requires **Node.js 22+** (uses built-in `node:sqlite`, zero npm dependencies) and **Python 3** (for `.xlsm` import).

```bash
# Optional: pre-import a local workbook into data/csoc_daily_log.db
python3 scripts/import_excel.py /path/to/CSOC_-_Security_Daily_Log_2026.xlsm

# Start server on http://localhost:3000
npm start
```
