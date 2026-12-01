#!/usr/bin/env python3
"""
Imports CSOC_-_Security_Daily_Log_2026.xlsm into a structured SQLite database
with normalized operator roster, site/category classification, retroactive (補錄)
and incident detection, data-quality anomaly flagging, and FTS5 full-text search.
"""

import os
import re
import sqlite3
import sys
import zipfile
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone

NS_MAIN = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'

DEFAULT_XLSM = '/home/antigravity/CSOC_-_Security_Daily_Log_2026.xlsm'
DEFAULT_DB = '/home/antigravity/csoc-daily-log-platform/data/csoc_daily_log.db'

# Canonical CSOC Operator Roster derived from the 2026 Daily Log
CANONICAL_OPERATORS = [
    ('801727', 'Mike', 'Senior CSOC Operator'),
    ('801729', 'Kennex', 'CSOC Operator'),
    ('801688', 'Hillarray', 'CSOC Operator'),
    ('802027', 'Suet', 'CSOC Operator'),
    ('801416', 'Ken', 'CSOC Operator'),
    ('801337', 'Stephen', 'CSOC Operator'),
    ('801660', 'Kelvin', 'CSOC Operator'),
    ('801824', 'Aron', 'CSOC Operator'),
    ('802008', 'Nelson', 'CSOC Operator'),
    ('802055', 'Edmond', 'CSOC Operator'),
    ('800537', 'Kit', 'CSOC Operator'),
    ('801859', 'KP', 'CSOC Operator'),
    ('801440', 'Ivan', 'CSOC Operator'),
    ('801495', 'Kenny', 'VP / SDM'),
    ('802140', 'Syrus', 'CSOC Operator'),
    ('801654', 'Matthew', 'CSOC Operator'),
    ('801449', 'Marco', 'CSOC Operator'),
]

NAME_TO_CANONICAL = {
    'mike': '801727 Mike',
    'kennex': '801729 Kennex',
    'hillarray': '801688 Hillarray',
    'hllarray': '801688 Hillarray',
    'suet': '802027 Suet',
    'ken': '801416 Ken',
    'kin': '801416 Ken',
    'stephen': '801337 Stephen',
    'kelvin': '801660 Kelvin',
    'aron': '801824 Aron',
    'nelson': '802008 Nelson',
    'edmond': '802055 Edmond',
    'edmodn': '802055 Edmond',
    'kit': '800537 Kit',
    'kp': '801859 KP',
    'ivan': '801440 Ivan',
    'kenny': '801495 Kenny',
    'syrus': '802140 Syrus',
    'matthew': '801654 Matthew',
    'marco': '801449 Marco',
}


def normalize_operator(raw: str) -> str:
    if not raw:
        return 'Unassigned'
    cleaned = raw.strip().rstrip("'").strip()
    low = cleaned.lower()
    for token, canon in NAME_TO_CANONICAL.items():
        if re.search(rf'\b{re.escape(token)}\b', low) or token in low.replace(' ', ''):
            # Avoid matching 'ken' inside 'kennex' or 'kenny'
            if token == 'ken' and ('kennex' in low or 'kenny' in low):
                continue
            return canon
    return cleaned


def parse_excel_date(val: str, cell_type: str):
    """Returns (iso_date 'YYYY-MM-DD', warning_or_None)."""
    if val is None or str(val).strip() == '':
        return None, 'Missing date'
    if cell_type == 's':
        s = val.strip()
        # Handle known typo '26 Fed 2026'
        s_fixed = re.sub(r'\bFed\b', 'Feb', s, flags=re.IGNORECASE)
        for fmt in ('%d %b %Y', '%d/%m/%Y', '%Y-%m-%d', '%d-%m-%Y'):
            try:
                dt = datetime.strptime(s_fixed, fmt)
                warn = f'Date text typo fixed ({s!r} -> {dt.strftime("%Y-%m-%d")})' if s_fixed != s else None
                return dt.strftime('%Y-%m-%d'), warn
            except ValueError:
                pass
        return None, f'Unparseable date text: {s!r}'
    try:
        num = float(val)
        dt = datetime(1899, 12, 30) + timedelta(days=num)
        iso = dt.strftime('%Y-%m-%d')
        if dt.year < 2025 or dt.year > 2027:
            return iso, f'Out-of-range Excel date serial ({val} -> {iso})'
        return iso, None
    except ValueError:
        return None, f'Invalid numeric date: {val!r}'


def parse_excel_time(val: str, cell_type: str):
    """Returns ('HH:MM', warning_or_None)."""
    if val is None or str(val).strip() == '':
        return None, None
    if cell_type == 's':
        s = val.strip().replace('：', ':').replace('hrs', '').replace('HRS', '').strip()
        m = re.match(r'^(\d{1,2}):?(\d{2})$', s)
        if m:
            hh, mm = int(m.group(1)), int(m.group(2))
            if 0 <= hh <= 23 and 0 <= mm <= 59:
                return f'{hh:02d}:{mm:02d}', f'Text time normalized ({val!r})'
        return s[:16], f'Non-standard time text: {val!r}'
    try:
        frac = float(val)
        # Keep fractional day part
        frac = frac % 1.0
        total_minutes = int(round(frac * 24 * 60)) % (24 * 60)
        hh, mm = divmod(total_minutes, 60)
        return f'{hh:02d}:{mm:02d}', None
    except ValueError:
        return str(val)[:16], f'Invalid time value: {val!r}'


def classify_entry(desc: str, style_id: str):
    dl = (desc or '').lower()
    is_retro = 1 if ('補錄' in (desc or '') or style_id == '40') else 0

    # Category & Incident severity
    is_incident = 0
    severity = 'routine'

    if (
        'inc0' in dl
        or 'lost connection' in dl
        or 'video lost' in dl
        or 'malfunction' in dl
        or 'voltage dip' in dl
        or '畫面黑' in (desc or '')
        or '膠蓋脫落' in (desc or '')
        or 'screen not clear' in dl
        or 'water leak' in dl
        or 'alarm' in dl
        or 'emergency' in dl
        or 'unable to record' in dl
        or 'ambulance' in dl
        or 'police' in dl
        or style_id == '38'
    ):
        category = 'Incident / Fault'
        is_incident = 1
        if any(k in dl for k in ['fire', 'voltage dip', 'emergency', 'water leak', 'alarm', 'police', 'ambulance']):
            severity = 'high'
        else:
            severity = 'medium'
    elif 'fire link' in dl or 'fire dept' in dl or '消防' in (desc or ''):
        category = 'Fire System'
        is_incident = 1
        severity = 'medium'
    elif 'sla' in dl and 'cctv' in dl:
        category = 'SLA CCTV Check'
    elif 'slave server' in dl:
        category = 'Slave Server Patrol'
    elif 'system check' in dl or 'live & recording' in dl or 'live & system' in dl:
        category = 'CCTV System Check'
    elif 'cctv' in dl and 'patrol' in dl:
        category = 'CCTV Live Patrol'
    elif 'tower b' in dl or 'guardhouse' in dl or 'site check' in dl:
        category = 'Guardhouse Inspection'
    elif 'reports periodically' in dl or 'report periodically' in dl:
        category = 'Periodic Guard Report'
    elif any(k in dl for k in ['on duty', 'off duty', 'meal break', 'off post', 'relieve', 'on dute', 'patrol']):
        category = 'Duty / Post Movement'
    else:
        category = 'General Operations'

    # Site classification
    if re.search(r'\b(mi|mega-?i)\b', dl):
        site = 'MEGA-i (Mi)'
    elif re.search(r'\b(plus|mp|mega plus)\b', dl):
        site = 'MEGA Plus'
    elif re.search(r'\b(two|m2|mega two)\b', dl):
        site = 'MEGA Two'
    elif re.search(r'\b(one|mega one)\b', dl):
        site = 'MEGA One'
    elif re.search(r'\b(gw|gateway)\b', dl):
        site = 'MEGA Gateway (GW)'
    elif re.search(r'\b(hkis)\b', dl):
        site = 'HKIS'
    elif re.search(r'\b(idc|tower b)\b', dl):
        site = 'IDC / Tower B'
    elif re.search(r'\b(fl)\b', dl):
        site = 'FL'
    else:
        site = 'CSOC / General'

    # Extract ServiceNow INC number if present
    inc_match = re.search(r'\b(INC\d{6,10})\b', desc or '', flags=re.IGNORECASE)
    incident_ref = inc_match.group(1).upper() if inc_match else None

    # Action phase
    if 'started' in dl or 'start ' in dl:
        phase = 'started'
    elif 'finished' in dl or 'finish ' in dl or 'completed' in dl:
        phase = 'finished'
    else:
        phase = 'event'

    return category, site, is_retro, is_incident, severity, incident_ref, phase


def init_db(conn: sqlite3.Connection):
    conn.executescript('''
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;

        DROP TABLE IF EXISTS log_entries_fts;
        DROP TABLE IF EXISTS log_entries;
        DROP TABLE IF EXISTS active_patrols;
        DROP TABLE IF EXISTS audit_logs;
        DROP TABLE IF EXISTS operators;
        DROP TABLE IF EXISTS settings;

        CREATE TABLE settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE operators (
            staff_id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            display_name TEXT NOT NULL UNIQUE,
            role TEXT NOT NULL DEFAULT 'CSOC Operator',
            active INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE log_entries (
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

        CREATE INDEX idx_log_date ON log_entries(log_date DESC, id DESC);
        CREATE INDEX idx_site ON log_entries(site);
        CREATE INDEX idx_category ON log_entries(category);
        CREATE INDEX idx_recorded_by ON log_entries(recorded_by);
        CREATE INDEX idx_is_retro ON log_entries(is_retroactive);
        CREATE INDEX idx_is_incident ON log_entries(is_incident);
        CREATE INDEX idx_ob_number ON log_entries(ob_number);

        CREATE VIRTUAL TABLE log_entries_fts USING fts5(
            ob_number,
            description,
            recorded_by,
            supplemental,
            site,
            category,
            incident_ref,
            content='log_entries',
            content_rowid='id'
        );

        CREATE TRIGGER log_entries_ai AFTER INSERT ON log_entries BEGIN
            INSERT INTO log_entries_fts(rowid, ob_number, description, recorded_by, supplemental, site, category, incident_ref)
            VALUES (new.id, new.ob_number, new.description, new.recorded_by, COALESCE(new.supplemental,''), new.site, new.category, COALESCE(new.incident_ref,''));
        END;

        CREATE TRIGGER log_entries_ad AFTER DELETE ON log_entries BEGIN
            INSERT INTO log_entries_fts(log_entries_fts, rowid, ob_number, description, recorded_by, supplemental, site, category, incident_ref)
            VALUES ('delete', old.id, old.ob_number, old.description, old.recorded_by, COALESCE(old.supplemental,''), old.site, old.category, COALESCE(old.incident_ref,''));
        END;

        CREATE TRIGGER log_entries_au AFTER UPDATE ON log_entries BEGIN
            INSERT INTO log_entries_fts(log_entries_fts, rowid, ob_number, description, recorded_by, supplemental, site, category, incident_ref)
            VALUES ('delete', old.id, old.ob_number, old.description, old.recorded_by, COALESCE(old.supplemental,''), old.site, old.category, COALESCE(old.incident_ref,''));
            INSERT INTO log_entries_fts(rowid, ob_number, description, recorded_by, supplemental, site, category, incident_ref)
            VALUES (new.id, new.ob_number, new.description, new.recorded_by, COALESCE(new.supplemental,''), new.site, new.category, COALESCE(new.incident_ref,''));
        END;

        CREATE TABLE active_patrols (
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

        CREATE TABLE audit_logs (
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
        CREATE INDEX idx_audit_ts ON audit_logs(id DESC);
    ''')


def import_xlsm(xlsm_path: str, db_path: str):
    os.makedirs(os.path.dirname(db_path), exist_ok=True)
    conn = sqlite3.connect(db_path)
    init_db(conn)

    # Seed operators
    for sid, name, role in CANONICAL_OPERATORS:
        conn.execute(
            'INSERT INTO operators (staff_id, name, display_name, role) VALUES (?, ?, ?, ?)',
            (sid, name, f'{sid} {name}', role)
        )

    # Seed platform settings (including the exact Excel protect/VBA password)
    now_iso = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    settings = [
        ('admin_password', 'AskKenny'),
        ('platform_title', 'CSOC - Security Daily Log 2026'),
        ('ob_prefix', '2026/CSOC/'),
        ('session_timer_minutes', '10'),
        ('source_workbook', os.path.basename(xlsm_path)),
        ('imported_at', now_iso),
    ]
    conn.executemany('INSERT INTO settings (key, value) VALUES (?, ?)', settings)

    print(f'Reading {xlsm_path}...')
    with zipfile.ZipFile(xlsm_path, 'r') as z:
        ss_root = ET.fromstring(z.read('xl/sharedStrings.xml'))
        shared = [
            ''.join(t.text or '' for t in si.iter(f'{NS_MAIN}t'))
            for si in ss_root.findall(f'{NS_MAIN}si')
        ]

        seen_ob = {}
        rows_to_insert = []
        last_valid_date = '2026-01-01'
        max_seq = 0

        with z.open('xl/worksheets/sheet1.xml') as f:
            for event, elem in ET.iterparse(f, events=('end',)):
                if elem.tag.endswith('}row'):
                    rnum = int(elem.attrib.get('r', 0))
                    if rnum >= 3:
                        rv = {}
                        for c in elem:
                            if not c.tag.endswith('}c'):
                                continue
                            col = ''.join(ch for ch in c.attrib.get('r', '') if ch.isalpha())
                            t = c.attrib.get('t', '')
                            s = c.attrib.get('s', '')
                            v_el = c.find(f'{NS_MAIN}v')
                            val = None
                            if v_el is not None and v_el.text is not None:
                                val = shared[int(v_el.text)] if t == 's' else v_el.text
                            if val is not None:
                                rv[col] = (val, t, s)

                        if rv and ('E' in rv or 'A' in rv):
                            warnings = []
                            ob_num = str(rv.get('A', ('', '', ''))[0]).strip()
                            if not ob_num:
                                warnings.append('Missing OB number')
                                ob_num = f'2026/CSOC/ROW{rnum}'
                            else:
                                if ob_num in seen_ob:
                                    warnings.append(f'Duplicate OB number (also row {seen_ob[ob_num]})')
                                else:
                                    seen_ob[ob_num] = rnum
                                if not ob_num.startswith('2026/CSOC/'):
                                    warnings.append(f'Non-standard OB prefix ({ob_num})')
                                m_seq = re.search(r'/(\d+)$', ob_num)
                                if m_seq:
                                    seq_val = int(m_seq.group(1))
                                    # Keep track of realistic max sequence
                                    if seq_val > max_seq:
                                        max_seq = seq_val

                            b_val, b_t, _ = rv.get('B', (None, '', ''))
                            log_date, date_warn = parse_excel_date(b_val, b_t)
                            if date_warn:
                                warnings.append(date_warn)
                            if log_date and log_date.startswith('2026-'):
                                last_valid_date = log_date
                            elif not log_date:
                                log_date = last_valid_date

                            c_val, c_t, _ = rv.get('C', (None, '', ''))
                            time_started, c_warn = parse_excel_time(c_val, c_t)
                            if c_warn:
                                warnings.append(c_warn)

                            d_val, d_t, _ = rv.get('D', (None, '', ''))
                            time_ended, d_warn = parse_excel_time(d_val, d_t)
                            if d_warn:
                                warnings.append(d_warn)

                            desc, _, desc_style = rv.get('E', ('', '', ''))
                            desc = str(desc).strip()

                            raw_op = str(rv.get('F', ('', '', ''))[0]).strip()
                            norm_op = normalize_operator(raw_op)

                            supp = str(rv.get('G', ('', '', ''))[0]).strip()

                            cat, site, is_retro, is_inc, sev, inc_ref, phase = classify_entry(desc, desc_style)

                            warn_str = '; '.join(warnings) if warnings else None

                            rows_to_insert.append((
                                rnum, ob_num, log_date, time_started, time_ended,
                                desc, norm_op, raw_op, supp, site, cat, phase,
                                is_retro, is_inc, sev, inc_ref, 1, warn_str,
                                now_iso, now_iso
                            ))
                    elem.clear()

    print(f'Inserting {len(rows_to_insert)} rows into SQLite...')
    conn.executemany('''
        INSERT INTO log_entries (
            excel_row, ob_number, log_date, time_started, time_ended,
            description, recorded_by, recorded_by_raw, supplemental,
            site, category, phase, is_retroactive, is_incident, severity,
            incident_ref, is_locked, data_warning, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ''', rows_to_insert)

    # Next sequential OB number cleanly continues from max_seq + 1
    conn.execute('INSERT INTO settings (key, value) VALUES (?, ?)', ('next_ob_seq', str(max_seq + 1)))

    # Seed initial migration audit record
    conn.execute('''
        INSERT INTO audit_logs (timestamp, action, actor, reason, after_json)
        VALUES (?, ?, ?, ?, ?)
    ''', (
        now_iso,
        'EXCEL_IMPORT',
        'System Migration',
        f'Imported {len(rows_to_insert)} records from CSOC_-_Security_Daily_Log_2026.xlsm with append-only protection active.',
        f'{{"rows_imported": {len(rows_to_insert)}, "next_ob_seq": {max_seq + 1}}}'
    ))

    conn.commit()
    conn.close()
    print(f'Done! Imported {len(rows_to_insert)} entries. Next OB seq: {max_seq + 1}')


if __name__ == '__main__':
    xlsm = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_XLSM
    db = sys.argv[2] if len(sys.argv) > 2 else DEFAULT_DB
    import_xlsm(xlsm, db)
