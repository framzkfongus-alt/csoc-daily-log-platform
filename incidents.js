'use strict';

const { DatabaseSync } = require('node:sqlite');
const { createHash, randomUUID } = require('node:crypto');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const os = require('node:os');

const run = promisify(execFile);
const DISPLAY_ZONE = 'Asia/Hong_Kong';
const ACTIVE = ['In Progress', 'On Hold', 'Mitigated'];
const CLOSED = ['Resolved', 'Cancel', 'Transfer'];
const OVERDUE = ACTIVE.slice(0, 2);
const STATUS = [...ACTIVE, ...CLOSED];
const SITES = ['Mi', 'HKIS', 'FL', 'IDC', 'GW', 'JUMBO', 'TWO', 'PLUS', 'ONE'];
const TYPES = ['ACS', 'CCTV', 'Fire Alarm', 'Lift', 'Others'];
const LEVELS = ['S1', 'S2', 'S3', 'S4'];
const DAYS = [7, 30, 90];
const FIELDS = [
  ['site', 'Site'], ['inc', 'INC number'], ['prb', 'PRB number'],
  ['vendor_number', 'Lik On number'], ['po_status', 'eF1 PO status'],
  ['customer', 'Customer name'], ['level', 'Level'], ['date', 'Date'], ['time', 'Time'],
  ['location', 'Location / Tower / Floor'], ['case_summary', 'Case'], ['type', 'Type'],
  ['department', 'Department'], ['status', 'CSOC status'], ['close_date', 'Close date'],
  ['issuer', 'INC issuer'], ['last_update', 'Last update'], ['action_taken', 'Action taken'],
  ['ir', 'IR'], ['follow_up', 'Need follow-up'], ['remark', 'Remark'],
  ['ir_author', 'IR written by'], ['quotation', 'Need quotation for replacement'],
];
const KEYS = FIELDS.map(([key]) => key);
const OPTIONS = {
  site: SITES, type: TYPES, level: LEVELS,
  department: ['Security', 'Property', 'FiM', 'FM', 'TD'], status: STATUS,
  ir: ['Yes', 'No'], follow_up: ['Yes', 'No'], quotation: ['Yes', 'No'],
};
const stored = [
  ...KEYS, 'source_row', 'source_batch', 'source_json', 'created_at', 'updated_at',
];
const columns = KEYS.join(', ');
const hkDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: DISPLAY_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
});

function today() {
  return hkDate.format(new Date());
}

function dateOnly(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
  const parsed = new Date(value);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function age(date, end = today()) {
  return dateOnly(date) ? Math.round((Date.parse(end) - Date.parse(date)) / 86400000) : null;
}

function same(a, b) {
  return String(a ?? '').toUpperCase() === String(b ?? '').toUpperCase();
}

function inGroup(values, value) {
  return values.some(item => same(item, value));
}

function normalizeInc(value) {
  const key = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return /^INC\d{6,10}$/.test(key) ? key : null;
}

function newValues(source) {
  return Object.fromEntries(KEYS.map(key => [key, source[key] ?? null]));
}

function fail(status, message, extra = {}) {
  const error = new Error(message);
  Object.assign(error, { status, extra });
  throw error;
}

function report(incidents, year, asOf) {
  const current = incidents.filter(item => item.date?.slice(0, 4) === year);
  const count = (items, test) => items.filter(test).length;
  const by = (items, key, value) => count(items, i => same(i[key], value));
  const aged = (items, threshold) => count(items, i => (
    inGroup(ACTIVE, i.status) && dateOnly(i.date) && age(i.date, asOf) >= threshold
  ));
  const months = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));
  const monthly = months.map(month => {
    const items = current.filter(i => i.date?.slice(5, 7) === month);
    return {
      month, total: items.length,
      status: STATUS.map(status => by(items, 'status', status)),
      levels: LEVELS.map(level => by(items, 'level', level)),
      types: TYPES.map(type => by(items, 'type', type)),
    };
  });
  const sites = SITES.map(site => {
    const items = incidents.filter(i => same(i.site, site));
    const counted = count(items, i => Boolean(i.status));
    const closed = count(items, i => inGroup(CLOSED, i.status));
    return {
      site, active: count(items, i => inGroup(ACTIVE, i.status)), closed,
      closure_rate: counted ? closed / counted : null,
      overdue: aged(items, 7),
      months: months.map(month => TYPES.map(type => {
        const subset = current.filter(i => same(i.site, site) && same(i.type, type) && i.date?.slice(5, 7) === month);
        return {
          total: subset.length,
          active: count(subset, i => inGroup(ACTIVE, i.status)),
          closed: count(subset, i => inGroup(CLOSED, i.status)),
        };
      })),
    };
  });
  return {
    year, as_of: asOf, statuses: STATUS, types: TYPES, levels: LEVELS,
    totals: {
      all_inc: count(incidents, i => i.inc != null),
      year_inc: count(current, i => i.inc != null),
      year_prb: count(current, i => i.prb != null),
      other_year_prb: count(incidents, i => i.date?.slice(0, 4) !== year && i.prb != null),
      follow_up: by(incidents, 'follow_up', 'Yes'),
      ages: DAYS.map(day => aged(incidents, day)),
      status: STATUS.map(status => by(current, 'status', status)),
      types: TYPES.map(type => by(current, 'type', type)),
      unmapped_sites: count(current, i => !inGroup(SITES, i.site)),
      unmapped_types: count(current, i => !inGroup(TYPES, i.type)),
    },
    monthly, sites,
  };
}

function compareWorkbookReports(rows, caches) {
  const incidents = rows.map(row => row.values);
  const currentYear = today().slice(0, 4);
  const sheet = 'All_Site_Report';
  const sitesSheet = 'Site_By_Site_Report';
  let matched = 0;
  const differences = [];
  function check(tab, cell, platform) {
    const workbook = caches[tab]?.[cell];
    if (!Number.isFinite(workbook)) return;
    if (Math.abs(platform - workbook) < 0.000001) matched += 1;
    else differences.push({ sheet: tab, cell, workbook, platform });
  }
  const year = value => /^\d{4}$/.test(String(value)) ? String(value) : currentYear;
  const overview = report(incidents, year(caches[sheet]?.A1), today());
  const { totals } = overview;
  for (const [cell, key] of [['B2','all_inc'], ['C2','year_inc'], ['D2','other_year_prb'], ['E2','year_prb'], ['B11','follow_up']]) {
    check(sheet, cell, totals[key]);
  }
  function checkRows(tab, column, row, values) {
    values.forEach((value, i) => check(tab, column + (row + i), value));
  }
  const workbookStatusOrder = [0, 1, 2, 5, 4, 3];
  totals.types.forEach((value, i) => check(sheet, 'BCDEF'[i] + 5, value));
  workbookStatusOrder.forEach((index, i) => check(sheet, 'BCDEFG'[i] + 8, totals.status[index]));
  overview.sites.forEach((site, i) => {
    check(sheet, 'JKLMNOPQR'[i] + 5, (site.closure_rate || 0) * 100);
    check(sheet, 'JKLMNOPQR'[i] + 7, site.active);
  });
  overview.monthly.forEach((month, i) => {
    const col = 'BCDEFGHIJKLM'[i];
    checkRows(sheet, col, 14, workbookStatusOrder.map(index => month.status[index]));
    check(sheet, col + 20, month.total);
    checkRows(sheet, col, 22, month.levels);
    checkRows(sheet, col, 27, month.types);
  });
  const branch = report(incidents, year(caches[sitesSheet]?.E1), today());
  branch.sites.forEach((site, i) => site.months.forEach((month, j) => {
    const col = 'CDEFGHIJKLMN'[j];
    const row = 4 + 17 * i;
    checkRows(sitesSheet, col, row, month.flatMap(type => [type.total, type.active, type.closed]));
    check(sitesSheet, col + (row + 15), month.reduce((sum, type) => sum + type.total, 0));
  }));
  // TODAY-based cells are excluded because cached results were calculated on another date.
  return { matched, differences };
}

function createIncidentRoutes(filename, dependencies) {
  const { dailyDb, applyDailyIncidentOperation, sendJson, readBody, readRawBody, getAdminSession } = dependencies;
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS incident_imports (
      digest TEXT PRIMARY KEY, filename TEXT NOT NULL, imported_at TEXT NOT NULL,
      actor TEXT NOT NULL, row_count INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS incidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ${KEYS.map(key => key + ' TEXT').join(', ')},
      source_row INTEGER, source_batch TEXT REFERENCES incident_imports(digest),
      source_json TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      UNIQUE(source_batch, source_row)
    );
    CREATE INDEX IF NOT EXISTS incident_by_inc ON incidents(upper(trim(inc)));
    CREATE INDEX IF NOT EXISTS incident_by_prb ON incidents(upper(trim(prb)));
    CREATE INDEX IF NOT EXISTS incident_by_date ON incidents(date DESC, id DESC);
    CREATE TABLE IF NOT EXISTS incident_changes (
      id INTEGER PRIMARY KEY, case_id INTEGER NOT NULL REFERENCES incidents(id),
      at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, reason TEXT,
      before_json TEXT, after_json TEXT
    );
    CREATE INDEX IF NOT EXISTS changes_by_case ON incident_changes(case_id, id DESC);
    CREATE TABLE IF NOT EXISTS incident_ob_links (
      id INTEGER PRIMARY KEY, case_id INTEGER NOT NULL REFERENCES incidents(id),
      entry_id INTEGER NOT NULL, ob_number TEXT NOT NULL, entry_created_at TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      UNIQUE(case_id, entry_id, ob_number, entry_created_at)
    );
    CREATE TABLE IF NOT EXISTS incident_numbers (
      number TEXT PRIMARY KEY, case_id INTEGER NOT NULL REFERENCES incidents(id),
      is_primary INTEGER NOT NULL CHECK (is_primary IN (0, 1))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS incident_primary_number ON incident_numbers(case_id) WHERE is_primary = 1;
    CREATE TABLE IF NOT EXISTS incident_operations (
      id TEXT PRIMARY KEY, case_id INTEGER NOT NULL REFERENCES incidents(id),
      kind TEXT NOT NULL, new_inc TEXT NOT NULL, actor TEXT NOT NULL,
      reason TEXT, payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', error TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS incident_pending_case ON incident_operations(case_id) WHERE status = 'pending';
    CREATE UNIQUE INDEX IF NOT EXISTS incident_pending_number ON incident_operations(new_inc) WHERE status = 'pending';
  `);
  if (!db.prepare('PRAGMA table_info(incident_ob_links)').all().some(column => column.name === 'automatic')) {
    db.exec('ALTER TABLE incident_ob_links ADD COLUMN automatic INTEGER NOT NULL DEFAULT 0');
  }
  if (!db.prepare('PRAGMA table_info(incidents)').all().some(column => column.name === 'removed_at')) {
    db.exec('ALTER TABLE incidents ADD COLUMN removed_at TEXT');
  }
  // Keep removed records and their historical rows for audit without counting them as active data.
  const visibleIncident = `i.removed_at IS NULL AND NOT EXISTS (
    SELECT 1 FROM incident_numbers n JOIN incidents owner ON owner.id = n.case_id
    WHERE n.number = upper(trim(i.inc)) AND owner.removed_at IS NOT NULL
  )`;
  const findRemoved = db.prepare(`SELECT 1 FROM incidents i WHERE i.id = ? AND NOT (${visibleIncident})`);
  const insert = db.prepare(`INSERT INTO incidents(${stored.join(', ')})
    VALUES (${stored.map(() => '?').join(', ')})`);
  const findCase = db.prepare('SELECT * FROM incidents WHERE id = ?');
  const findNumber = db.prepare('SELECT * FROM incident_numbers WHERE number = ?');
  const primaryNumber = db.prepare('SELECT number FROM incident_numbers WHERE case_id = ? AND is_primary = 1');
  const pending = db.prepare("SELECT * FROM incident_operations WHERE case_id = ? AND status = 'pending'");
  const reserved = db.prepare("SELECT case_id FROM incident_operations WHERE new_inc = ? AND status = 'pending'");
  const addPrimary = db.prepare('INSERT OR IGNORE INTO incident_numbers VALUES (?, ?, 1)');
  const incidentLinks = db.prepare('SELECT * FROM incident_ob_links WHERE case_id = ?');
  const obColumns = 'id, ob_number, log_date, time_started, description, recorded_by, incident_ref, created_at';
  const findInc = db.prepare('SELECT * FROM incidents WHERE upper(trim(inc)) = ? ORDER BY id');
  const findPrb = db.prepare('SELECT id, inc, prb, status, site, case_summary, source_row FROM incidents WHERE upper(trim(prb)) = ? ORDER BY id');
  const findBatch = db.prepare('SELECT filename, row_count, imported_at FROM incident_imports WHERE digest = ?');
  const log = db.prepare(`INSERT INTO incident_changes
    (case_id, at, actor, action, reason, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const previews = new Map();

  function actor(body) {
    const operator = dailyDb().prepare('SELECT display_name FROM operators WHERE active = 1 AND display_name = ?')
      .get(typeof body.actor === 'string' ? body.actor : '');
    if (!operator) fail(400, 'Select the on-duty operator.');
    return operator.display_name;
  }

  function admin(req, message = 'Unlock VP / SDM mode to import the Incident Report.') {
    const session = getAdminSession(req);
    if (!session) fail(403, message, { code: 'PROTECTED_LOCKED' });
    return session;
  }

  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = work();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function existing(id) {
    const row = findCase.get(id);
    if (!row) fail(404, 'Incident case not found.');
    return row;
  }

  function present(row) {
    if (!row) return null;
    const { id, source_json, ...item } = row;
    const primary = primaryNumber.get(id)?.number;
    const normalized = normalizeInc(item.inc);
    const days = age(item.date);
    return { ...item, inc: primary || item.inc, key: primary || 'history/' + id,
      historical: !primary, number_exception: !primary && !normalized, removed: Boolean(findRemoved.get(id)), age_days: days,
      overdue: inGroup(OVERDUE, item.status) && days !== null && days >= 7 };
  }

  function registerHistoricalNumbers(rows) {
    // For each number only the latest source row wins, and existing identities take precedence on imports.
    const calendar = value => dateOnly(value) ? value : '';
    rows.sort((a, b) => calendar(b.last_update).localeCompare(calendar(a.last_update))
      || calendar(b.date).localeCompare(calendar(a.date)) || (b.time || '').localeCompare(a.time || '')
      || (b.source_row || 0) - (a.source_row || 0) || b.id - a.id);
    for (const row of rows) {
      const number = normalizeInc(row.inc);
      if (number && !findNumber.get(number) && !reserved.get(number)) {
        addPrimary.run(number, row.id);
      }
    }
  }

  function add(values, timestamp, row = null, digest = null, original = null) {
    return Number(insert.run(...KEYS.map(key => values[key]), row, digest, original, timestamp, timestamp).lastInsertRowid);
  }

  function audit(id, who, action, reason, before, after, time = new Date().toISOString()) {
    log.run(id, time, who, action, reason || null, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null);
  }

  function assertAvailable(number, id) {
    const owner = findNumber.get(number) || reserved.get(number);
    if (owner && owner.case_id !== id) {
      const original = existing(owner.case_id);
      const primary = primaryNumber.get(owner.case_id);
      if (original.removed_at) fail(409, 'This INC number belongs to a deleted record and remains reserved.');
      const matches = primary ? [present(original)] : [];
      fail(409, 'This INC number is already registered or reserved for a correction.', { code: 'DUPLICATE_INC', matches });
    }
  }

  function queueOperation(caseId, kind, number, who, reason, payload) {
    db.prepare(`INSERT INTO incident_operations (id, case_id, kind, new_inc, actor, reason, payload_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(randomUUID(), caseId, kind, number, who, reason || null, JSON.stringify(payload));
  }

  function processOperation(caseId) {
    return transaction(() => {
      const operation = pending.get(caseId);
      if (!operation) return;
      const row = existing(caseId);
      let entries;
      try {
        entries = applyDailyIncidentOperation(operation);
      } catch (error) {
        if (error.status !== 409) throw error;
        db.prepare("UPDATE incident_operations SET status = 'failed', error = ? WHERE id = ?").run(error.message, operation.id);
        registerHistoricalNumbers(findInc.all(operation.new_inc));
        return error.message;
      }
      if (operation.kind === 'CREATE') {
        const entry = entries[0];
        db.prepare(`INSERT INTO incident_ob_links
          (case_id, entry_id, ob_number, entry_created_at, snapshot_json, automatic) VALUES (?, ?, ?, ?, ?, 1)`)
          .run(caseId, entry.id, entry.ob_number, entry.created_at, JSON.stringify(entry));
        audit(caseId, operation.actor, 'LINK_OB', entry.ob_number, null, entry);
      } else {
        db.prepare('UPDATE incident_numbers SET is_primary = 0 WHERE case_id = ?').run(caseId);
        db.prepare(`INSERT INTO incident_numbers VALUES (?, ?, 1)
          ON CONFLICT(number) DO UPDATE SET is_primary = 1`).run(operation.new_inc, caseId);
        db.prepare('UPDATE incidents SET inc = ?, updated_at = ?, revision = revision + 1 WHERE id = ?')
          .run(operation.new_inc, new Date().toISOString(), caseId);
        const updateLink = db.prepare(`UPDATE incident_ob_links SET snapshot_json = ?
          WHERE case_id = ? AND entry_id = ? AND entry_created_at = ? AND ob_number = ?`);
        for (const { previous_ob_number, ...entry } of entries) {
          updateLink.run(JSON.stringify(entry), caseId, entry.id, entry.created_at, previous_ob_number);
        }
        audit(caseId, operation.actor, 'INC_CORRECTED', operation.reason,
          { inc: row.inc }, { inc: operation.new_inc, ob_numbers: entries.map(entry => entry.ob_number) });
      }
      db.prepare("UPDATE incident_operations SET status = 'complete' WHERE id = ?").run(operation.id);
    });
  }

  function tryOperation(caseId) {
    try {
      return processOperation(caseId);
    } catch (error) {
      console.error('[Incident synchronization pending]', caseId, error.code || error.name);
      return null;
    }
  }

  function resumeOperations() {
    const jobs = db.prepare("SELECT case_id FROM incident_operations WHERE status = 'pending' ORDER BY rowid LIMIT 25").all();
    for (const job of jobs) tryOperation(job.case_id);
  }

  function assertIdle(id) {
    if (findRemoved.get(id)) fail(410, 'This incident has been deleted from the register.');
    if (pending.get(id)) fail(409, 'This incident is syncing with the Daily Log. Refresh the record before making changes.');
  }

  function relatedLinks(id) {
    const check = db.prepare(`SELECT i.inc FROM incident_ob_links AS l JOIN incidents AS i ON i.id = l.case_id
      WHERE entry_id = ? AND entry_created_at = ? AND case_id <> ?`);
    const live = dailyDb().prepare(`SELECT id FROM log_entries WHERE id = ? AND created_at = ?
      AND (ob_number = ? OR incident_registry_case_id = ?)`);
    const links = incidentLinks.all(id);
    for (const link of links) {
      if (!live.get(link.entry_id, link.entry_created_at, link.ob_number, id)) continue;
      const others = check.all(link.entry_id, link.entry_created_at, id);
      if (others.some(other => findNumber.get(normalizeInc(other.inc))?.case_id !== id)) {
        fail(409, `OB ${link.ob_number} is also linked to another incident. Review its links before correcting the number.`);
      }
    }
    return links;
  }

  function validate(body, previous) {
    if (!body.values || Array.isArray(body.values) || typeof body.values !== 'object') fail(400, 'Enter the incident fields.');
    const next = newValues(previous || {});
    for (const key of KEYS) {
      if (!Object.hasOwn(body.values, key)) continue;
      const value = body.values[key];
      if (value !== null && typeof value !== 'string') fail(400, 'Incident fields must contain text.');
      if (value?.length > 20000) fail(400, 'An incident field exceeds 20,000 characters.');
      next[key] = value?.trim() || null;
      if (previous && typeof previous[key] === 'string' && value === previous[key].trim()) {
        next[key] = previous[key];
      }
    }
    if (!next.case_summary?.trim() || !next.site?.trim() || !next.status?.trim() || !next.date) {
      fail(400, 'Site, date, case and CSOC status are required.');
    }
    for (const key of ['date', 'close_date', 'last_update']) {
      if (next[key] && !dateOnly(next[key]) && next[key] !== previous?.[key]) fail(400, 'Enter dates as YYYY-MM-DD.');
    }
    if (next.time && next.time !== previous?.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(next.time)) {
      fail(400, 'Enter the time as HH:MM.');
    }
    if (!STATUS.includes(next.status) && next.status !== previous?.status) fail(400, 'Choose one of the six CSOC statuses.');
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (reason.length > 2000) fail(400, 'Keep the reason under 2,000 characters.');
    if (previous && inGroup(CLOSED, previous.status) && inGroup(ACTIVE, next.status)) {
      if (!reason) fail(400, 'Enter a reason to reopen this case.');
      next.close_date = null;
    } else if (inGroup(CLOSED, next.status) && !inGroup(CLOSED, previous?.status) && !next.close_date) {
      next.close_date = today();
    }
    if (previous) {
      if (!same(next.inc?.trim(), previous.inc?.trim())) fail(400, 'Use the VP / SDM correction action to change the INC number.');
      next.inc = previous.inc;
    } else {
      next.inc = normalizeInc(next.inc);
      if (!next.inc) fail(400, 'Enter an INC number with 6 to 10 digits after INC.');
    }
    if (!previous || KEYS.some(key => previous[key] !== next[key])) {
      if (next.last_update === previous?.last_update || !next.last_update) next.last_update = today();
    }
    return { next, reason };
  }

  function list(params) {
    const primary = 'EXISTS (SELECT 1 FROM incident_numbers n WHERE n.case_id = i.id AND n.is_primary = 1)';
    const removed = params.get('removed') === '1';
    const sql = [!removed && params.get('history') === '1' ? 'NOT ' + primary : primary,
      removed ? 'i.removed_at IS NOT NULL' : visibleIncident];
    const args = [];
    const q = params.get('q')?.trim();
    if (q) {
      const pattern = '%' + q.replace(/[\\%_]/g, '\\$&') + '%';
      sql.push('(' + KEYS.map(key => `i.${key} LIKE ? ESCAPE '\\'`).join(' OR ')
        + " OR EXISTS (SELECT 1 FROM incident_numbers n WHERE n.case_id = i.id AND n.number LIKE ? ESCAPE '\\'))");
      args.push(...KEYS.map(() => pattern), pattern);
    }
    for (const key of ['site', 'type', 'department', 'level', 'status', 'ir', 'follow_up', 'quotation']) {
      if (params.get(key)) {
        sql.push(`${key} = ? COLLATE NOCASE`);
        args.push(params.get(key));
      }
    }
    if (/^\d{4}$/.test(params.get('year') || '')) {
      sql.push('substr(date,1,4) = ?');
      args.push(params.get('year'));
    }
    const overdue = Number(params.get('overdue'));
    if (DAYS.includes(overdue)) {
      sql.push("status COLLATE NOCASE IN ('In Progress','On Hold') AND julianday(?) - julianday(date) >= ?");
      args.push(today(), overdue);
    }
    const where = sql.length ? ' WHERE ' + sql.join(' AND ') : '';
    const total = db.prepare('SELECT COUNT(*) AS n FROM incidents i' + where).get(...args).n;
    const pageSize = 30;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(pages, Math.max(1, Math.floor(Number(params.get('page'))) || 1));
    const order = params.get('sort') === 'oldest' ? 'ASC' : 'DESC';
    const rows = db.prepare(`SELECT id, ${columns}, source_row, revision, removed_at
      FROM incidents i${where} ORDER BY date ${order}, id ${order} LIMIT ? OFFSET ?`)
      .all(...args, pageSize, (page - 1) * pageSize);
    return { rows: rows.map(present), total, page, pages };
  }

  function details(id) {
    const row = existing(id);
    const history = db.prepare(`SELECT at, actor, action, reason, before_json, after_json
      FROM incident_changes WHERE case_id = ? ORDER BY id DESC`).all(id).map(change => {
      const { before_json, after_json, ...properties } = change;
      return { ...properties, before: JSON.parse(before_json), after: JSON.parse(after_json) };
    });
    const links = db.prepare(`SELECT id, snapshot_json, automatic FROM incident_ob_links WHERE case_id = ?
      ORDER BY json_extract(snapshot_json, '$.log_date'), json_extract(snapshot_json, '$.time_started'), id`).all(id);
    const source = row.source_batch && findBatch.get(row.source_batch);
    const aliases = db.prepare('SELECT number FROM incident_numbers WHERE case_id = ? AND is_primary = 0 ORDER BY number').all(id);
    const legacy = db.prepare(`SELECT i.* FROM incidents i JOIN incident_numbers n ON n.number = upper(trim(i.inc))
      WHERE n.case_id = ? AND i.id <> ? ORDER BY i.date DESC, i.id DESC`).all(id, id);
    const last = db.prepare('SELECT status, kind, error FROM incident_operations WHERE case_id = ? ORDER BY rowid DESC LIMIT 1').get(id);
    return { incident: present(row), source: source ? { ...source, ...JSON.parse(row.source_json) } : null,
      aliases: aliases.map(item => item.number), legacy: legacy.map(present), history,
      sync: last ? { state: last.status, kind: last.kind, error: last.error } : null,
      links: links.map(link => ({ id: link.id, automatic: Boolean(link.automatic), entry: JSON.parse(link.snapshot_json) })) };
  }

  async function preview(req) {
    const session = admin(req);
    const bytes = await readRawBody(req);
    if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) fail(400, 'Choose an Excel Incident Report workbook.');
    const digest = createHash('sha256').update(bytes).digest('hex');
    const past = findBatch.get(digest);
    if (past) return { already_imported: true, ...past };
    const folder = await mkdtemp(path.join(os.tmpdir(), 'csoc-incident-import-'));
    let rows, reportCache;
    try {
      const workbook = path.join(folder, 'incidents.xlsx');
      await writeFile(workbook, bytes);
      const result = await run('python3', [path.join(__dirname, 'scripts', 'read_incident_workbook.py'), workbook],
        { timeout: 90000, maxBuffer: 40 * 1024 * 1024 });
      ({ rows, report_cache: reportCache } = JSON.parse(result.stdout));
    } catch (error) {
      const message = String(error.stderr || '').split('\n')[0];
      fail(400, message.startsWith('Could not read Incident Report.') ? message : 'Could not read the Incident Report workbook.');
    } finally {
      await rm(folder, { recursive: true, force: true });
    }

    const counts = new Map();
    for (const row of rows) {
      const key = row.values.inc?.trim().toUpperCase();
      if (key) counts.set(key, (counts.get(key) || 0) + 1);
    }
    const flags = rows.flatMap(({ row, values }) => {
      const key = values.inc?.trim().toUpperCase();
      const issues = [];
      if (!key) issues.push('Blank INC');
      else if (!normalizeInc(key)) issues.push('Nonstandard INC');
      if (counts.get(key) > 1) issues.push('Repeated INC in workbook');
      if (key && (findNumber.get(key) || reserved.get(key) || findInc.get(key))) issues.push('INC already recorded on platform');
      for (const name of ['site', 'type', 'level', 'status', 'department', 'ir', 'follow_up', 'quotation']) {
        if (values[name] && !inGroup(OPTIONS[name], values[name])) issues.push('Unlisted ' + name);
      }
      if (!dateOnly(values.date)) issues.push('Missing or nonstandard date');
      for (const name of ['close_date', 'last_update']) {
        if (values[name] && !dateOnly(values[name])) issues.push('Nonstandard ' + name.replace('_', ' '));
      }
      if (values.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(values.time)) issues.push('Nonstandard time');
      return issues.length ? [{ row, inc: values.inc, prb: values.prb, site: values.site, issues }] : [];
    });
    for (const [token, entry] of previews) if (entry.expires < Date.now() || entry.owner === session.token) previews.delete(token);
    if (previews.size >= 8) previews.delete(previews.keys().next().value);
    const id = randomUUID();
    const providedName = String(req.headers['x-file-name'] || 'Incident Report.xlsx');
    let filename = providedName;
    try { filename = decodeURIComponent(providedName); } catch { /* accept literal filename */ }
    filename = path.basename(filename).replace(/[\u0000-\u001f]/g, '').slice(0, 200);
    previews.set(id, { owner: session.token, digest, rows, filename, expires: session.expiresAt });
    const issue_counts = {};
    for (const flag of flags) for (const issue of flag.issues) issue_counts[issue] = (issue_counts[issue] || 0) + 1;
    return {
      id, filename, row_count: rows.length, issue_counts, flagged_rows: flags,
      report_check: compareWorkbookReports(rows, reportCache),
      samples: rows.slice(0, 5).map(({ row, values }) => ({ row, ...values })),
    };
  }

  function commit(req, body) {
    const session = admin(req);
    const entry = previews.get(body.id);
    if (!entry || entry.owner !== session.token || entry.expires < Date.now()) fail(409, 'Preview the workbook again before confirming.');
    const { rows, digest, filename } = entry;
    return transaction(() => {
      const prior = findBatch.get(digest);
      if (prior) return { already_imported: true, ...prior };
      const timestamp = new Date().toISOString();
      db.prepare('INSERT INTO incident_imports VALUES (?, ?, ?, ?, ?)').run(digest, filename, timestamp, session.actor, rows.length);
      const imported = [];
      for (const row of rows) {
        const values = newValues(row.values);
        const id = add(values, timestamp, row.row, digest, JSON.stringify({ original: row.raw, notes: row.notes }));
        audit(id, session.actor, 'IMPORT', `All_Site row ${row.row}`, null, values, timestamp);
        imported.push({ id, source_row: row.row, ...values });
      }
      registerHistoricalNumbers(imported);
      return { row_count: rows.length, filename, imported_at: timestamp };
    });
  }

  function startCorrection(req, body, id) {
    const session = admin(req, 'Unlock VP / SDM mode to correct an INC number.');
    const number = normalizeInc(body.inc);
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (!number) fail(400, 'Enter an INC number with 6 to 10 digits after INC.');
    if (!reason || reason.length > 2000) fail(400, 'Enter a correction reason of up to 2,000 characters.');
    transaction(() => {
      const row = existing(id);
      if (findRemoved.get(id)) fail(410, 'This incident has been deleted from the register.');
      const primary = primaryNumber.get(id)?.number;
      if (primary === number) return;
      const current = pending.get(id);
      if (current?.kind === 'CORRECT' && current.new_inc === number) return;
      assertIdle(id);
      if (!primary && normalizeInc(row.inc)) fail(409, 'Historical duplicates are read-only. Open the active incident to correct its number.');
      if (body.revision !== row.revision) fail(409, 'This incident changed. Open the latest record before correcting its number.');
      assertAvailable(number, id);
      const links = relatedLinks(id);
      const aliases = db.prepare('SELECT number FROM incident_numbers WHERE case_id = ?').all(id);
      const allowedRefs = [...new Set([row.inc?.trim().toUpperCase(), ...aliases.map(item => item.number)].filter(Boolean))];
      queueOperation(id, 'CORRECT', number, `${session.actor} (VP/SDM Admin)`, reason, { links, allowed_refs: allowedRefs });
    });
    const error = tryOperation(id);
    if (error) fail(409, error);
  }

  function removeIncident(req, body, id) {
    const session = admin(req, 'Unlock VP / SDM mode to delete an INC record.');
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
    if (!reason || reason.length > 2000) fail(400, 'Enter a deletion reason of up to 2,000 characters.');
    transaction(() => {
      const row = existing(id);
      if (row.removed_at) return;
      assertIdle(id);
      if (body.revision !== row.revision) fail(409, 'This incident changed. Open the latest record before deleting it.');
      const timestamp = new Date().toISOString();
      db.prepare('UPDATE incidents SET removed_at = ?, updated_at = ?, revision = revision + 1 WHERE id = ?')
        .run(timestamp, timestamp, id);
      audit(id, `${session.actor} (VP/SDM Admin)`, 'INC_REMOVED', reason,
        newValues(row), { inc: primaryNumber.get(id).number, removed_at: timestamp }, timestamp);
    });
    return details(id);
  }

  transaction(() => registerHistoricalNumbers(db.prepare('SELECT id, inc, last_update, date, time, source_row FROM incidents').all()));
  resumeOperations();
  setInterval(resumeOperations, 5000).unref();

  return async function handle(req, res, url) {
    const base = '/api/incidents';
    const route = url.pathname.slice(base.length);
    const method = req.method;
    const respond = (value, status = 200) => sendJson(res, status, value);
    try {
      if (method === 'GET' && route === '') {
        if (url.searchParams.get('removed') === '1') admin(req, 'Unlock VP / SDM mode to view deleted INC records.');
        return respond(list(url.searchParams));
      }
      if (method === 'GET' && route === '/meta') {
        const options = {};
        for (const [key, choices] of Object.entries(OPTIONS)) {
          const legacy = db.prepare(`SELECT DISTINCT ${key} AS value FROM incidents i
            WHERE trim(${key}) <> '' AND ${visibleIncident} ORDER BY ${key}`).all();
          options[key] = [...choices];
          for (const { value } of legacy) if (!inGroup(options[key], value)) options[key].push(value);
        }
        return respond({ fields: FIELDS, options, new_options: OPTIONS, today: today(),
          total: db.prepare(`SELECT COUNT(*) AS n FROM incident_numbers n JOIN incidents i ON i.id = n.case_id
            WHERE n.is_primary = 1 AND i.removed_at IS NULL`).get().n });
      }
      if (method === 'GET' && route === '/report') {
        const year = url.searchParams.get('year') || today().slice(0, 4);
        if (!/^\d{4}$/.test(year)) fail(400, 'Enter a four-digit reporting year.');
        return respond(report(db.prepare(`SELECT ${columns} FROM incidents i WHERE ${visibleIncident}`).all(), year, today()));
      }
      if (method === 'POST' && route === '/lookup') {
        const body = await readBody(req);
        if (typeof body.references !== 'string') fail(400, 'Paste one or more INC or PRB numbers.');
        const refs = [...new Set(body.references.trim().toUpperCase().split(/[\s,;]+/).filter(Boolean))];
        if (!refs.length || refs.length > 500 || refs.some(ref => ref.length > 100)) fail(400, 'Enter between 1 and 500 references.');
        return respond({ results: refs.map(ref => {
          const owner = findNumber.get(ref);
          const primary = owner ? [existing(owner.case_id)] : [];
          const rows = new Map([...primary, ...findInc.all(ref), ...findPrb.all(ref)]
            .filter(row => !findRemoved.get(row.id)).map(row => [row.id, present(row)]));
          return { reference: ref, cases: [...rows.values()] };
        }) });
      }
      if (method === 'POST' && route === '/import/preview') return respond(await preview(req));
      if (method === 'POST' && route === '/import/confirm') return respond(commit(req, await readBody(req)));

      if (method === 'POST' && route === '') {
        const body = await readBody(req);
        const who = actor(body);
        const { next, reason } = validate(body, null);
        const id = transaction(() => {
          assertAvailable(next.inc, null);
          const timestamp = new Date().toISOString();
          const id = add(next, timestamp);
          addPrimary.run(next.inc, id);
          audit(id, who, 'CREATE', reason, null, next, timestamp);
          queueOperation(id, 'CREATE', next.inc, who, reason, next);
          return id;
        });
        tryOperation(id);
        const data = details(id);
        return respond(data, data.sync.state === 'complete' ? 201 : 202);
      }

      const match = /^\/(INC\d{6,10}|history\/\d+)(?:\/(ob-suggestions|ob-links|number)(?:\/(\d+))?)?$/i.exec(route);
      if (!match) fail(404, 'Incident endpoint not found.');
      const isHistory = match[1].toLowerCase().startsWith('history/');
      const id = isHistory ? Number(match[1].slice(8)) : findNumber.get(match[1].toUpperCase())?.case_id;
      if (!id) fail(404, 'No incident found for this INC number.');
      const subroute = match[2]?.toLowerCase();
      if (method === 'DELETE' && !subroute && !isHistory) return respond(removeIncident(req, await readBody(req), id));
      if (findRemoved.get(id) && !(method === 'GET' && !subroute && getAdminSession(req))) {
        fail(410, 'This incident has been deleted from the register.');
      }
      if (method === 'GET' && !subroute) return respond(details(id));
      if (method === 'POST' && subroute === 'number' && !match[3]) {
        startCorrection(req, await readBody(req), id);
        const data = details(id);
        return respond(data, data.sync?.state === 'pending' ? 202 : 200);
      }
      if (isHistory || !primaryNumber.get(id)) fail(403, 'Historical records are read-only.');
      if (method === 'PUT' && !subroute) {
        const body = await readBody(req);
        const who = actor(body);
        transaction(() => {
          assertIdle(id);
          const fresh = existing(id);
          if (body.revision !== fresh.revision) fail(409, 'This case changed during editing. Open the latest record before saving.');
          const { next, reason } = validate(body, fresh);
          const before = newValues(fresh);
          const changed = KEYS.filter(key => before[key] !== next[key]);
          if (!changed.length) return;
          const timestamp = new Date().toISOString();
          db.prepare(`UPDATE incidents SET ${KEYS.map(key => key + ' = ?').join(', ')},
            updated_at = ?, revision = revision + 1 WHERE id = ?`)
            .run(...KEYS.map(key => next[key]), timestamp, id);
          audit(id, who, 'UPDATE', reason, before, next, timestamp);
        });
        return respond(details(id));
      }
      if (method === 'GET' && subroute === 'ob-suggestions') {
        const ob = url.searchParams.get('ob')?.trim();
        const keys = db.prepare('SELECT number FROM incident_numbers WHERE case_id = ?').all(id).map(item => item.number);
        const entries = ob
          ? dailyDb().prepare(`SELECT ${obColumns} FROM log_entries WHERE ob_number = ? COLLATE NOCASE ORDER BY id DESC LIMIT 100`).all(ob)
          : dailyDb().prepare(`SELECT ${obColumns} FROM log_entries WHERE upper(trim(incident_ref)) IN (${keys.map(() => '?').join(', ')}) ORDER BY id DESC LIMIT 100`)
            .all(...keys);
        return respond({ entries });
      }
      if (method === 'POST' && subroute === 'ob-links' && !match[3]) {
        const body = await readBody(req);
        const who = actor(body);
        const entry = dailyDb().prepare(`SELECT ${obColumns} FROM log_entries WHERE id = ? AND ob_number = ? AND created_at = ?`)
          .get(Number(body.entry_id) || 0, String(body.ob_number || ''), String(body.created_at || ''));
        if (!entry) fail(404, 'This OB entry changed. Search for the entry again.');
        transaction(() => {
          assertIdle(id);
          if (incidentLinks.all(id).some(link => link.entry_id === entry.id && link.entry_created_at === entry.created_at)) return;
          const result = db.prepare(`INSERT OR IGNORE INTO incident_ob_links
            (case_id, entry_id, ob_number, entry_created_at, snapshot_json) VALUES (?, ?, ?, ?, ?)`)
            .run(id, entry.id, entry.ob_number, entry.created_at, JSON.stringify(entry));
          if (result.changes) audit(id, who, 'LINK_OB', entry.ob_number, null, entry);
        });
        return respond(details(id));
      }
      if (method === 'DELETE' && subroute === 'ob-links' && match[3]) {
        const who = actor(await readBody(req));
        const linkId = Number(match[3]);
        transaction(() => {
          assertIdle(id);
          const link = db.prepare('SELECT * FROM incident_ob_links WHERE id = ? AND case_id = ?').get(linkId, id);
          if (!link) return;
          if (link.automatic) fail(409, 'The OB created when this INC was registered stays linked.');
          db.prepare('DELETE FROM incident_ob_links WHERE id = ? AND case_id = ?').run(linkId, id);
          audit(id, who, 'UNLINK_OB', link.ob_number, JSON.parse(link.snapshot_json), null);
        });
        return respond(details(id));
      }
      fail(404, 'Incident endpoint not found.');
    } catch (error) {
      if (!error.status) throw error;
      return respond({ error: error.message, ...error.extra }, error.status);
    }
  };
}

module.exports = { createIncidentRoutes, report };
