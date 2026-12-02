'use strict';

const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { URL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');
const { createIncidentRoutes } = require('./incidents');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const DB_PATH = path.resolve(process.env.DB_PATH || path.join(DATA_DIR, 'csoc_daily_log.db'));
const PUBLIC_DIR = path.join(__dirname, 'public');
const MIN_ADMIN_PASSWORD_LENGTH = 12;
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32);

const DEFAULT_OPERATORS = [
  ['801727', 'Mike', 'Senior CSOC Operator'],
  ['801729', 'Kennex', 'CSOC Operator'],
  ['801688', 'Hillarray', 'CSOC Operator'],
  ['802027', 'Suet', 'CSOC Operator'],
  ['801416', 'Ken', 'CSOC Operator'],
  ['801337', 'Stephen', 'CSOC Operator'],
  ['801660', 'Kelvin', 'CSOC Operator'],
  ['801824', 'Aron', 'CSOC Operator'],
  ['802008', 'Nelson', 'CSOC Operator'],
  ['802055', 'Edmond', 'CSOC Operator'],
  ['800537', 'Kit', 'CSOC Operator'],
  ['801859', 'KP', 'CSOC Operator'],
  ['801440', 'Ivan', 'CSOC Operator'],
  ['801495', 'Kenny', 'VP / SDM'],
  ['802140', 'Syrus', 'CSOC Operator'],
  ['801654', 'Matthew', 'CSOC Operator'],
  ['801449', 'Marco', 'CSOC Operator'],
];

function openAndInitDb() {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const conn = new DatabaseSync(DB_PATH);
  conn.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');

  const hasEntries = conn.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='log_entries'").get();
  if (!hasEntries) {
    conn.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS operators (
        staff_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        display_name TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL DEFAULT 'CSOC Operator',
        active INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS log_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        excel_row INTEGER,
        ob_number TEXT NOT NULL,
        log_date TEXT,
        time_started TEXT,
        time_ended TEXT,
        description TEXT NOT NULL,
        recorded_by TEXT NOT NULL,
        recorded_by_raw TEXT,
        supplemental TEXT DEFAULT '',
        site TEXT NOT NULL DEFAULT 'CSOC / General',
        category TEXT NOT NULL DEFAULT 'General Operations',
        phase TEXT NOT NULL DEFAULT 'event',
        is_retroactive INTEGER NOT NULL DEFAULT 0,
        is_incident INTEGER NOT NULL DEFAULT 0,
        severity TEXT NOT NULL DEFAULT 'routine',
        incident_ref TEXT,
        is_locked INTEGER NOT NULL DEFAULT 1,
        data_warning TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_log_date ON log_entries(log_date DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_site ON log_entries(site);
      CREATE INDEX IF NOT EXISTS idx_category ON log_entries(category);
      CREATE INDEX IF NOT EXISTS idx_recorded_by ON log_entries(recorded_by);
      CREATE INDEX IF NOT EXISTS idx_is_retro ON log_entries(is_retroactive);
      CREATE INDEX IF NOT EXISTS idx_is_incident ON log_entries(is_incident);
      CREATE INDEX IF NOT EXISTS idx_ob_number ON log_entries(ob_number);

      CREATE VIRTUAL TABLE IF NOT EXISTS log_entries_fts USING fts5(
        ob_number, description, recorded_by, supplemental, site, category, incident_ref,
        content='log_entries', content_rowid='id'
      );

      CREATE TRIGGER IF NOT EXISTS log_entries_ai AFTER INSERT ON log_entries BEGIN
        INSERT INTO log_entries_fts(rowid, ob_number, description, recorded_by, supplemental, site, category, incident_ref)
        VALUES (new.id, new.ob_number, new.description, new.recorded_by, COALESCE(new.supplemental,''), new.site, new.category, COALESCE(new.incident_ref,''));
      END;

      CREATE TRIGGER IF NOT EXISTS log_entries_ad AFTER DELETE ON log_entries BEGIN
        INSERT INTO log_entries_fts(log_entries_fts, rowid, ob_number, description, recorded_by, supplemental, site, category, incident_ref)
        VALUES ('delete', old.id, old.ob_number, old.description, old.recorded_by, COALESCE(old.supplemental,''), old.site, old.category, COALESCE(old.incident_ref,''));
      END;

      CREATE TRIGGER IF NOT EXISTS log_entries_au AFTER UPDATE ON log_entries BEGIN
        INSERT INTO log_entries_fts(log_entries_fts, rowid, ob_number, description, recorded_by, supplemental, site, category, incident_ref)
        VALUES ('delete', old.id, old.ob_number, old.description, old.recorded_by, COALESCE(old.supplemental,''), old.site, old.category, COALESCE(old.incident_ref,''));
        INSERT INTO log_entries_fts(rowid, ob_number, description, recorded_by, supplemental, site, category, incident_ref)
        VALUES (new.id, new.ob_number, new.description, new.recorded_by, COALESCE(new.supplemental,''), new.site, new.category, COALESCE(new.incident_ref,''));
      END;

      CREATE TABLE IF NOT EXISTS active_patrols (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        patrol_name TEXT NOT NULL,
        site TEXT NOT NULL,
        category TEXT NOT NULL,
        operator TEXT NOT NULL,
        started_at TEXT NOT NULL,
        log_date TEXT NOT NULL,
        time_started TEXT NOT NULL,
        start_entry_id INTEGER NOT NULL,
        start_ob_number TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp TEXT NOT NULL,
        action TEXT NOT NULL,
        actor TEXT NOT NULL,
        entry_id INTEGER,
        ob_number TEXT,
        reason TEXT,
        before_json TEXT,
        after_json TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs(id DESC);
    `);

    const insOp = conn.prepare('INSERT OR IGNORE INTO operators (staff_id, name, display_name, role) VALUES (?, ?, ?, ?)');
    for (const [sid, name, role] of DEFAULT_OPERATORS) {
      insOp.run(sid, name, `${sid} ${name}`, role);
    }

    const insSet = conn.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
    const defaults = [
      ['platform_title', 'CSOC - Security Daily Log 2026'],
      ['ob_prefix', '2026/CSOC/'],
      ['next_ob_seq', '1'],
      ['session_timer_minutes', '10'],
      ['source_workbook', 'Awaiting Excel Upload (.xlsm)'],
    ];
    for (const [k, v] of defaults) insSet.run(k, v);

    conn.prepare(`
      INSERT INTO audit_logs (timestamp, action, actor, reason)
      VALUES (?, 'DATABASE_INITIALIZED', 'System', 'Fresh SQLite database initialized on persistent volume — ready for live logging or .xlsm workbook import.')
    `).run(new Date().toISOString());
  }
  ensureIncidentLedgerSchema(conn);
  applyConfiguredAdminPassword(conn);
  return conn;
}

let db = openAndInitDb();

// Stateless HMAC-SHA256 admin tokens (survive container restarts) + revocation set for immediate Re-Lock
const revokedTokens = new Set();
const ADMIN_TTL_MS = 30 * 60 * 1000; // 30 minutes

const SITES = [
  'MEGA-i (Mi)',
  'MEGA Plus',
  'MEGA Two',
  'MEGA One',
  'MEGA Gateway (GW)',
  'IDC / Tower B',
  'HKIS',
  'FL',
  'CSOC / General',
];

const CATEGORIES = [
  'CCTV Live Patrol',
  'SLA CCTV Check',
  'CCTV System Check',
  'Slave Server Patrol',
  'Periodic Guard Report',
  'Duty / Post Movement',
  'Guardhouse Inspection',
  'Incident / Fault',
  'Fire System',
  'General Operations',
];

function nowIso() {
  return new Date().toISOString();
}

function getSetting(key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
}

function safeCompare(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function hashAdminPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return `${salt}:${crypto.scryptSync(password, salt, 64).toString('hex')}`;
}

function matchesAdminPassword(password, storedHash) {
  const [salt, digest] = storedHash.split(':');
  return Boolean(salt && digest && safeCompare(hashAdminPassword(password, salt), storedHash));
}

function applyConfiguredAdminPassword(conn) {
  const password = process.env.ADMIN_PASSWORD || '';
  if (password.length < MIN_ADMIN_PASSWORD_LENGTH) return;

  conn.exec('BEGIN IMMEDIATE');
  try {
    const find = conn.prepare('SELECT value FROM settings WHERE key = ?');
    const appliedHash = find.get('admin_password_env_hash')?.value || '';
    if (!matchesAdminPassword(password, appliedHash)) {
      const activeHash = find.get('admin_password_hash')?.value || '';
      const unchanged = matchesAdminPassword(password, activeHash);
      const hash = unchanged ? activeHash : hashAdminPassword(password);
      conn.prepare(`INSERT INTO settings (key, value)
        VALUES ('admin_password_hash', ?), ('admin_password_env_hash', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(hash, hash);
      if (activeHash && !unchanged) {
        conn.prepare(`INSERT INTO audit_logs (timestamp, action, actor, reason)
          VALUES (?, 'PASSWORD_CHANGED', 'System', 'Updated VP / SDM password from deployment configuration')`).run(nowIso());
      }
    }
    conn.exec('COMMIT');
  } catch (error) {
    conn.exec('ROLLBACK');
    throw error;
  }
}

function adminTokenSignature(payload) {
  const hash = getSetting('admin_password_hash');
  return crypto.createHmac('sha256', SESSION_SECRET).update(hash).update('.').update(payload).digest('base64url');
}

function signAdminToken(actor, expiresAt) {
  const payload = Buffer.from(JSON.stringify({
    version: 2,
    actor,
    exp: expiresAt,
    jti: crypto.randomBytes(12).toString('hex'),
  })).toString('base64url');
  const sig = adminTokenSignature(payload);
  return `${payload}.${sig}`;
}

function getAdminSession(req) {
  const token = req.headers['x-admin-token'];
  if (!token || typeof token !== 'string' || revokedTokens.has(token)) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = adminTokenSignature(payload);
  if (!safeCompare(sig, expectedSig)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (data.version !== 2 || !data.exp || Date.now() > data.exp) return null;
    return { token, actor: data.actor || 'VP / SDM', expiresAt: data.exp };
  } catch {
    return null;
  }
}

function nextObNumber() {
  const prefix = getSetting('ob_prefix', '2026/CSOC/');
  const seq = Number(getSetting('next_ob_seq', '1'));
  setSetting('next_ob_seq', seq + 1);
  return `${prefix}${String(seq).padStart(5, '0')}`;
}

function previewNextObNumber() {
  const prefix = getSetting('ob_prefix', '2026/CSOC/');
  const seq = Number(getSetting('next_ob_seq', '1'));
  return `${prefix}${String(seq).padStart(5, '0')}`;
}

function autoClassify(desc, explicitSite, explicitCat, explicitRetro, explicitIncident) {
  const text = String(desc || '');
  const dl = text.toLowerCase();

  let isRetro = explicitRetro ? 1 : (text.includes('補錄') ? 1 : 0);
  let isIncident = explicitIncident ? 1 : 0;
  let severity = isIncident ? 'medium' : 'routine';

  let category = explicitCat || '';
  if (!category || category === 'Auto') {
    if (
      /inc0|lost connection|video lost|malfunction|voltage dip|畫面黑|膠蓋脫落|screen not clear|water leak|alarm|emergency|unable to record|ambulance|police/i.test(text)
    ) {
      category = 'Incident / Fault';
      isIncident = 1;
      severity = /fire|voltage dip|emergency|water leak|alarm|police|ambulance/i.test(text) ? 'high' : 'medium';
    } else if (/fire link|fire dept|消防/i.test(text)) {
      category = 'Fire System';
      isIncident = 1;
      severity = 'medium';
    } else if (dl.includes('sla') && dl.includes('cctv')) {
      category = 'SLA CCTV Check';
    } else if (dl.includes('slave server')) {
      category = 'Slave Server Patrol';
    } else if (dl.includes('system check') || dl.includes('live & recording') || dl.includes('live & system')) {
      category = 'CCTV System Check';
    } else if (dl.includes('cctv') && dl.includes('patrol')) {
      category = 'CCTV Live Patrol';
    } else if (dl.includes('tower b') || dl.includes('guardhouse') || dl.includes('site check')) {
      category = 'Guardhouse Inspection';
    } else if (dl.includes('reports periodically') || dl.includes('report periodically')) {
      category = 'Periodic Guard Report';
    } else if (/on duty|off duty|meal break|off post|relieve|patrol/i.test(text)) {
      category = 'Duty / Post Movement';
    } else {
      category = 'General Operations';
    }
  } else {
    if (category === 'Incident / Fault' || category === 'Fire System') {
      isIncident = 1;
      if (severity === 'routine') severity = 'medium';
    }
  }

  let site = explicitSite || '';
  if (!site || site === 'Auto') {
    if (/\b(mi|mega-?i)\b/i.test(text)) site = 'MEGA-i (Mi)';
    else if (/\b(plus|mp|mega plus)\b/i.test(text)) site = 'MEGA Plus';
    else if (/\b(two|m2|mega two)\b/i.test(text)) site = 'MEGA Two';
    else if (/\b(one|mega one)\b/i.test(text)) site = 'MEGA One';
    else if (/\b(gw|gateway)\b/i.test(text)) site = 'MEGA Gateway (GW)';
    else if (/\b(hkis)\b/i.test(text)) site = 'HKIS';
    else if (/\b(idc|tower b)\b/i.test(text)) site = 'IDC / Tower B';
    else if (/\b(fl)\b/i.test(text)) site = 'FL';
    else site = 'CSOC / General';
  }

  const incMatch = text.match(/\b(INC\d{6,10})\b/i);
  const incidentRef = incMatch ? incMatch[1].toUpperCase() : null;

  let phase = 'event';
  if (/\bstarted\b/i.test(text)) phase = 'started';
  else if (/\bfinished\b|\bcompleted\b/i.test(text)) phase = 'finished';

  return { site, category, phase, isRetro, isIncident, severity, incidentRef };
}

function logAudit({ action, actor, entryId = null, obNumber = null, reason = null, before = null, after = null }) {
  db.prepare(`
    INSERT INTO audit_logs (timestamp, action, actor, entry_id, ob_number, reason, before_json, after_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    nowIso(),
    action,
    actor || 'Unknown',
    entryId,
    obNumber,
    reason,
    before ? JSON.stringify(before) : null,
    after ? JSON.stringify(after) : null
  );
}

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function readRawBody(req, maxBytes = 30 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Uploaded workbook exceeds 30 MB limit'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function buildWhereClause(params) {
  const where = [];
  const bind = [];

  const ob = params.get('ob')?.trim();
  if (ob) {
    where.push('le.ob_number = ? COLLATE NOCASE');
    bind.push(ob);
  }
  const q = (params.get('q') || '').trim();
  if (q) {
    // Sanitize FTS5 query tokens safely using prefix matching
    const tokens = q
      .replace(/["'()*^:]/g, ' ')
      .split(/\s+/)
      .filter(Boolean);
    if (tokens.length > 0) {
      // Use LIKE fallback for CJK or punctuation-heavy strings, FTS5 for clean alphanumeric tokens
      const hasSpecial = /[^\w\s-]/.test(q) || q.includes('/');
      if (hasSpecial) {
        where.push('(le.ob_number LIKE ? OR le.description LIKE ? OR le.recorded_by LIKE ? OR le.supplemental LIKE ? OR COALESCE(le.incident_ref, \'\') LIKE ?)');
        const pat = `%${q}%`;
        bind.push(pat, pat, pat, pat, pat);
      } else {
        const ftsExpr = tokens.map(t => `"${t}"*`).join(' AND ');
        where.push('le.id IN (SELECT rowid FROM log_entries_fts WHERE log_entries_fts MATCH ?)');
        bind.push(ftsExpr);
      }
    }
  }

  const site = params.get('site');
  if (site && site !== 'all') {
    where.push('le.site = ?');
    bind.push(site);
  }

  const category = params.get('category');
  if (category && category !== 'all') {
    where.push('le.category = ?');
    bind.push(category);
  }

  const operator = params.get('operator');
  if (operator && operator !== 'all') {
    where.push('le.recorded_by = ?');
    bind.push(operator);
  }

  const dateFrom = params.get('date_from');
  if (dateFrom) {
    where.push('le.log_date >= ?');
    bind.push(dateFrom);
  }

  const dateTo = params.get('date_to');
  if (dateTo) {
    where.push('le.log_date <= ?');
    bind.push(dateTo);
  }

  if (params.get('retro_only') === '1') {
    where.push('le.is_retroactive = 1');
  }
  if (params.get('incidents_only') === '1') {
    where.push('le.is_incident = 1');
  }
  if (params.get('has_supplemental') === '1') {
    where.push("TRIM(COALESCE(le.supplemental, '')) != ''");
  }
  if (params.get('warnings_only') === '1') {
    where.push('le.data_warning IS NOT NULL');
  }

  const sql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return { sql, bind };
}

function formatExcelDate(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || '';
  const [y, m, d] = iso.split('-');
  return `${Number(d)}/${Number(m)}/${y}`;
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeCsv(str) {
  const s = String(str ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function ensureIncidentLedgerSchema(conn) {
  const columns = conn.prepare('PRAGMA table_info(log_entries)').all();
  if (!columns.some(column => column.name === 'incident_registry_case_id')) {
    conn.exec('ALTER TABLE log_entries ADD COLUMN incident_registry_case_id INTEGER');
  }
  conn.exec(`
    CREATE TABLE IF NOT EXISTS incident_operation_receipts (
      operation_id TEXT PRIMARY KEY, result_json TEXT NOT NULL
    );
  `);
}

function dailyTransaction(work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function appendLogEntry(body, registryCaseId = null) {
  const description = String(body.description || '').trim();
  const recordedBy = String(body.recorded_by || '').trim();
  const logDate = String(body.log_date || new Date().toISOString().slice(0, 10)).trim();
  const timeStarted = body.time_started ? String(body.time_started).trim() : null;
  const timeEnded = body.time_ended ? String(body.time_ended).trim() : null;
  const supplemental = String(body.supplemental || '').trim();

  let finalDesc = description;
  if (body.is_retroactive && !finalDesc.startsWith('補錄')) {
    const retroTime = body.retro_time ? `${String(body.retro_time).trim()} ` : '';
    finalDesc = `補錄: ${retroTime}${finalDesc}`;
  }

  const cls = autoClassify(finalDesc, body.site, body.category, body.is_retroactive, body.is_incident);
  const severity = body.severity && ['routine', 'medium', 'high'].includes(body.severity) ? body.severity : cls.severity;
  const obNumber = nextObNumber();
  const ts = nowIso();

  const info = db.prepare(`
    INSERT INTO log_entries (
      ob_number, log_date, time_started, time_ended, description,
      recorded_by, recorded_by_raw, supplemental, site, category,
      phase, is_retroactive, is_incident, severity, incident_ref,
      is_locked, created_at, updated_at, incident_registry_case_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
  `).run(
    obNumber, logDate, timeStarted, timeEnded, finalDesc,
    recordedBy, recordedBy, supplemental, cls.site, cls.category,
    (registryCaseId === null ? cls.phase : 'event'), cls.isRetro, cls.isIncident, severity, registryCaseId === null ? cls.incidentRef : body.incident_ref,
    ts, ts, registryCaseId
  );

  const created = db.prepare('SELECT * FROM log_entries WHERE id = ?').get(info.lastInsertRowid);
  logAudit({
    action: 'ENTRY_CREATED',
    actor: recordedBy,
    entryId: created.id,
    obNumber: created.ob_number,
    reason: registryCaseId !== null ? 'Created and locked from the Incident Register'
      : cls.isRetro ? 'Retroactive (補錄) log entry committed & locked' : 'Real-time log entry committed & locked',
    after: created,
  });
  return created;
}

const incidentSites = {
  MI: 'MEGA-i (Mi)', PLUS: 'MEGA Plus', TWO: 'MEGA Two', ONE: 'MEGA One',
  GW: 'MEGA Gateway (GW)', IDC: 'IDC / Tower B',
};

function applyDailyIncidentOperation(operation) {
  return dailyTransaction(() => {
    const receipt = db.prepare('SELECT result_json FROM incident_operation_receipts WHERE operation_id = ?').get(operation.id);
    if (receipt) return JSON.parse(receipt.result_json);

    const payload = JSON.parse(operation.payload_json);
    let entries;
    if (operation.kind === 'CREATE') {
      const { site, date, time, case_summary, inc } = payload;
      entries = [appendLogEntry({
        description: `${inc} · ${case_summary}`,
        recorded_by: operation.actor, log_date: date, time_started: time,
        site: incidentSites[site.toUpperCase()] || site, category: 'Incident / Fault',
        is_incident: true, incident_ref: inc,
      }, operation.case_id)];
    } else {
      const find = db.prepare('SELECT * FROM log_entries WHERE id = ? AND created_at = ?');
      const update = db.prepare('UPDATE log_entries SET incident_ref = ?, incident_registry_case_id = ?, updated_at = ? WHERE id = ?');
      entries = [];
      const updated = new Map();
      for (const link of payload.links) {
        const row = find.get(link.entry_id, link.entry_created_at);
        if (!row || (row.ob_number !== link.ob_number && row.incident_registry_case_id !== operation.case_id)) continue;
        if (updated.has(row.id)) {
          entries.push({ ...updated.get(row.id), previous_ob_number: link.ob_number });
          continue;
        }
        const ref = row.incident_ref?.trim().toUpperCase();
        if ((row.incident_registry_case_id !== null && row.incident_registry_case_id !== operation.case_id)
            || (ref && !payload.allowed_refs.includes(ref) && ref !== operation.new_inc)) {
          const error = new Error(`OB ${row.ob_number} belongs to a different INC. Review its link before correcting the number.`);
          error.status = 409;
          throw error;
        }
        update.run(operation.new_inc, operation.case_id, nowIso(), row.id);
        const after = find.get(row.id, row.created_at);
        logAudit({ action: 'INC_CORRECTED', actor: operation.actor, entryId: row.id,
          obNumber: row.ob_number, reason: operation.reason, before: row, after });
        updated.set(row.id, after);
        entries.push({ ...after, previous_ob_number: link.ob_number });
      }
    }
    db.prepare('INSERT INTO incident_operation_receipts VALUES (?, ?)').run(operation.id, JSON.stringify(entries));
    return entries;
  });
}

const incidentRoutes = createIncidentRoutes(path.join(path.dirname(DB_PATH), 'csoc_incidents.db'), {
  dailyDb: () => db, applyDailyIncidentOperation, sendJson, readBody, readRawBody, getAdminSession,
});

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;
    const method = req.method.toUpperCase();

    // ==================== API ROUTES ====================
    if (pathname.startsWith('/api/')) {
      if (pathname === '/api/incidents' || pathname.startsWith('/api/incidents/')) {
        return await incidentRoutes(req, res, parsedUrl);
      }
      // 0. Healthcheck endpoint for Railway readiness probes
      if (method === 'GET' && pathname === '/api/health') {
        const cnt = db.prepare('SELECT COUNT(*) AS cnt FROM log_entries').get().cnt;
        return sendJson(res, 200, {
          status: 'ok',
          entries: cnt,
          db_path: DB_PATH,
          uptime_s: Math.round(process.uptime()),
          revision: process.env.RAILWAY_GIT_COMMIT_SHA || null,
        });
      }

      // 1. Bootstrap metadata
      if (method === 'GET' && pathname === '/api/bootstrap') {
        const operators = db.prepare('SELECT staff_id, name, display_name, role FROM operators WHERE active = 1 ORDER BY display_name').all();
        const stats = db.prepare(`
          SELECT
            COUNT(*) AS total_entries,
            SUM(CASE WHEN is_retroactive = 1 THEN 1 ELSE 0 END) AS total_retroactive,
            SUM(CASE WHEN is_incident = 1 THEN 1 ELSE 0 END) AS total_incidents,
            SUM(CASE WHEN data_warning IS NOT NULL THEN 1 ELSE 0 END) AS total_warnings,
            SUM(CASE WHEN TRIM(COALESCE(supplemental, '')) != '' THEN 1 ELSE 0 END) AS total_supplemental,
            MIN(CASE WHEN log_date LIKE '2026-%' THEN log_date END) AS min_date,
            MAX(CASE WHEN log_date LIKE '2026-%' THEN log_date END) AS max_date
          FROM log_entries
        `).get();

        const latestDate = stats.max_date || '2026-11-19';
        const latestDayCount = db.prepare('SELECT COUNT(*) AS cnt FROM log_entries WHERE log_date = ?').get(latestDate).cnt;
        const activePatrols = db.prepare('SELECT * FROM active_patrols ORDER BY id DESC').all();
        const adminSess = getAdminSession(req);

        return sendJson(res, 200, {
          platform_title: getSetting('platform_title', 'CSOC - Security Daily Log 2026'),
          source_workbook: getSetting('source_workbook', 'CSOC_-_Security_Daily_Log_2026.xlsm'),
          session_timer_minutes: Number(getSetting('session_timer_minutes', '10')),
          next_ob_preview: previewNextObNumber(),
          sites: [...new Set([...SITES, ...db.prepare('SELECT DISTINCT site FROM log_entries ORDER BY site').all().map(row => row.site)])],
          categories: CATEGORIES,
          operators,
          active_patrols: activePatrols,
          stats: {
            ...stats,
            latest_date: latestDate,
            latest_day_count: latestDayCount,
          },
          admin_unlocked: Boolean(adminSess),
          admin_session: adminSess ? { actor: adminSess.actor, expiresAt: adminSess.expiresAt } : null,
        });
      }

      // 2. List / Search Entries
      if (method === 'GET' && pathname === '/api/entries') {
        const params = parsedUrl.searchParams;
        const page = Math.max(1, Number(params.get('page') || 1));
        const limit = Math.min(200, Math.max(10, Number(params.get('limit') || 50)));
        const offset = (page - 1) * limit;
        const sort = params.get('sort') === 'oldest' ? 'ASC' : 'DESC';

        const { sql: whereSql, bind } = buildWhereClause(params);
        const total = db.prepare(`SELECT COUNT(*) AS cnt FROM log_entries le ${whereSql}`).get(...bind).cnt;
        const rows = db.prepare(`
          SELECT * FROM log_entries le
          ${whereSql}
          ORDER BY le.id ${sort}
          LIMIT ? OFFSET ?
        `).all(...bind, limit, offset);

        return sendJson(res, 200, {
          entries: rows,
          total,
          page,
          limit,
          total_pages: Math.max(1, Math.ceil(total / limit)),
        });
      }

      // 3. Create (Append) New Log Entry — always allowed in Locked append-only mode
      if (method === 'POST' && pathname === '/api/entries') {
        const body = await readBody(req);
        const description = String(body.description || '').trim();
        const recordedBy = String(body.recorded_by || '').trim();
        if (!description) return sendJson(res, 400, { error: 'Description is required.' });
        if (!recordedBy) return sendJson(res, 400, { error: 'Recorded By operator is required.' });

        const created = dailyTransaction(() => appendLogEntry(body));
        return sendJson(res, 201, { entry: created, next_ob_preview: previewNextObNumber() });
      }

      // 4. Append Supplemental Follow-up Note (allowed even when Locked!)
      const suppMatch = pathname.match(/^\/api\/entries\/(\d+)\/supplemental$/);
      if (method === 'POST' && suppMatch) {
        const id = Number(suppMatch[1]);
        const body = await readBody(req);
        const note = String(body.note || '').trim();
        const actor = String(body.actor || 'CSOC Operator').trim();
        if (!note) return sendJson(res, 400, { error: 'Supplemental note cannot be empty.' });

        const existing = db.prepare('SELECT * FROM log_entries WHERE id = ?').get(id);
        if (!existing) return sendJson(res, 404, { error: 'Entry not found.' });

        const stamp = new Date().toISOString().slice(11, 16);
        const formatted = `[${stamp} ${actor}] ${note}`;
        const updatedSupp = existing.supplemental ? `${existing.supplemental}\n${formatted}` : formatted;

        db.prepare('UPDATE log_entries SET supplemental = ?, updated_at = ? WHERE id = ?').run(updatedSupp, nowIso(), id);
        const updated = db.prepare('SELECT * FROM log_entries WHERE id = ?').get(id);

        logAudit({
          action: 'SUPPLEMENTAL_ADDED',
          actor,
          entryId: id,
          obNumber: existing.ob_number,
          reason: note,
          before: { supplemental: existing.supplemental },
          after: { supplemental: updated.supplemental },
        });

        return sendJson(res, 200, { entry: updated });
      }

      // 5. Edit / Delete Historical Entry (STRICTLY REQUIRES VP/SDM ADMIN UNLOCK TOKEN!)
      const entryIdMatch = pathname.match(/^\/api\/entries\/(\d+)$/);
      if (entryIdMatch && (method === 'PUT' || method === 'DELETE')) {
        const adminSess = getAdminSession(req);
        if (!adminSess) {
          return sendJson(res, 403, {
            error: 'Log is protected (Append-Only). VP / SDM Admin Unlock password is required to modify or delete committed entries.',
            code: 'PROTECTED_LOCKED',
          });
        }

        const id = Number(entryIdMatch[1]);
        const existing = db.prepare('SELECT * FROM log_entries WHERE id = ?').get(id);
        if (!existing) return sendJson(res, 404, { error: 'Entry not found.' });

        const body = await readBody(req);
        const reason = String(body.reason || '').trim();
        if (!reason) {
          return sendJson(res, 400, { error: 'A mandatory Reason for Modification is required for audit compliance.' });
        }

        if (method === 'DELETE') {
          db.prepare('DELETE FROM log_entries WHERE id = ?').run(id);
          logAudit({
            action: 'ENTRY_DELETED',
            actor: `${adminSess.actor} (VP/SDM Admin)`,
            entryId: id,
            obNumber: existing.ob_number,
            reason,
            before: existing,
          });
          return sendJson(res, 200, { deleted: true, id });
        }

        // PUT update
        const obNumber = String(body.ob_number || existing.ob_number).trim();
        const logDate = String(body.log_date || existing.log_date).trim();
        const timeStarted = body.time_started !== undefined ? (String(body.time_started).trim() || null) : existing.time_started;
        const timeEnded = body.time_ended !== undefined ? (String(body.time_ended).trim() || null) : existing.time_ended;
        const description = String(body.description || existing.description).trim();
        const recordedBy = String(body.recorded_by || existing.recorded_by).trim();
        const supplemental = body.supplemental !== undefined ? String(body.supplemental).trim() : existing.supplemental;
        const cls = autoClassify(description, body.site || existing.site, body.category || existing.category, body.is_retroactive, body.is_incident);
        const severity = body.severity || cls.severity;
        const clearWarning = body.clear_warning ? null : existing.data_warning;

        db.prepare(`
          UPDATE log_entries SET
            ob_number = ?, log_date = ?, time_started = ?, time_ended = ?,
            description = ?, recorded_by = ?, supplemental = ?,
            site = ?, category = ?, phase = ?, is_retroactive = ?,
            is_incident = ?, severity = ?, incident_ref = ?,
            data_warning = ?, updated_at = ?
          WHERE id = ?
        `).run(
          obNumber, logDate, timeStarted, timeEnded,
          description, recordedBy, supplemental,
          cls.site, cls.category, cls.phase, cls.isRetro,
          cls.isIncident, severity, existing.incident_registry_case_id === null ? cls.incidentRef : existing.incident_ref,
          clearWarning, nowIso(), id
        );

        const updated = db.prepare('SELECT * FROM log_entries WHERE id = ?').get(id);
        logAudit({
          action: 'ENTRY_EDITED',
          actor: `${adminSess.actor} (VP/SDM Admin)`,
          entryId: id,
          obNumber: updated.ob_number,
          reason,
          before: existing,
          after: updated,
        });

        return sendJson(res, 200, { entry: updated });
      }

      // 6. VP / SDM Admin Unlock & Re-Lock (exact VBA UnprotectWorkbook / ProtectDailyLogSheet equivalent)
      if (method === 'POST' && pathname === '/api/admin/unlock') {
        const body = await readBody(req);
        const password = String(body.password || '');
        const actor = String(body.actor || 'VP / SDM').trim();
        const expected = getSetting('admin_password_hash');
        if (!expected) return sendJson(res, 503, { error: `Set ADMIN_PASSWORD to at least ${MIN_ADMIN_PASSWORD_LENGTH} characters to enable VP / SDM unlock.` });

        if (!matchesAdminPassword(password, expected)) {
          logAudit({
            action: 'UNLOCK_FAILED',
            actor,
            reason: 'Invalid VP / SDM password attempted',
          });
          return sendJson(res, 401, { error: 'Invalid Password! Please confirm the VP / SDM password and try again.' });
        }

        const expiresAt = Date.now() + ADMIN_TTL_MS;
        const token = signAdminToken(actor, expiresAt);

        logAudit({
          action: 'WORKBOOK_UNLOCKED',
          actor: `${actor} (VP/SDM Admin)`,
          reason: 'Historical records unlocked for authorized VP / SDM editing (30-min session)',
        });

        return sendJson(res, 200, {
          unlocked: true,
          token,
          actor,
          expiresAt,
          message: 'Log Unlocked Successfully. Historical entries can now be edited with mandatory audit reasons. Click Save & Re-Lock when finished.',
        });
      }

      if (method === 'POST' && pathname === '/api/admin/lock') {
        const sess = getAdminSession(req);
        if (sess) {
          revokedTokens.add(sess.token);
          logAudit({
            action: 'WORKBOOK_LOCKED',
            actor: `${sess.actor} (VP/SDM Admin)`,
            reason: 'Save & Re-Lock activated — historical entries restored to append-only protection',
          });
        }
        return sendJson(res, 200, { unlocked: false });
      }

      if (method === 'POST' && pathname === '/api/admin/change-password') {
        const sess = getAdminSession(req);
        if (!sess) return sendJson(res, 403, { error: 'VP / SDM Admin unlock required.' });
        const body = await readBody(req);
        const current = String(body.current_password || '');
        const nextPwd = String(body.new_password || '').trim();
        if (!matchesAdminPassword(current, getSetting('admin_password_hash'))) {
          return sendJson(res, 401, { error: 'Current password does not match.' });
        }
        if (nextPwd.length < MIN_ADMIN_PASSWORD_LENGTH) {
          return sendJson(res, 400, { error: `New password must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters.` });
        }
        setSetting('admin_password_hash', hashAdminPassword(nextPwd));
        logAudit({
          action: 'PASSWORD_CHANGED',
          actor: `${sess.actor} (VP/SDM Admin)`,
          reason: 'VP / SDM protection password updated',
        });
        return sendJson(res, 200, { updated: true });
      }

      // 6b. VP / SDM Workbook Upload & Import (.xlsm -> persistent SQLite volume)
      if (method === 'POST' && pathname === '/api/admin/import-xlsm') {
        const sess = getAdminSession(req);
        if (!sess) {
          return sendJson(res, 403, {
            error: 'VP / SDM Admin unlock is required to import an Excel workbook.',
            code: 'PROTECTED_LOCKED',
          });
        }

        const rawFilename = String(req.headers['x-file-name'] || 'CSOC_Daily_Log.xlsm');
        const safeName = path.basename(rawFilename).replace(/[^\w.\-() ]+/g, '_') || 'CSOC_Daily_Log.xlsm';
        const buf = await readRawBody(req, 30 * 1024 * 1024);

        if (!buf || buf.length < 100 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
          return sendJson(res, 400, { error: 'Invalid Excel workbook. Please upload a valid .xlsm or .xlsx file.' });
        }

        const tmpId = crypto.randomBytes(8).toString('hex');
        const tmpXlsm = path.join(os.tmpdir(), `csoc-upload-${tmpId}.xlsm`);
        const stagingDb = path.join(path.dirname(DB_PATH), `.staging-${tmpId}.db`);
        const importerScript = path.join(__dirname, 'scripts', 'import_excel.py');

        try {
          fs.writeFileSync(tmpXlsm, buf);

          await new Promise((resolve, reject) => {
            execFile('python3', [importerScript, tmpXlsm, stagingDb], { timeout: 120000 }, (err, stdout, stderr) => {
              if (err) return reject(new Error(stderr || stdout || err.message));
              resolve(stdout);
            });
          });

          // Preserve credentials and the last applied environment value when swapping databases.
          const stagedConn = new DatabaseSync(stagingDb);
          ensureIncidentLedgerSchema(stagedConn);
          const addReceipt = stagedConn.prepare('INSERT INTO incident_operation_receipts VALUES (?, ?)');
          for (const receipt of db.prepare('SELECT operation_id, result_json FROM incident_operation_receipts').all()) {
            addReceipt.run(receipt.operation_id, receipt.result_json);
          }
          const stagedSetting = stagedConn.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
          for (const key of ['admin_password_hash', 'admin_password_env_hash']) {
            const value = getSetting(key);
            if (value) stagedSetting.run(key, value);
          }
          stagedSetting.run('source_workbook', safeName);
          const importedCount = stagedConn.prepare('SELECT COUNT(*) AS cnt FROM log_entries').get().cnt;
          stagedConn.prepare(`
            INSERT INTO audit_logs (timestamp, action, actor, reason, after_json)
            VALUES (?, 'EXCEL_IMPORT', ?, ?, ?)
          `).run(
            nowIso(),
            `${sess.actor} (VP/SDM Admin)`,
            `Imported ${importedCount} records from uploaded workbook ${safeName}`,
            JSON.stringify({ rows_imported: importedCount, filename: safeName })
          );
          // Switch staging DB out of WAL before atomic rename
          stagedConn.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE;');
          stagedConn.close();

          // Swap live DB cleanly
          db.close();
          for (const suffix of ['-wal', '-shm']) {
            try { fs.unlinkSync(`${DB_PATH}${suffix}`); } catch { /* ignore */ }
            try { fs.unlinkSync(`${stagingDb}${suffix}`); } catch { /* ignore */ }
          }
          fs.renameSync(stagingDb, DB_PATH);
          db = openAndInitDb();

          return sendJson(res, 200, {
            imported: true,
            rows_imported: importedCount,
            filename: safeName,
            next_ob_preview: previewNextObNumber(),
          });
        } catch (err) {
          try { if (fs.existsSync(stagingDb)) fs.unlinkSync(stagingDb); } catch { /* ignore */ }
          // Ensure live DB stays open if anything failed
          try { db.prepare('SELECT 1').get(); } catch { db = openAndInitDb(); }
          return sendJson(res, 500, { error: `Workbook import failed: ${err.message}` });
        } finally {
          try { fs.unlinkSync(tmpXlsm); } catch { /* ignore */ }
        }
      }

      // 7. Active Patrols (Start / Finish workflow)
      if (method === 'GET' && pathname === '/api/patrols/active') {
        const rows = db.prepare('SELECT * FROM active_patrols ORDER BY id DESC').all();
        return sendJson(res, 200, { active_patrols: rows });
      }

      if (method === 'POST' && pathname === '/api/patrols/start') {
        const body = await readBody(req);
        const patrolName = String(body.patrol_name || '').trim();
        const site = String(body.site || 'CSOC / General').trim();
        const category = String(body.category || 'CCTV Live Patrol').trim();
        const operator = String(body.operator || '').trim();
        const logDate = String(body.log_date || new Date().toISOString().slice(0, 10)).trim();
        const timeStarted = String(body.time_started || new Date().toTimeString().slice(0, 5)).trim();

        if (!patrolName || !operator) {
          return sendJson(res, 400, { error: 'Patrol name and operator are required.' });
        }

        const desc = `${patrolName} Started by ${operator}`;
        const obNumber = nextObNumber();
        const ts = nowIso();

        const entryInfo = db.prepare(`
          INSERT INTO log_entries (
            ob_number, log_date, time_started, time_ended, description,
            recorded_by, recorded_by_raw, supplemental, site, category,
            phase, is_retroactive, is_incident, severity, is_locked, created_at, updated_at
          ) VALUES (?, ?, ?, NULL, ?, ?, ?, '', ?, ?, 'started', 0, 0, 'routine', 1, ?, ?)
        `).run(obNumber, logDate, timeStarted, desc, operator, operator, site, category, ts, ts);

        const entryId = entryInfo.lastInsertRowid;
        const patrolInfo = db.prepare(`
          INSERT INTO active_patrols (patrol_name, site, category, operator, started_at, log_date, time_started, start_entry_id, start_ob_number)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(patrolName, site, category, operator, ts, logDate, timeStarted, entryId, obNumber);

        const patrol = db.prepare('SELECT * FROM active_patrols WHERE id = ?').get(patrolInfo.lastInsertRowid);
        const entry = db.prepare('SELECT * FROM log_entries WHERE id = ?').get(entryId);

        logAudit({
          action: 'PATROL_STARTED',
          actor: operator,
          entryId: entry.id,
          obNumber: entry.ob_number,
          reason: `Started ${patrolName}`,
          after: entry,
        });

        return sendJson(res, 201, { patrol, entry, next_ob_preview: previewNextObNumber() });
      }

      const finishPatrolMatch = pathname.match(/^\/api\/patrols\/(\d+)\/finish$/);
      if (method === 'POST' && finishPatrolMatch) {
        const patrolId = Number(finishPatrolMatch[1]);
        const patrol = db.prepare('SELECT * FROM active_patrols WHERE id = ?').get(patrolId);
        if (!patrol) return sendJson(res, 404, { error: 'Active patrol not found.' });

        const body = await readBody(req);
        const operator = String(body.operator || patrol.operator).trim();
        const logDate = String(body.log_date || new Date().toISOString().slice(0, 10)).trim();
        const timeEnded = String(body.time_ended || new Date().toTimeString().slice(0, 5)).trim();
        const note = String(body.supplemental || '').trim();

        const desc = `${patrol.patrol_name} Finished by ${operator}`;
        const obNumber = nextObNumber();
        const ts = nowIso();
        const refNote = note ? `Ref Start ${patrol.start_ob_number} | ${note}` : `Ref Start ${patrol.start_ob_number}`;

        const entryInfo = db.prepare(`
          INSERT INTO log_entries (
            ob_number, log_date, time_started, time_ended, description,
            recorded_by, recorded_by_raw, supplemental, site, category,
            phase, is_retroactive, is_incident, severity, is_locked, created_at, updated_at
          ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 'finished', 0, 0, 'routine', 1, ?, ?)
        `).run(obNumber, logDate, timeEnded, desc, operator, operator, refNote, patrol.site, patrol.category, ts, ts);

        db.prepare('DELETE FROM active_patrols WHERE id = ?').run(patrolId);
        const entry = db.prepare('SELECT * FROM log_entries WHERE id = ?').get(entryInfo.lastInsertRowid);

        logAudit({
          action: 'PATROL_FINISHED',
          actor: operator,
          entryId: entry.id,
          obNumber: entry.ob_number,
          reason: `Finished ${patrol.patrol_name} (started ${patrol.start_ob_number})`,
          after: entry,
        });

        return sendJson(res, 200, { entry, next_ob_preview: previewNextObNumber() });
      }

      // 8. Analytics & Shift Handover
      if (method === 'GET' && pathname === '/api/analytics') {
        const params = parsedUrl.searchParams;
        const dateFrom = params.get('date_from') || '2026-01-01';
        const dateTo = params.get('date_to') || '2026-12-31';

        const summary = db.prepare(`
          SELECT
            COUNT(*) AS total,
            COUNT(DISTINCT log_date) AS active_days,
            SUM(CASE WHEN is_retroactive = 1 THEN 1 ELSE 0 END) AS retroactive,
            SUM(CASE WHEN is_incident = 1 THEN 1 ELSE 0 END) AS incidents,
            SUM(CASE WHEN data_warning IS NOT NULL THEN 1 ELSE 0 END) AS warnings,
            SUM(CASE WHEN TRIM(COALESCE(supplemental, '')) != '' THEN 1 ELSE 0 END) AS with_supplemental
          FROM log_entries
          WHERE log_date >= ? AND log_date <= ?
        `).get(dateFrom, dateTo);

        const dailySeries = db.prepare(`
          SELECT
            log_date AS date,
            COUNT(*) AS total,
            SUM(CASE WHEN is_retroactive = 1 THEN 1 ELSE 0 END) AS retroactive,
            SUM(CASE WHEN is_incident = 1 THEN 1 ELSE 0 END) AS incidents
          FROM log_entries
          WHERE log_date >= ? AND log_date <= ? AND log_date LIKE '2026-%'
          GROUP BY log_date
          ORDER BY log_date DESC
          LIMIT 30
        `).all(dateFrom, dateTo).reverse();

        const bySite = db.prepare(`
          SELECT site, COUNT(*) AS count, SUM(CASE WHEN is_incident = 1 THEN 1 ELSE 0 END) AS incidents
          FROM log_entries
          WHERE log_date >= ? AND log_date <= ?
          GROUP BY site
          ORDER BY count DESC
        `).all(dateFrom, dateTo);

        const byCategory = db.prepare(`
          SELECT category, COUNT(*) AS count
          FROM log_entries
          WHERE log_date >= ? AND log_date <= ?
          GROUP BY category
          ORDER BY count DESC
        `).all(dateFrom, dateTo);

        const byOperator = db.prepare(`
          SELECT
            recorded_by AS operator,
            COUNT(*) AS total,
            SUM(CASE WHEN is_retroactive = 1 THEN 1 ELSE 0 END) AS retroactive,
            SUM(CASE WHEN is_incident = 1 THEN 1 ELSE 0 END) AS incidents
          FROM log_entries
          WHERE log_date >= ? AND log_date <= ?
          GROUP BY recorded_by
          ORDER BY total DESC
        `).all(dateFrom, dateTo);

        const byHour = db.prepare(`
          SELECT
            CAST(SUBSTR(COALESCE(time_started, time_ended), 1, 2) AS INTEGER) AS hour,
            COUNT(*) AS count
          FROM log_entries
          WHERE log_date >= ? AND log_date <= ?
            AND COALESCE(time_started, time_ended) GLOB '[0-2][0-9]:[0-5][0-9]*'
          GROUP BY hour
          ORDER BY hour ASC
        `).all(dateFrom, dateTo);

        const latestDateRow = db.prepare("SELECT MAX(log_date) AS d FROM log_entries WHERE log_date LIKE '2026-%'").get();
        const latestDate = latestDateRow ? latestDateRow.d : '2026-11-19';
        const recentIncidents = db.prepare(`
          SELECT id, ob_number, log_date, time_started, time_ended, description, recorded_by, site, severity, incident_ref, supplemental
          FROM log_entries
          WHERE is_incident = 1
          ORDER BY id DESC
          LIMIT 12
        `).all();

        const latestDaySummary = db.prepare(`
          SELECT
            COUNT(*) AS total,
            SUM(CASE WHEN is_retroactive = 1 THEN 1 ELSE 0 END) AS retroactive,
            SUM(CASE WHEN is_incident = 1 THEN 1 ELSE 0 END) AS incidents,
            COUNT(DISTINCT recorded_by) AS operators_on_duty
          FROM log_entries
          WHERE log_date = ?
        `).get(latestDate);

        return sendJson(res, 200, {
          date_from: dateFrom,
          date_to: dateTo,
          summary,
          daily_series: dailySeries,
          by_site: bySite,
          by_category: byCategory,
          by_operator: byOperator,
          by_hour: byHour,
          handover: {
            latest_date: latestDate,
            ...latestDaySummary,
            recent_incidents: recentIncidents,
          },
        });
      }

      // 9. Audit Log & Data Quality Anomalies
      if (method === 'GET' && pathname === '/api/audit') {
        const limit = Math.min(200, Number(parsedUrl.searchParams.get('limit') || 100));
        const logs = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?').all(limit);
        const anomalies = db.prepare(`
          SELECT id, excel_row, ob_number, log_date, time_started, time_ended, description, recorded_by, recorded_by_raw, data_warning
          FROM log_entries
          WHERE data_warning IS NOT NULL
          ORDER BY id DESC
          LIMIT 100
        `).all();
        const anomalyCount = db.prepare('SELECT COUNT(*) AS cnt FROM log_entries WHERE data_warning IS NOT NULL').get().cnt;

        return sendJson(res, 200, {
          audit_logs: logs,
          anomalies,
          anomaly_count: anomalyCount,
        });
      }

      // 10. Export CSV (UTF-8 BOM for clean Excel CJK display)
      if (method === 'GET' && pathname === '/api/export/csv') {
        const { sql: whereSql, bind } = buildWhereClause(parsedUrl.searchParams);
        const rows = db.prepare(`
          SELECT ob_number, log_date, time_started, time_ended, description, recorded_by, supplemental, site, category, is_retroactive
          FROM log_entries le
          ${whereSql}
          ORDER BY le.id ASC
        `).all(...bind);

        const lines = [
          ['Number', 'Date (D/M/Y)', 'Time Started', 'Time Ended', 'Description', 'Record By', 'Supplemental', 'Site', 'Category', 'Retroactive'].join(','),
        ];
        for (const r of rows) {
          lines.push([
            escapeCsv(r.ob_number),
            escapeCsv(formatExcelDate(r.log_date)),
            escapeCsv(r.time_started || ''),
            escapeCsv(r.time_ended || ''),
            escapeCsv(r.description),
            escapeCsv(r.recorded_by),
            escapeCsv(r.supplemental || ''),
            escapeCsv(r.site),
            escapeCsv(r.category),
            r.is_retroactive ? 'Yes (補錄)' : 'No',
          ].join(','));
        }

        const bom = '\uFEFF';
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="CSOC_Security_Daily_Log_2026_Export.csv"',
        });
        return res.end(bom + lines.join('\r\n'));
      }

      // 11. Export Excel SpreadsheetML (.xls) preserving exact 7-column CSOC format + red 補錄 styling
      if (method === 'GET' && pathname === '/api/export/excel') {
        const { sql: whereSql, bind } = buildWhereClause(parsedUrl.searchParams);
        const rows = db.prepare(`
          SELECT ob_number, log_date, time_started, time_ended, description, recorded_by, supplemental, is_retroactive, is_incident
          FROM log_entries le
          ${whereSql}
          ORDER BY le.id ASC
          LIMIT 50000
        `).all(...bind);

        const chunks = [
          '<?xml version="1.0" encoding="UTF-8"?>',
          '<?mso-application progid="Excel.Sheet"?>',
          '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">',
          '<Styles>',
          '<Style ss:ID="Title"><Font ss:Bold="1" ss:Size="14" ss:Color="#0F4C81"/></Style>',
          '<Style ss:ID="Header"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#0F4C81" ss:Pattern="Solid"/></Style>',
          '<Style ss:ID="Normal"><Alignment ss:WrapText="1" ss:Vertical="Top"/></Style>',
          '<Style ss:ID="Retro"><Font ss:Color="#B91C1C"/><Alignment ss:WrapText="1" ss:Vertical="Top"/></Style>',
          '<Style ss:ID="Incident"><Font ss:Bold="1" ss:Color="#991B1B"/><Interior ss:Color="#FEE2E2" ss:Pattern="Solid"/><Alignment ss:WrapText="1" ss:Vertical="Top"/></Style>',
          '</Styles>',
          '<Worksheet ss:Name="Daily Log"><Table>',
          '<Column ss:Width="115"/><Column ss:Width="85"/><Column ss:Width="65"/><Column ss:Width="65"/><Column ss:Width="440"/><Column ss:Width="135"/><Column ss:Width="220"/>',
          '<Row><Cell ss:StyleID="Title"><Data ss:Type="String">CSOC - Security Daily Log 2026</Data></Cell></Row>',
          '<Row>' + ['Number', 'Date (D/M/Y)', 'Time Started', 'Time Ended', 'Description', 'Record By', 'Supplemental']
            .map(h => `<Cell ss:StyleID="Header"><Data ss:Type="String">${escapeXml(h)}</Data></Cell>`).join('') + '</Row>',
        ];

        for (const r of rows) {
          const descStyle = r.is_incident ? 'Incident' : (r.is_retroactive ? 'Retro' : 'Normal');
          chunks.push(
            '<Row>' +
            `<Cell ss:StyleID="Normal"><Data ss:Type="String">${escapeXml(r.ob_number)}</Data></Cell>` +
            `<Cell ss:StyleID="Normal"><Data ss:Type="String">${escapeXml(formatExcelDate(r.log_date))}</Data></Cell>` +
            `<Cell ss:StyleID="Normal"><Data ss:Type="String">${escapeXml(r.time_started || '')}</Data></Cell>` +
            `<Cell ss:StyleID="Normal"><Data ss:Type="String">${escapeXml(r.time_ended || '')}</Data></Cell>` +
            `<Cell ss:StyleID="${descStyle}"><Data ss:Type="String">${escapeXml(r.description)}</Data></Cell>` +
            `<Cell ss:StyleID="Normal"><Data ss:Type="String">${escapeXml(r.recorded_by)}</Data></Cell>` +
            `<Cell ss:StyleID="Normal"><Data ss:Type="String">${escapeXml(r.supplemental || '')}</Data></Cell>` +
            '</Row>'
          );
        }
        chunks.push('</Table></Worksheet></Workbook>');

        res.writeHead(200, {
          'Content-Type': 'application/vnd.ms-excel; charset=utf-8',
          'Content-Disposition': 'attachment; filename="CSOC_Security_Daily_Log_2026.xls"',
        });
        return res.end(chunks.join('\n'));
      }

      return sendJson(res, 404, { error: 'API endpoint not found.' });
    }

    // ==================== STATIC ASSETS ====================
    let filePath = pathname === '/' ? '/index.html' : pathname;
    const safePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.join(PUBLIC_DIR, safePath);

    if (!fullPath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }

    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      return fs.createReadStream(fullPath).pipe(res);
    }

    // Fallback to index.html
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return fs.createReadStream(path.join(PUBLIC_DIR, 'index.html')).pipe(res);
  } catch (err) {
    console.error('[CSOC Server Error]', err);
    return sendJson(res, 500, { error: err.message || 'Internal server error' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`CSOC Security Daily Log Platform running at http://${HOST}:${PORT}`);
});
