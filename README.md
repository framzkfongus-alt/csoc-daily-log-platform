# CSOC Security Daily Log Platform (2026)

Full-stack Central Security Operations Center (CSOC) daily log platform replacing the macro-enabled Excel workbook (`CSOC_-_Security_Daily_Log_2026.xlsm`).

## Key Capabilities
- **Append-Only Row Locking**: Every committed entry is locked server-side (`is_locked = 1`), replacing VBA `ProtectDailyLogSheet`. Operators can freely append new logs and timestamped supplemental follow-up notes without unlocking.
- **VP / SDM Admin Unlock**: Replaces VBA `UnprotectWorkbook`. Historical edits, deletions, and workbook imports require the configured VP / SDM password and an audit record.
- **One-Click Quick Patrols**: Live Start / Finish tracker for standard CSOC CCTV Live Patrols, SLA Live & Recording Checks, and System Checks.
- **FTS5 Full-Text Search & Classification**: Instant search across OB numbers, descriptions, ServiceNow `INC...` tickets, `補錄` retroactive entries, sites, normalized operators, and Excel data-quality anomalies.
- **Day / Night Shift Mode**: Light and dark views for the control room.
- **Excel & CSV Export**: Exports filtered or full logs as UTF-8 CSV or CSOC-formatted `.xls` preserving red `補錄` styling.
- **Incident Register**: Tracks CSOC incident cases and links related OB entries. Provides overdue views, INC/PRB lookup, and year-based all-site and site-by-site reports.

## Import Incident Report history

1. Unlock VP / SDM mode and open **Incident Register → Workbook import**.
2. Choose the Incident Report `.xlsx` and select **Preview import**. Compare the source row count and review missing or repeated INC numbers and unusual values.
3. Select **Confirm import** to add the source rows. Repeating the same workbook import returns the original batch. The register retains the source row, original values, and cell notes.

The register uses `csoc_incidents.db` beside the Daily Log database. Keep both files on the persistent volume. The existing Daily Log import replaces its own database. Linked incidents retain a snapshot of each confirmed OB entry.

Use the INC number to open and update a registered incident. Each new registration creates one locked Daily Log OB. A VP / SDM operator can correct the number with a reason. The register retains the previous number for lookup, and linked live OB entries show the corrected reference alongside their original description. Historical duplicates and rows with unrecognized or missing numbers are available under **History**.

In an unlocked VP / SDM session, open an INC and choose **Delete INC** beside **Back to register**. Enter a reason and choose **Confirm deletion**. The INC is removed from operational views and reports, while its number, audit history and linked OB entries are preserved. Administrators can review the record under **Deleted INCs**.

Case changes, including eF1 PO updates, are recorded under the selected on-duty operator. ServiceNow references are checked against the local register. Reports use the incident date in Hong Kong and show the register's current case statuses. The overdue list includes In Progress and On Hold. The report's active counts also include Mitigated. The site closure rate groups Resolved, Transfer, and Cancel.

---

## Deploy on Railway (Recommended)

> **Data Privacy**: `.xlsx` and `.xlsm` workbooks and SQLite data files are excluded from Git via `.gitignore`.

1. **Create a new Railway Project**:
   - Open [Railway](https://railway.com/new) → **Deploy from GitHub repo** → select `framzkfongus-alt/csoc-daily-log-platform`.
   - Railway automatically detects [Dockerfile](Dockerfile) (Node.js 22 + Python 3) and [railway.json](railway.json) (`/api/health` readiness probe).
2. **Attach a Persistent Volume** *(required so SQLite data survives redeploys)*:
   - In your Railway service → **Volumes** → **Add Volume**.
   - Set **Mount Path** to `/data`.
3. **Set Environment Variables** (Service → **Variables**):
   - `DATA_DIR` = `/data`
   - `ADMIN_PASSWORD` = a new random VP / SDM password of at least 12 characters, entered as a deployment secret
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

Set `ADMIN_PASSWORD` to a password of at least 12 characters to enable VP / SDM unlock. On startup, a new environment value replaces the saved password and ends existing unlock sessions. An unchanged environment value preserves any password change made through the web app. In Railway, apply the service’s staged variable changes with **Deploy**. Set `SESSION_SECRET` to a random value in persistent deployments so active unlock sessions can survive ordinary restarts.

```bash
# Optional: pre-import a local workbook into data/csoc_daily_log.db
python3 scripts/import_excel.py /path/to/CSOC_-_Security_Daily_Log_2026.xlsm

# Start server on http://localhost:3000
npm start
```
