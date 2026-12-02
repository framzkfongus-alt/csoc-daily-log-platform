'use strict';

(() => {
  // ==================== APPLICATION STATE ====================
  const state = {
    view: 'ledger',
    bootstrap: null,
    adminToken: sessionStorage.getItem('csoc_admin_token') || null,
    adminActor: sessionStorage.getItem('csoc_admin_actor') || null,
    activeOperator: localStorage.getItem('csoc_operator') || '801495 Kenny',
    theme: localStorage.getItem('csoc_theme') || 'light',
    entries: [],
    totalEntries: 0,
    page: 1,
    limit: 50,
    totalPages: 1,
    filters: {
      q: '',
      site: 'all',
      category: 'all',
      operator: 'all',
      date_from: '',
      date_to: '',
      sort: 'newest',
      retro_only: false,
      incidents_only: false,
      has_supplemental: false,
      warnings_only: false,
      preset: 'all',
    },
    activePatrols: [],
    analytics: null,
    // 10-Min VBA-migrated session/break timer
    timerSeconds: 600,
    timerRunning: false,
    timerInterval: null,
  };

  // Standard CSOC Patrol & SLA Check Roster derived from the 2026 Excel dataset
  const STANDARD_PATROLS = [
    { name: 'Mi MSFT CCTV Live Patrol', site: 'MEGA-i (Mi)', category: 'CCTV Live Patrol' },
    { name: 'Mi CCTV Live Patrol', site: 'MEGA-i (Mi)', category: 'CCTV Live Patrol' },
    { name: 'Mi SLA CCTV Live & Recording Check', site: 'MEGA-i (Mi)', category: 'SLA CCTV Check' },
    { name: 'Plus CCTV Live Patrol', site: 'MEGA Plus', category: 'CCTV Live Patrol' },
    { name: 'Plus MSFT CCTV Live & Recording Check', site: 'MEGA Plus', category: 'SLA CCTV Check' },
    { name: 'Plus Slave Server CCTV Live Patrol', site: 'MEGA Plus', category: 'Slave Server Patrol' },
    { name: 'Plus & One CCTV System Check', site: 'MEGA Plus', category: 'CCTV System Check' },
    { name: 'Two CCTV Live Patrol', site: 'MEGA Two', category: 'CCTV Live Patrol' },
    { name: 'Two SLA CCTV Live & Recording Check', site: 'MEGA Two', category: 'SLA CCTV Check' },
    { name: 'Two Slave Server CCTV Live Patrol', site: 'MEGA Two', category: 'Slave Server Patrol' },
    { name: 'GW CCTV Live Patrol', site: 'MEGA Gateway (GW)', category: 'CCTV Live Patrol' },
    { name: 'GW SLA CCTV Live & Recording Check', site: 'MEGA Gateway (GW)', category: 'SLA CCTV Check' },
    { name: 'IDC CCTV System Check', site: 'IDC / Tower B', category: 'CCTV System Check' },
    { name: 'HKIS CCTV Live Patrol', site: 'HKIS', category: 'CCTV Live Patrol' },
    { name: 'FL CCTV Live Patrol', site: 'FL', category: 'CCTV Live Patrol' },
  ];

  // ==================== HELPERS ====================
  const $ = (id) => document.getElementById(id);

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatDMY(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso || '—';
    const [y, m, d] = iso.split('-');
    return `${d}/${m}/${y}`;
  }

  function currentTimeHHMM() {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function currentDateISO() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function shiftDate(iso, deltaDays) {
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
    return dt.toISOString().slice(0, 10);
  }

  function formatElapsed(startedIso) {
    const diff = Math.max(0, Math.floor((Date.now() - new Date(startedIso).getTime()) / 1000));
    const hrs = Math.floor(diff / 3600);
    const mins = Math.floor((diff % 3600) / 60);
    const secs = diff % 60;
    if (hrs > 0) return `${hrs}h ${String(mins).padStart(2, '0')}m`;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function toast(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.textContent = message;
    $('toast-stack').appendChild(el);
    setTimeout(() => el.remove(), 3800);
  }

  async function api(url, opts = {}) {
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    if (state.adminToken) {
      headers['X-Admin-Token'] = state.adminToken;
    }
    const res = await fetch(url, { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 403 && data.code === 'PROTECTED_LOCKED') {
        clearAdminSession(false);
      }
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function buildFilterQuery(includePaging = true) {
    const p = new URLSearchParams();
    const f = state.filters;
    if (f.ob) p.set('ob', f.ob);
    else if (f.q) p.set('q', f.q);
    if (f.site && f.site !== 'all') p.set('site', f.site);
    if (f.category && f.category !== 'all') p.set('category', f.category);
    if (f.operator && f.operator !== 'all') p.set('operator', f.operator);
    if (f.date_from) p.set('date_from', f.date_from);
    if (f.date_to) p.set('date_to', f.date_to);
    if (f.sort) p.set('sort', f.sort);
    if (f.retro_only) p.set('retro_only', '1');
    if (f.incidents_only) p.set('incidents_only', '1');
    if (f.has_supplemental) p.set('has_supplemental', '1');
    if (f.warnings_only) p.set('warnings_only', '1');
    if (includePaging) {
      p.set('page', String(state.page));
      p.set('limit', String(state.limit));
    }
    return p.toString();
  }

  // ==================== THEME & CLOCK ====================
  function applyTheme(theme) {
    state.theme = theme;
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('csoc_theme', theme);
    $('theme-icon').innerHTML = theme === 'dark' ? '&#9728;' : '&#9790;';
    $('theme-label').textContent = theme === 'dark' ? 'Day Shift Mode' : 'Night Shift Mode';
  }

  function tickClock() {
    const now = new Date();
    const h = now.getHours();
    const hh = String(h).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');
    $('live-clock').textContent = `${hh}:${mm}:${ss}`;
    let shift = 'Day Shift (08–16)';
    if (h < 8) shift = 'Night Shift (00–08)';
    else if (h >= 16) shift = 'Swing Shift (16–24)';
    $('current-shift-label').textContent = shift;

    // Update running patrol stopwatches
    document.querySelectorAll('[data-patrol-started]').forEach((el) => {
      el.textContent = formatElapsed(el.dataset.patrolStarted);
    });
  }

  // ==================== 10-MINUTE SESSION TIMER ====================
  function renderTimer() {
    const mins = Math.floor(state.timerSeconds / 60);
    const secs = state.timerSeconds % 60;
    $('session-timer-display').textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    $('btn-timer-toggle').textContent = state.timerRunning ? 'Stop Timer' : 'Start Break';
    $('timer-box').classList.toggle('timer-warning', state.timerRunning && state.timerSeconds <= 120);
  }

  function toggleTimer() {
    if (state.timerRunning) {
      clearInterval(state.timerInterval);
      state.timerRunning = false;
      toast('10-Minute timer stopped. You can continue working.', 'info');
    } else {
      if (state.timerSeconds <= 0) state.timerSeconds = 600;
      state.timerRunning = true;
      toast('10-Minute session timer started (replaces Excel TakeABreakAndTimer).', 'warn');
      state.timerInterval = setInterval(() => {
        state.timerSeconds -= 1;
        renderTimer();
        if (state.timerSeconds === 60) {
          toast('1 minute remaining on session timer — save any drafts!', 'warn');
        }
        if (state.timerSeconds <= 0) {
          clearInterval(state.timerInterval);
          state.timerRunning = false;
          renderTimer();
          if (state.adminToken) {
            relockAdmin('Session timer expired — VP / SDM Admin mode auto-relocked.');
          } else {
            toast('10-Minute break timer finished. Daily log remains safely synced.', 'success');
          }
        }
      }, 1000);
    }
    renderTimer();
  }

  function resetTimer() {
    clearInterval(state.timerInterval);
    state.timerRunning = false;
    state.timerSeconds = 600;
    renderTimer();
  }

  // ==================== ADMIN PROTECTION STATE ====================
  function updateAdminUI() {
    const unlocked = Boolean(state.adminToken);
    $('admin-banner').hidden = !unlocked;
    if (unlocked) {
      $('admin-actor-name').textContent = state.adminActor || 'VP / SDM';
    }
    const pill = $('protection-pill');
    pill.classList.toggle('unlocked', unlocked);
    $('protection-pill-text').textContent = unlocked ? 'VP / SDM Unlocked' : 'Protected (Append-Only)';
    $('btn-admin-unlock-label').textContent = unlocked ? 'Save & Re-Lock' : 'VP / SDM Unlock';
    incidentRegister.updateAdmin();
  }

  function clearAdminSession(notify = true) {
    state.adminToken = null;
    state.adminActor = null;
    sessionStorage.removeItem('csoc_admin_token');
    sessionStorage.removeItem('csoc_admin_actor');
    updateAdminUI();
    renderLedgerRows();
    if (notify) toast('Log re-locked to Append-Only protection.', 'success');
  }

  async function relockAdmin(customMsg) {
    try {
      await api('/api/admin/lock', { method: 'POST', body: '{}' });
    } catch { /* ignore */ }
    clearAdminSession(false);
    toast(customMsg || 'Save & Re-Lock complete — historical entries are protected.', 'success');
    if (state.view === 'audit') loadAuditView();
  }

  // ==================== BOOTSTRAP ====================
  async function loadBootstrap() {
    const data = await api('/api/bootstrap');
    state.bootstrap = data;
    state.activePatrols = data.active_patrols || [];

    if (!data.admin_unlocked && state.adminToken) {
      clearAdminSession(false);
    }

    // Badges & Next OB
    const totalCount = Number(data.stats.total_entries || 0);
    $('badge-total-logs').textContent = totalCount.toLocaleString();
    $('badge-warnings').textContent = Number(data.stats.total_warnings || 0).toLocaleString();
    $('next-ob-display').textContent = data.next_ob_preview;
    $('composer-ob-tag').textContent = data.next_ob_preview;
    const banner = $('fresh-volume-banner');
    if (banner) banner.hidden = totalCount > 0;

    // Populate operators dropdowns
    const opOptions = data.operators
      .map((op) => `<option value="${esc(op.display_name)}">${esc(op.display_name)}${op.role === 'VP / SDM' ? ' (VP/SDM)' : ''}</option>`)
      .join('');
    $('active-operator-select').innerHTML = opOptions;
    $('active-operator-select').value = data.operators.some((o) => o.display_name === state.activeOperator)
      ? state.activeOperator
      : data.operators[0].display_name;
    state.activeOperator = $('active-operator-select').value;
    $('patrol-operator-label').textContent = state.activeOperator;
    incidentRegister.updateOperator();

    $('filter-operator').innerHTML = `<option value="all">All Operators (17 Normalized)</option>${opOptions}`;
    $('edit-operator').innerHTML = opOptions;

    // Populate sites
    const siteOpts = data.sites.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
    $('f-site').innerHTML = `<option value="Auto">Auto-Detect from Description</option>${siteOpts}`;
    $('filter-site').innerHTML = `<option value="all">All Sites</option>${siteOpts}`;
    $('cp-site').innerHTML = siteOpts;
    $('edit-site').innerHTML = siteOpts;

    // Populate categories
    const catOpts = data.categories.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    $('f-category').innerHTML = `<option value="Auto">Auto-Classify</option>${catOpts}`;
    $('filter-category').innerHTML = `<option value="all">All Categories</option>${catOpts}`;

    // Composer defaults
    if (!$('f-date').value) $('f-date').value = currentDateISO();

    updateAdminUI();
    renderActivePatrolsUI();
    renderStandardPatrolCards();
  }

  // ==================== VIEW SWITCHING ====================
  const VIEW_META = {
    ledger: ['Security Daily Log', 'CSOC 2026 Append-Only Operational Ledger'],
    patrols: ['Quick Patrols & SLA Checks', 'One-click Start / Finish patrol logging with live elapsed tracking'],
    incidents: ['Incident Register', 'CSOC case history and follow-up'],
    analytics: ['Analytics & Shift Handover', '2026 volume trends, 24-hour shift workload, and real-time compliance'],
    audit: ['Audit Trail & Governance', 'VP/SDM unlock history, VBA protection controls, and Excel migration anomalies'],
  };

  function switchView(viewName, incidentNumber) {
    state.view = viewName;
    document.querySelector('.topbar').classList.toggle('topbar-incidents', viewName === 'incidents');
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });
    document.querySelectorAll('.view-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `view-${viewName}`);
    });
    const [title, sub] = VIEW_META[viewName] || ['CSOC Daily Log', ''];
    $('page-title').textContent = title;
    const nextOb = state.bootstrap ? state.bootstrap.next_ob_preview : '';
    $('page-subtitle').innerHTML = `${esc(sub)}<span${viewName === 'incidents' ? ' hidden' : ''}> &middot; Next OB: <span class="mono" id="next-ob-display">${esc(nextOb)}</span></span>`;

    $('sidebar').classList.remove('open');

    if (viewName === 'ledger') loadEntries();
    else if (viewName === 'patrols') renderActivePatrolsUI();
    else if (viewName === 'incidents') incidentRegister.open(incidentNumber);
    else if (viewName === 'analytics') loadAnalyticsView();
    else if (viewName === 'audit') loadAuditView();
  }

  // ==================== LEDGER LOADING & RENDERING ====================
  async function loadEntries() {
    const qs = buildFilterQuery(true);
    const data = await api(`/api/entries?${qs}`);
    state.entries = data.entries;
    state.totalEntries = data.total;
    state.page = data.page;
    state.totalPages = data.total_pages;
    renderLedgerRows();
  }

  function incidentTag(number) {
    const value = String(number);
    return /^INC\d{6,10}$/i.test(value)
      ? `<button type="button" class="tag tag-inc tag-inc-link" data-daily-inc="${esc(value)}">${esc(value)}</button>`
      : `<span class="tag tag-inc">${esc(value)}</span>`;
  }

  function renderLedgerRows() {
    const tbody = $('ledger-tbody');
    const unlocked = Boolean(state.adminToken);

    const startIdx = state.totalEntries === 0 ? 0 : (state.page - 1) * state.limit + 1;
    const endIdx = Math.min(state.totalEntries, state.page * state.limit);
    $('table-count-label').textContent =
      `Showing ${startIdx.toLocaleString()}–${endIdx.toLocaleString()} of ${state.totalEntries.toLocaleString()} matching log entries`;
    $('pagination-info').textContent = `Page ${state.page.toLocaleString()} of ${state.totalPages.toLocaleString()}`;
    $('btn-prev-page').disabled = state.page <= 1;
    $('btn-next-page').disabled = state.page >= state.totalPages;

    if (!state.entries.length) {
      tbody.innerHTML = `<tr><td colspan="8" class="empty-state">No log entries match your current search or filters.</td></tr>`;
      return;
    }

    tbody.innerHTML = state.entries.map((e) => {
      const rowCls = [
        e.is_incident ? 'row-incident' : '',
        e.is_retroactive ? 'row-retro' : '',
      ].filter(Boolean).join(' ');

      const tags = [];
      tags.push(`<span class="tag tag-site">${esc(e.site)}</span>`);
      tags.push(`<span class="tag">${esc(e.category)}</span>`);
      if (e.is_retroactive) tags.push(`<span class="tag tag-retro">補錄 Retroactive</span>`);
      if (e.incident_ref) tags.push(incidentTag(e.incident_ref));
      else if (e.is_incident) tags.push(`<span class="tag tag-inc">Incident</span>`);
      if (e.data_warning) tags.push(`<span class="tag tag-warn" title="${esc(e.data_warning)}">&#9888; ${esc(e.data_warning)}</span>`);

      const rawDiff = e.recorded_by_raw && e.recorded_by_raw !== e.recorded_by
        ? `<div class="op-raw-hint" title="Original Excel text">Excel: ${esc(e.recorded_by_raw)}</div>`
        : '';

      const actionHtml = unlocked
        ? `
          <button type="button" class="btn-row" data-supp-id="${e.id}" title="Append Supplemental Note">+ Note</button>
          <button type="button" class="btn-row btn-row-edit" data-edit-id="${e.id}" title="VP/SDM Admin Edit">Edit</button>
        `
        : `
          <button type="button" class="btn-row" data-supp-id="${e.id}" title="Append Supplemental Note">+ Note</button>
          <span class="lock-icon-cell" title="Locked (Append-Only). Use VP/SDM Unlock to modify.">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
          </span>
        `;

      return `
        <tr class="${rowCls}" data-id="${e.id}">
          <td class="ob-cell">${esc(e.ob_number)}</td>
          <td class="date-cell">${esc(formatDMY(e.log_date))}</td>
          <td class="time-cell">${esc(e.time_started || '—')}</td>
          <td class="time-cell">${esc(e.time_ended || '—')}</td>
          <td>
            <div class="desc-text">${esc(e.description)}</div>
            <div class="tag-row">${tags.join('')}</div>
          </td>
          <td>
            <div class="op-name">${esc(e.recorded_by)}</div>
            ${rawDiff}
          </td>
          <td class="supp-text">${e.supplemental ? esc(e.supplemental) : '<span style="color:var(--ink-muted)">—</span>'}</td>
          <td><div class="row-actions">${actionHtml}</div></td>
        </tr>
      `;
    }).join('');
  }

  // ==================== COMPOSER & TEMPLATES ====================
  function applyTemplate(tplKey) {
    const op = state.activeOperator;
    const now = currentTimeHHMM();
    $('f-date').value = currentDateISO();
    $('f-start').value = '';
    $('f-end').value = '';
    $('f-incident').checked = false;
    $('f-site').value = 'Auto';
    $('f-category').value = 'Auto';

    const map = {
      'mi-msft-start': { start: now, site: 'MEGA-i (Mi)', cat: 'CCTV Live Patrol', desc: `Mi MSFT CCTV Live Patrol Started by ${op}` },
      'mi-msft-end': { end: now, site: 'MEGA-i (Mi)', cat: 'CCTV Live Patrol', desc: `Mi MSFT CCTV Live Patrol Finished by ${op}` },
      'plus-patrol-start': { start: now, site: 'MEGA Plus', cat: 'CCTV Live Patrol', desc: `Plus CCTV Live Patrol Started by ${op}` },
      'two-sla-start': { start: now, site: 'MEGA Two', cat: 'SLA CCTV Check', desc: `Two SLA CCTV Live & Recording Check Started by ${op}` },
      'gw-sla-start': { start: now, site: 'MEGA Gateway (GW)', cat: 'SLA CCTV Check', desc: `GW SLA CCTV Live & Recording Check Started by ${op}` },
      'idc-sys-start': { start: now, site: 'IDC / Tower B', cat: 'CCTV System Check', desc: `IDC CCTV System Check Started by ${op}` },
      'tower-b': { start: now, site: 'IDC / Tower B', cat: 'Guardhouse Inspection', desc: `IDC inspected Tower B guardhouse at ${now}, Sanfield guard [Name (Tel)] was on post` },
      'periodic': { start: now, site: 'MEGA One', cat: 'Periodic Guard Report', desc: `One [Staff ID] reports periodically` },
      'fire-link': { start: now, site: 'MEGA-i (Mi)', cat: 'Fire System', desc: `CSOC - Mi Fire Link enable from Lik On`, inc: true },
      'incident': { start: now, site: 'Auto', cat: 'Incident / Fault', desc: `INC00_____ : [Site / Camera / Fault description]`, inc: true },
    };

    const tpl = map[tplKey];
    if (!tpl) return;
    if (tpl.start) $('f-start').value = tpl.start;
    if (tpl.end) $('f-end').value = tpl.end;
    if (tpl.site) $('f-site').value = tpl.site;
    if (tpl.cat) $('f-category').value = tpl.cat;
    $('f-desc').value = tpl.desc;
    $('f-incident').checked = Boolean(tpl.inc);
    $('f-desc').focus();
  }

  async function handleSubmitEntry(ev) {
    ev.preventDefault();
    const payload = {
      log_date: $('f-date').value,
      time_started: $('f-start').value || null,
      time_ended: $('f-end').value || null,
      site: $('f-site').value,
      category: $('f-category').value,
      description: $('f-desc').value.trim(),
      supplemental: $('f-supp').value.trim(),
      recorded_by: state.activeOperator,
      is_retroactive: $('f-retro').checked,
      retro_time: $('f-retro-time').value || '',
      is_incident: $('f-incident').checked,
    };

    if (!payload.description) return;
    try {
      const res = await api('/api/entries', { method: 'POST', body: JSON.stringify(payload) });
      toast(`Committed & Locked ${res.entry.ob_number}`, 'success');
      $('f-desc').value = '';
      $('f-supp').value = '';
      $('f-start').value = '';
      $('f-end').value = '';
      $('f-retro').checked = false;
      $('f-incident').checked = false;
      $('retro-time-wrap').hidden = true;
      $('composer-card').classList.remove('is-retro-mode');
      $('next-ob-display').textContent = res.next_ob_preview;
      $('composer-ob-tag').textContent = res.next_ob_preview;
      if (state.bootstrap) {
        state.bootstrap.next_ob_preview = res.next_ob_preview;
        state.bootstrap.stats.total_entries += 1;
        $('badge-total-logs').textContent = state.bootstrap.stats.total_entries.toLocaleString();
        if (res.entry.is_incident) {
          state.bootstrap.stats.total_incidents += 1;
        }
      }
      state.page = 1;
      await loadEntries();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // ==================== ACTIVE PATROLS ====================
  function renderActivePatrolsUI() {
    const list = state.activePatrols || [];
    const badge = $('badge-active-patrols');
    badge.hidden = list.length === 0;
    badge.textContent = String(list.length);
    $('active-patrols-count').textContent = `${list.length} running`;

    // Ribbon on Ledger view
    const ribbon = $('active-patrols-ribbon');
    ribbon.hidden = list.length === 0;
    $('ribbon-patrol-items').innerHTML = list.map((p) => `
      <div class="ribbon-chip">
        <strong>${esc(p.patrol_name)}</strong>
        <span class="ribbon-elapsed" data-patrol-started="${esc(p.started_at)}">${formatElapsed(p.started_at)}</span>
        <button type="button" class="btn btn-sm btn-primary" data-finish-patrol="${p.id}">Finish</button>
      </div>
    `).join('');

    // Full Active Patrols list on Patrols view
    const container = $('active-patrols-list');
    if (!list.length) {
      container.innerHTML = `<div class="empty-state">No patrols currently running. Click <strong>Start</strong> on any patrol below to log a real-time Started OB entry.</div>`;
    } else {
      container.innerHTML = list.map((p) => `
        <div class="patrol-active-card">
          <div>
            <div style="font-weight:700;font-size:14px;">${esc(p.patrol_name)}</div>
            <div style="font-size:12px;color:var(--ink-secondary);margin-top:3px;">
              <span class="mono">${esc(p.start_ob_number)}</span> &middot; Started <strong>${esc(p.time_started)}</strong> by ${esc(p.operator)} &middot; ${esc(p.site)}
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:10px;">
            <span class="ribbon-elapsed" style="font-size:15px;" data-patrol-started="${esc(p.started_at)}">${formatElapsed(p.started_at)}</span>
            <button type="button" class="btn btn-primary btn-sm" data-finish-patrol="${p.id}">Finish &amp; Log</button>
          </div>
        </div>
      `).join('');
    }
  }

  function renderStandardPatrolCards() {
    $('patrol-preset-grid').innerHTML = STANDARD_PATROLS.map((p, i) => `
      <div class="patrol-preset-card">
        <div>
          <div class="patrol-preset-name">${esc(p.name)}</div>
          <div class="patrol-preset-meta">
            <span class="tag tag-site">${esc(p.site)}</span>
            <span class="tag">${esc(p.category)}</span>
          </div>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" data-start-preset="${i}">
          &#9654; Start Patrol
        </button>
      </div>
    `).join('');
  }

  async function startPatrol(patrolName, site, category) {
    try {
      const res = await api('/api/patrols/start', {
        method: 'POST',
        body: JSON.stringify({
          patrol_name: patrolName,
          site,
          category,
          operator: state.activeOperator,
          log_date: currentDateISO(),
          time_started: currentTimeHHMM(),
        }),
      });
      state.activePatrols.unshift(res.patrol);
      $('next-ob-display').textContent = res.next_ob_preview;
      $('composer-ob-tag').textContent = res.next_ob_preview;
      if (state.bootstrap) {
        state.bootstrap.next_ob_preview = res.next_ob_preview;
        state.bootstrap.stats.total_entries += 1;
        $('badge-total-logs').textContent = state.bootstrap.stats.total_entries.toLocaleString();
      }
      renderActivePatrolsUI();
      toast(`Started patrol — Logged ${res.entry.ob_number}`, 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function finishPatrol(patrolId) {
    try {
      const res = await api(`/api/patrols/${patrolId}/finish`, {
        method: 'POST',
        body: JSON.stringify({
          operator: state.activeOperator,
          log_date: currentDateISO(),
          time_ended: currentTimeHHMM(),
        }),
      });
      state.activePatrols = state.activePatrols.filter((p) => p.id !== Number(patrolId));
      $('next-ob-display').textContent = res.next_ob_preview;
      $('composer-ob-tag').textContent = res.next_ob_preview;
      if (state.bootstrap) {
        state.bootstrap.next_ob_preview = res.next_ob_preview;
        state.bootstrap.stats.total_entries += 1;
        $('badge-total-logs').textContent = state.bootstrap.stats.total_entries.toLocaleString();
      }
      renderActivePatrolsUI();
      if (state.view === 'ledger') loadEntries();
      toast(`Patrol finished — Logged ${res.entry.ob_number}`, 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // ==================== INCIDENTS VIEW ====================
  async function loadIncidentAlerts() {
    const data = await api('/api/entries?incidents_only=1&limit=100&sort=newest');
    const container = $('incident-list');
    if (!data.entries.length) {
      container.innerHTML = `<div class="empty-state">No incidents or equipment faults logged.</div>`;
      return;
    }
    container.innerHTML = data.entries.map((e) => `
      <article class="incident-card sev-${esc(e.severity)}">
        <div class="incident-top">
          <div class="incident-meta">
            <span class="mono" style="font-weight:700;">${esc(e.ob_number)}</span>
            ${e.incident_ref ? incidentTag(e.incident_ref) : `<span class="tag tag-inc">${esc(e.category)}</span>`}
            <span class="tag tag-site">${esc(e.site)}</span>
            <span class="mono" style="font-size:12px;color:var(--ink-secondary);">${esc(formatDMY(e.log_date))} ${esc(e.time_started || e.time_ended || '')}</span>
            <span style="font-size:12px;color:var(--ink-muted);">by ${esc(e.recorded_by)}</span>
          </div>
          <div class="row-actions">
            <button type="button" class="btn btn-sm btn-secondary" data-supp-id="${e.id}">+ Add Follow-Up</button>
            ${state.adminToken ? `<button type="button" class="btn btn-sm btn-ghost" data-edit-id="${e.id}">Edit</button>` : ''}
          </div>
        </div>
        <div class="incident-desc">${esc(e.description)}</div>
        ${e.supplemental ? `<div class="incident-supp"><strong>Supplemental / Response:</strong>\n${esc(e.supplemental)}</div>` : ''}
      </article>
    `).join('');
  }

  // ==================== ANALYTICS & HANDOVER VIEW ====================
  async function loadAnalyticsView() {
    const range = $('analytics-range').value;
    let dateFrom = '2026-01-01';
    let dateTo = '2026-12-31';
    if (range === 'nov') { dateFrom = '2026-11-01'; dateTo = '2026-11-30'; }
    else if (range === 'q4') { dateFrom = '2026-10-01'; dateTo = '2026-12-31'; }
    else if (range === 'q3') { dateFrom = '2026-07-01'; dateTo = '2026-09-30'; }

    const data = await api(`/api/analytics?date_from=${dateFrom}&date_to=${dateTo}`);
    state.analytics = data;

    const s = data.summary;
    const total = Number(s.total || 0);
    const retro = Number(s.retroactive || 0);
    const realtimePct = total > 0 ? (((total - retro) / total) * 100).toFixed(1) : '100.0';
    const avgPerDay = s.active_days > 0 ? (total / s.active_days).toFixed(1) : '0';

    $('analytics-kpis').innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">Total Logged Events</div>
        <div class="kpi-value">${total.toLocaleString()}</div>
        <div class="kpi-sub">${s.active_days} active operational days</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Daily Average</div>
        <div class="kpi-value">${avgPerDay}</div>
        <div class="kpi-sub">entries per 24h cycle</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Real-Time Compliance</div>
        <div class="kpi-value" style="color:var(--teal);">${realtimePct}%</div>
        <div class="kpi-sub">${retro.toLocaleString()} retroactive (補錄)</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Incidents &amp; Fire Links</div>
        <div class="kpi-value" style="color:var(--crimson);">${Number(s.incidents || 0).toLocaleString()}</div>
        <div class="kpi-sub">${Number(s.with_supplemental || 0).toLocaleString()} with follow-up notes</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Excel Anomalies Caught</div>
        <div class="kpi-value" style="color:var(--amber);">${Number(s.warnings || 0).toLocaleString()}</div>
        <div class="kpi-sub">bad dates &amp; duplicate OBs</div>
      </div>
    `;

    renderDailyChart(data.daily_series);
    renderHourlyChart(data.by_hour);
    renderSiteBars(data.by_site, total);
    renderHandoverBrief(data.handover);
    renderOperatorTable(data.by_operator);
  }

  function renderDailyChart(series) {
    const el = $('chart-daily');
    if (!series.length) {
      el.innerHTML = `<div class="empty-state">No data in range</div>`;
      return;
    }
    const maxVal = Math.max(...series.map((d) => d.total), 10);
    const W = 560, H = 200, padL = 36, padR = 10, padT = 14, padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const barW = Math.max(4, plotW / series.length - 3);

    const bars = series.map((d, i) => {
      const x = padL + i * (plotW / series.length) + 1.5;
      const totalH = (d.total / maxVal) * plotH;
      const retroH = (d.retroactive / maxVal) * plotH;
      const rtH = Math.max(0, totalH - retroH);
      const yTop = padT + plotH - totalH;
      const yRetro = padT + plotH - retroH;
      const showLabel = i === 0 || i === series.length - 1 || i % Math.ceil(series.length / 6) === 0;
      return `
        <g>
          <title>${d.date}: ${d.total} total (${d.retroactive} retroactive, ${d.incidents} incidents)</title>
          <rect x="${x.toFixed(1)}" y="${yTop.toFixed(1)}" width="${barW.toFixed(1)}" height="${rtH.toFixed(1)}" rx="2" fill="var(--accent)" opacity="0.88" />
          ${retroH > 0 ? `<rect x="${x.toFixed(1)}" y="${yRetro.toFixed(1)}" width="${barW.toFixed(1)}" height="${retroH.toFixed(1)}" rx="1" fill="var(--crimson)" opacity="0.9" />` : ''}
          ${showLabel ? `<text x="${(x + barW / 2).toFixed(1)}" y="${H - 7}" text-anchor="middle" font-size="9.5" fill="var(--ink-muted)" font-family="var(--font-mono)">${d.date.slice(5)}</text>` : ''}
        </g>
      `;
    }).join('');

    const gridLines = [0, 0.5, 1].map((frac) => {
      const y = padT + plotH * (1 - frac);
      const val = Math.round(maxVal * frac);
      return `
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 3" />
        <text x="${padL - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" font-size="9.5" fill="var(--ink-muted)" font-family="var(--font-mono)">${val}</text>
      `;
    }).join('');

    el.innerHTML = `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${gridLines}${bars}</svg>`;
  }

  function renderHourlyChart(hours) {
    const el = $('chart-hourly');
    const counts = Array.from({ length: 24 }, (_, h) => {
      const found = hours.find((x) => Number(x.hour) === h);
      return found ? found.count : 0;
    });
    const maxVal = Math.max(...counts, 10);
    const W = 560, H = 200, padL = 38, padR = 10, padT = 16, padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const barW = plotW / 24 - 4;

    // Shift bands background
    const bandW = plotW / 3;
    const bands = `
      <rect x="${padL}" y="${padT}" width="${bandW}" height="${plotH}" fill="var(--accent-soft)" opacity="0.45" />
      <rect x="${padL + bandW}" y="${padT}" width="${bandW}" height="${plotH}" fill="transparent" />
      <rect x="${padL + bandW * 2}" y="${padT}" width="${bandW}" height="${plotH}" fill="var(--teal-soft)" opacity="0.45" />
      <text x="${padL + bandW / 2}" y="${padT + 11}" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--ink-muted)">NIGHT 00–08</text>
      <text x="${padL + bandW * 1.5}" y="${padT + 11}" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--ink-muted)">DAY 08–16</text>
      <text x="${padL + bandW * 2.5}" y="${padT + 11}" text-anchor="middle" font-size="9.5" font-weight="600" fill="var(--ink-muted)">SWING 16–24</text>
    `;

    const bars = counts.map((cnt, h) => {
      const x = padL + h * (plotW / 24) + 2;
      const bh = (cnt / maxVal) * (plotH - 16);
      const y = padT + plotH - bh;
      const fill = h < 8 ? 'var(--accent)' : (h < 16 ? '#0284c7' : 'var(--teal)');
      return `
        <g>
          <title>${String(h).padStart(2, '0')}:00 — ${cnt.toLocaleString()} entries</title>
          <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="${fill}" />
          ${h % 3 === 0 ? `<text x="${(x + barW / 2).toFixed(1)}" y="${H - 7}" text-anchor="middle" font-size="9.5" fill="var(--ink-muted)" font-family="var(--font-mono)">${String(h).padStart(2, '0')}</text>` : ''}
        </g>
      `;
    }).join('');

    el.innerHTML = `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${bands}${bars}</svg>`;
  }

  function renderSiteBars(sites, total) {
    const maxCnt = Math.max(...sites.map((s) => s.count), 1);
    $('chart-sites').innerHTML = sites.map((s) => {
      const pct = total > 0 ? ((s.count / total) * 100).toFixed(1) : '0.0';
      const w = ((s.count / maxCnt) * 100).toFixed(1);
      return `
        <div class="bar-row">
          <div class="bar-row-head">
            <strong>${esc(s.site)}</strong>
            <span class="mono" style="color:var(--ink-secondary);">${s.count.toLocaleString()} (${pct}%)${s.incidents ? ` &middot; <span style="color:var(--crimson)">${s.incidents} inc</span>` : ''}</span>
          </div>
          <div class="bar-track"><div class="bar-fill" style="width:${w}%"></div></div>
        </div>
      `;
    }).join('');
  }

  function renderHandoverBrief(h) {
    $('handover-date-label').textContent = `Latest logged day: ${formatDMY(h.latest_date)}`;
    const recentHtml = (h.recent_incidents || []).slice(0, 4).map((inc) => `
      <div style="padding:7px 9px;border-radius:6px;background:var(--bg-elevated);border:1px solid var(--border);font-size:12px;">
        <span class="mono" style="font-weight:700;">${esc(inc.ob_number)}</span>
        <span style="color:var(--ink-muted);">(${esc(formatDMY(inc.log_date))})</span> — ${esc(inc.description)}
      </div>
    `).join('');

    $('handover-brief').innerHTML = `
      <div class="handover-stats">
        <div class="handover-stat"><strong>${h.total}</strong><span>Entries</span></div>
        <div class="handover-stat"><strong>${h.operators_on_duty}</strong><span>Operators</span></div>
        <div class="handover-stat"><strong style="color:var(--crimson)">${h.retroactive}</strong><span>補錄 Retro</span></div>
        <div class="handover-stat"><strong style="color:var(--teal)">${state.activePatrols.length}</strong><span>Active Patrols</span></div>
      </div>
      <div style="font-size:12px;font-weight:700;color:var(--ink-secondary);margin-top:4px;">Latest Logged Incidents &amp; Fire Events</div>
      ${recentHtml || '<div style="color:var(--ink-muted);font-size:12.5px;">No open incidents recorded.</div>'}
    `;
  }

  function renderOperatorTable(rows) {
    $('analytics-operator-tbody').innerHTML = rows.map((r) => {
      const rtPct = r.total > 0 ? (((r.total - r.retroactive) / r.total) * 100).toFixed(1) : '100.0';
      return `
        <tr>
          <td><strong>${esc(r.operator)}</strong></td>
          <td class="mono">${r.total.toLocaleString()}</td>
          <td class="mono" style="color:${r.retroactive > 0 ? 'var(--crimson)' : 'var(--ink-muted)'};">${r.retroactive.toLocaleString()}</td>
          <td>
            <div class="compliance-meter">
              <div class="compliance-track"><div class="compliance-fill" style="width:${rtPct}%"></div></div>
              <span class="mono" style="font-size:12px;">${rtPct}%</span>
            </div>
          </td>
          <td class="mono">${r.incidents}</td>
        </tr>
      `;
    }).join('');
  }

  // ==================== AUDIT & GOVERNANCE VIEW ====================
  async function loadAuditView() {
    const data = await api('/api/audit?limit=120');
    $('anomaly-total-label').textContent = Number(data.anomaly_count).toLocaleString();

    $('anomaly-list').innerHTML = data.anomalies.slice(0, 30).map((a) => `
      <div class="anomaly-item">
        <div>
          <span class="mono" style="font-weight:700;">${esc(a.ob_number)}</span>
          <span style="color:var(--ink-muted);font-size:11.5px;">(Excel row ${a.excel_row || '—'} &middot; ${esc(formatDMY(a.log_date))})</span>
          <div style="color:var(--amber);font-weight:600;margin-top:2px;">&#9888; ${esc(a.data_warning)}</div>
          <div style="color:var(--ink-secondary);margin-top:2px;">${esc(a.description.slice(0, 95))}</div>
        </div>
        ${state.adminToken ? `<button type="button" class="btn-row btn-row-edit" data-edit-id="${a.id}">Fix</button>` : ''}
      </div>
    `).join('');

    $('audit-tbody').innerHTML = data.audit_logs.map((l) => {
      let badgeCls = '';
      if (l.action.includes('UNLOCKED') || l.action.includes('LOCKED')) badgeCls = 'action-unlock';
      else if (l.action.includes('FAILED') || l.action.includes('DELETED')) badgeCls = 'action-fail';
      else if (l.action.includes('CREATED') || l.action.includes('PATROL')) badgeCls = 'action-create';
      else if (l.action.includes('EDITED') || l.action.includes('SUPPLEMENTAL')) badgeCls = 'action-edit';

      return `
        <tr>
          <td class="mono" style="font-size:11.5px;white-space:nowrap;">${esc(l.timestamp.replace('T', ' ').replace('Z', ''))}</td>
          <td><span class="audit-badge ${badgeCls}">${esc(l.action)}</span></td>
          <td style="font-size:12.5px;font-weight:500;">${esc(l.actor)}</td>
          <td class="mono" style="font-size:12px;">${esc(l.ob_number || '—')}</td>
          <td style="font-size:12.5px;color:var(--ink-secondary);">${esc(l.reason || '—')}</td>
        </tr>
      `;
    }).join('');
  }

  // ==================== MODALS ====================
  function openModal(id) {
    $(id).hidden = false;
    const firstInput = $(id).querySelector('input:not([type="hidden"]), textarea');
    if (firstInput) setTimeout(() => firstInput.focus(), 40);
  }

  function closeModal(id) {
    $(id).hidden = true;
  }

  async function openSupplementalModal(entryId) {
    const entry = state.entries.find((e) => e.id === Number(entryId))
      || (await api(`/api/entries?q=&limit=1`)).entries[0];
    $('supp-entry-id').value = String(entryId);
    $('supp-note-input').value = '';
    $('supp-context').innerHTML = entry
      ? `<div><strong class="mono">${esc(entry.ob_number)}</strong> &middot; ${esc(formatDMY(entry.log_date))}</div><div style="margin-top:4px;color:var(--ink-secondary);">${esc(entry.description)}</div>`
      : `Entry #${entryId}`;
    openModal('modal-supplemental');
  }

  async function openEditModal(entryId) {
    if (!state.adminToken) {
      openModal('modal-unlock');
      return;
    }
    let entry = state.entries.find((e) => e.id === Number(entryId));
    if (!entry) {
      // Fetch fresh list if opened from Audit/Incidents view
      const auditData = await api('/api/audit?limit=120');
      entry = auditData.anomalies.find((a) => a.id === Number(entryId));
    }
    if (!entry) {
      const incData = await api('/api/entries?incidents_only=1&limit=100');
      entry = incData.entries.find((a) => a.id === Number(entryId));
    }
    if (!entry) return toast('Unable to load entry for editing.', 'error');

    $('edit-id').value = String(entry.id);
    $('edit-ob').value = entry.ob_number || '';
    $('edit-date').value = entry.log_date || '';
    $('edit-start').value = entry.time_started || '';
    $('edit-end').value = entry.time_ended || '';
    $('edit-operator').value = entry.recorded_by || state.activeOperator;
    $('edit-site').value = entry.site || 'CSOC / General';
    $('edit-desc').value = entry.description || '';
    $('edit-supp').value = entry.supplemental || '';
    $('edit-retro').checked = Boolean(entry.is_retroactive);
    $('edit-incident').checked = Boolean(entry.is_incident);
    $('edit-clear-warn-wrap').hidden = !entry.data_warning;
    $('edit-clear-warning').checked = Boolean(entry.data_warning);
    $('edit-reason').value = '';
    $('edit-error').hidden = true;
    openModal('modal-edit');
  }

  function resetLedgerFilters(ob = '') {
    state.filters = {
      q: ob, ob, site: 'all', category: 'all', operator: 'all',
      date_from: '', date_to: '', sort: 'newest',
      retro_only: false, incidents_only: false, has_supplemental: false, warnings_only: false, preset: 'all',
    };
    $('filter-q').value = ob;
    $('filter-date-from').value = '';
    $('filter-date-to').value = '';
    $('filter-site').value = 'all';
    $('filter-category').value = 'all';
    $('filter-operator').value = 'all';
    $('filter-sort').value = 'newest';
    document.querySelectorAll('.chip-filter').forEach((c) => c.classList.remove('active'));
    document.querySelectorAll('.preset-btn').forEach((b) => b.classList.toggle('active', b.dataset.preset === 'all'));
    state.page = 1;
  }

  function openDailyLog(ob) {
    resetLedgerFilters(ob);
    switchView('ledger');
  }

  // ==================== EVENT BINDINGS ====================
  function bindEvents() {
    // Navigation
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    $('btn-mobile-menu').addEventListener('click', () => {
      $('sidebar').classList.toggle('open');
    });

    // Active operator selector
    $('active-operator-select').addEventListener('change', (e) => {
      state.activeOperator = e.target.value;
      localStorage.setItem('csoc_operator', state.activeOperator);
      $('patrol-operator-label').textContent = state.activeOperator;
      incidentRegister.updateOperator();
      toast(`Active operator set to ${state.activeOperator}`, 'info');
    });

    // Theme toggle
    $('btn-theme-toggle').addEventListener('click', () => {
      applyTheme(state.theme === 'dark' ? 'light' : 'dark');
    });

    // 10-Min Timer
    $('btn-timer-toggle').addEventListener('click', toggleTimer);
    $('btn-timer-reset').addEventListener('click', resetTimer);

    // VP / SDM Unlock & Re-Lock buttons
    $('btn-admin-unlock').addEventListener('click', () => {
      if (state.adminToken) {
        relockAdmin();
      } else {
        $('unlock-password').value = '';
        $('unlock-error').hidden = true;
        openModal('modal-unlock');
      }
    });
    $('btn-banner-relock').addEventListener('click', () => relockAdmin());

    // Unlock Form submit
    $('form-unlock').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('unlock-error').hidden = true;
      try {
        const res = await api('/api/admin/unlock', {
          method: 'POST',
          body: JSON.stringify({
            password: $('unlock-password').value,
            actor: state.activeOperator,
          }),
        });
        state.adminToken = res.token;
        state.adminActor = res.actor;
        sessionStorage.setItem('csoc_admin_token', res.token);
        sessionStorage.setItem('csoc_admin_actor', res.actor);
        closeModal('modal-unlock');
        updateAdminUI();
        renderLedgerRows();
        if (state.view === 'audit') loadAuditView();
        if (state.view === 'incidents') loadIncidentAlerts();
        toast(res.message, 'warn');
      } catch (err) {
        $('unlock-error').textContent = err.message;
        $('unlock-error').hidden = false;
      }
    });

    // Composer toggle, templates, now buttons, retro mode, submit
    $('btn-toggle-composer').addEventListener('click', () => {
      const collapsed = $('composer-body').classList.toggle('collapsed');
      $('btn-toggle-composer').textContent = collapsed ? 'Expand' : 'Collapse';
    });

    $('template-bar').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tpl]');
      if (btn) applyTemplate(btn.dataset.tpl);
    });

    document.querySelectorAll('[data-now]').forEach((btn) => {
      btn.addEventListener('click', () => {
        $(btn.dataset.now).value = currentTimeHHMM();
      });
    });

    $('f-retro').addEventListener('change', (e) => {
      $('retro-time-wrap').hidden = !e.target.checked;
      $('composer-card').classList.toggle('is-retro-mode', e.target.checked);
    });

    $('btn-clear-form').addEventListener('click', () => {
      $('entry-form').reset();
      $('f-date').value = currentDateISO();
      $('retro-time-wrap').hidden = true;
      $('composer-card').classList.remove('is-retro-mode');
    });

    $('entry-form').addEventListener('submit', handleSubmitEntry);

    // Search & Filters
    let searchTimer = null;
    $('filter-q').addEventListener('input', (e) => {
      clearTimeout(searchTimer);
      state.filters.ob = '';
      state.filters.q = e.target.value.trim();
      state.page = 1;
      searchTimer = setTimeout(() => {
        loadEntries();
      }, 220);
    });

    document.querySelectorAll('.preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.preset-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const latest = state.bootstrap?.stats?.latest_date || '2026-11-19';
        const preset = btn.dataset.preset;
        state.filters.preset = preset;
        if (preset === 'all') {
          state.filters.date_from = '';
          state.filters.date_to = '';
        } else if (preset === 'latest') {
          state.filters.date_from = latest;
          state.filters.date_to = latest;
        } else if (preset === '7d') {
          state.filters.date_from = shiftDate(latest, -6);
          state.filters.date_to = latest;
        } else if (preset === 'month') {
          state.filters.date_from = '2026-11-01';
          state.filters.date_to = '2026-11-30';
        }
        $('filter-date-from').value = state.filters.date_from;
        $('filter-date-to').value = state.filters.date_to;
        state.page = 1;
        loadEntries();
      });
    });

    ['filter-date-from', 'filter-date-to', 'filter-site', 'filter-category', 'filter-operator', 'filter-sort'].forEach((id) => {
      $(id).addEventListener('change', () => {
        state.filters.date_from = $('filter-date-from').value;
        state.filters.date_to = $('filter-date-to').value;
        state.filters.site = $('filter-site').value;
        state.filters.category = $('filter-category').value;
        state.filters.operator = $('filter-operator').value;
        state.filters.sort = $('filter-sort').value;
        state.page = 1;
        loadEntries();
      });
    });

    document.querySelectorAll('.chip-filter').forEach((chip) => {
      chip.addEventListener('click', () => {
        const flag = chip.dataset.flag;
        state.filters[flag] = !state.filters[flag];
        chip.classList.toggle('active', state.filters[flag]);
        state.page = 1;
        loadEntries();
      });
    });

    $('btn-reset-filters').addEventListener('click', () => { resetLedgerFilters(); loadEntries(); });

    // Pagination
    $('page-size-select').addEventListener('change', (e) => {
      state.limit = Number(e.target.value);
      state.page = 1;
      loadEntries();
    });
    $('btn-prev-page').addEventListener('click', () => {
      if (state.page > 1) { state.page -= 1; loadEntries(); }
    });
    $('btn-next-page').addEventListener('click', () => {
      if (state.page < state.totalPages) { state.page += 1; loadEntries(); }
    });

    // Export buttons
    $('btn-export-csv').addEventListener('click', () => {
      const qs = buildFilterQuery(false);
      window.location.href = `/api/export/csv?${qs}`;
      toast('Downloading filtered Daily Log CSV (UTF-8)...', 'info');
    });
    $('btn-export-excel').addEventListener('click', () => {
      const qs = buildFilterQuery(false);
      window.location.href = `/api/export/excel?${qs}`;
      toast('Downloading CSOC formatted Excel (.xls)...', 'info');
    });

    // Delegated clicks (Supplemental, Edit, Start/Finish Patrol)
    document.body.addEventListener('click', (e) => {
      const inc = e.target.closest('[data-daily-inc]');
      if (inc) return switchView('incidents', inc.dataset.dailyInc);

      const suppBtn = e.target.closest('[data-supp-id]');
      if (suppBtn) return openSupplementalModal(suppBtn.dataset.suppId);

      const editBtn = e.target.closest('[data-edit-id]');
      if (editBtn) return openEditModal(editBtn.dataset.editId);

      const startPresetBtn = e.target.closest('[data-start-preset]');
      if (startPresetBtn) {
        const p = STANDARD_PATROLS[Number(startPresetBtn.dataset.startPreset)];
        if (p) return startPatrol(p.name, p.site, p.category);
      }

      const finishBtn = e.target.closest('[data-finish-patrol]');
      if (finishBtn) return finishPatrol(finishBtn.dataset.finishPatrol);

      const closeBtn = e.target.closest('[data-close]');
      if (closeBtn) return closeModal(closeBtn.dataset.close);
    });

    // Close modal on backdrop click or ESC
    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.addEventListener('click', (e) => {
        if (e.target === bd) bd.hidden = true;
      });
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal-backdrop').forEach((bd) => { bd.hidden = true; });
      }
    });

    // Custom patrol launcher
    $('custom-patrol-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $('cp-name').value.trim();
      if (!name) return;
      await startPatrol(name, $('cp-site').value, $('cp-cat').value);
      $('cp-name').value = '';
    });

    // Supplemental Modal submit
    $('form-supplemental').addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = $('supp-entry-id').value;
      const note = $('supp-note-input').value.trim();
      if (!note) return;
      try {
        await api(`/api/entries/${id}/supplemental`, {
          method: 'POST',
          body: JSON.stringify({ note, actor: state.activeOperator }),
        });
        closeModal('modal-supplemental');
        toast('Supplemental note appended and audited.', 'success');
        if (state.view === 'ledger') loadEntries();
        if (state.view === 'incidents') loadIncidentAlerts();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    // Edit Modal submit & Delete
    $('form-edit').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('edit-error').hidden = true;
      const id = $('edit-id').value;
      try {
        await api(`/api/entries/${id}`, {
          method: 'PUT',
          body: JSON.stringify({
            ob_number: $('edit-ob').value.trim(),
            log_date: $('edit-date').value,
            time_started: $('edit-start').value || null,
            time_ended: $('edit-end').value || null,
            recorded_by: $('edit-operator').value,
            site: $('edit-site').value,
            description: $('edit-desc').value.trim(),
            supplemental: $('edit-supp').value.trim(),
            is_retroactive: $('edit-retro').checked,
            is_incident: $('edit-incident').checked,
            clear_warning: $('edit-clear-warning').checked,
            reason: $('edit-reason').value.trim(),
          }),
        });
        closeModal('modal-edit');
        toast('Committed entry updated & recorded in Audit Trail.', 'success');
        loadBootstrap();
        if (state.view === 'ledger') loadEntries();
        if (state.view === 'audit') loadAuditView();
        if (state.view === 'incidents') loadIncidentAlerts();
      } catch (err) {
        $('edit-error').textContent = err.message;
        $('edit-error').hidden = false;
      }
    });

    $('btn-delete-entry').addEventListener('click', async () => {
      const reason = $('edit-reason').value.trim();
      if (!reason) {
        $('edit-error').textContent = 'Enter a Mandatory Audit Reason before deleting an entry.';
        $('edit-error').hidden = false;
        $('edit-reason').focus();
        return;
      }
      if (!confirm('Permanently delete this committed log entry? The deleted snapshot will be preserved in the Audit Trail.')) return;
      const id = $('edit-id').value;
      try {
        await api(`/api/entries/${id}`, {
          method: 'DELETE',
          body: JSON.stringify({ reason }),
        });
        closeModal('modal-edit');
        toast('Entry deleted and archived in Audit Trail.', 'warn');
        loadBootstrap();
        if (state.view === 'ledger') loadEntries();
        if (state.view === 'audit') loadAuditView();
      } catch (err) {
        $('edit-error').textContent = err.message;
        $('edit-error').hidden = false;
      }
    });

    // Analytics range & copy handover
    $('analytics-range').addEventListener('change', loadAnalyticsView);
    $('btn-copy-handover').addEventListener('click', () => {
      if (!state.analytics) return;
      const h = state.analytics.handover;
      const lines = [
        `CSOC SHIFT HANDOVER BRIEF — ${formatDMY(h.latest_date)}`,
        `Entries Logged: ${h.total} | Operators on Duty: ${h.operators_on_duty} | Retroactive (補錄): ${h.retroactive} | Active Patrols: ${state.activePatrols.length}`,
        '',
        'Recent Incidents / Fire Events:',
        ...(h.recent_incidents || []).slice(0, 6).map((i) => `- [${i.ob_number}] (${formatDMY(i.log_date)}) ${i.description}${i.supplemental ? ' | Note: ' + i.supplemental : ''}`),
      ];
      navigator.clipboard.writeText(lines.join('\n')).then(
        () => toast('Shift handover brief copied to clipboard.', 'success'),
        () => toast('Clipboard unavailable in this context.', 'warn')
      );
    });

    // Audit view actions
    $('btn-view-anomalies-in-ledger').addEventListener('click', () => {
      state.filters.warnings_only = true;
      $('chip-warnings').classList.add('active');
      state.page = 1;
      switchView('ledger');
    });

    $('btn-change-pwd').addEventListener('click', () => {
      if (!state.adminToken) {
        toast('Unlock VP / SDM Admin mode first to change the protection password.', 'warn');
        openModal('modal-unlock');
        return;
      }
      $('pwd-current').value = '';
      $('pwd-new').value = '';
      $('pwd-error').hidden = true;
      openModal('modal-change-pwd');
    });

    $('form-change-pwd').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('pwd-error').hidden = true;
      try {
        await api('/api/admin/change-password', {
          method: 'POST',
          body: JSON.stringify({
            current_password: $('pwd-current').value,
            new_password: $('pwd-new').value,
          }),
        });
        closeModal('modal-change-pwd');
        clearAdminSession(false);
        toast('VP / SDM password updated. Unlock again with the new password.', 'success');
        loadAuditView();
      } catch (err) {
        $('pwd-error').textContent = err.message;
        $('pwd-error').hidden = false;
      }
    });

    // Fresh-volume onboarding jump to Audit -> Import Workbook
    const gotoImportBtn = $('btn-goto-import');
    if (gotoImportBtn) {
      gotoImportBtn.addEventListener('click', () => {
        switchView('audit');
        $('xlsm-file-input').focus();
      });
    }

    // VP / SDM .xlsm Workbook Upload & Import
    $('btn-import-xlsm').addEventListener('click', async () => {
      if (!state.adminToken) {
        toast('Unlock VP / SDM Admin mode first to import an Excel workbook.', 'warn');
        openModal('modal-unlock');
        return;
      }
      const fileInput = $('xlsm-file-input');
      const file = fileInput.files && fileInput.files[0];
      const statusEl = $('import-xlsm-status');
      if (!file) {
        toast('Please choose a .xlsm or .xlsx workbook file first.', 'warn');
        return;
      }
      if (state.bootstrap && state.bootstrap.stats.total_entries > 0) {
        const ok = confirm(`Importing "${file.name}" will replace the current ${state.bootstrap.stats.total_entries.toLocaleString()} entries in SQLite with the workbook contents. Continue?`);
        if (!ok) return;
      }

      const btn = $('btn-import-xlsm');
      btn.disabled = true;
      btn.textContent = 'Importing...';
      statusEl.hidden = false;
      statusEl.classList.remove('is-error');
      statusEl.textContent = `Uploading & parsing ${file.name} (${(file.size / 1024 / 1024).toFixed(2)} MB)...`;

      try {
        const res = await fetch('/api/admin/import-xlsm', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Admin-Token': state.adminToken,
            'X-File-Name': file.name,
          },
          body: file,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Import failed (${res.status})`);

        statusEl.textContent = `Successfully imported ${Number(data.rows_imported).toLocaleString()} records from ${data.filename}. Next OB: ${data.next_ob_preview}`;
        toast(`Imported ${Number(data.rows_imported).toLocaleString()} CSOC records!`, 'success');
        fileInput.value = '';
        await loadBootstrap();
        await loadAuditView();
      } catch (err) {
        statusEl.classList.add('is-error');
        statusEl.textContent = err.message;
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Upload & Import';
      }
    });
  }

  // ==================== INIT ====================
  async function init() {
    applyTheme(state.theme);
    renderTimer();
    tickClock();
    setInterval(tickClock, 1000);
    bindEvents();
    await loadBootstrap();
    await loadEntries();
  }

  const incidentRegister = window.createIncidentRegister({
    api, esc, toast, getActor: () => state.activeOperator,
    getAdmin: () => Boolean(state.adminToken), loadAlerts: loadIncidentAlerts,
    openDailyLog, refreshDaily: loadBootstrap,
  });

  init().catch((err) => {
    console.error('Initialization failed:', err);
    toast(`Failed to connect to CSOC backend: ${err.message}`, 'error');
  });
})();
