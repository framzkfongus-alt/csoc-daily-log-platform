'use strict';

window.createIncidentRegister = function createIncidentRegister({ api, esc, getActor, getAdmin, loadAlerts, openDailyLog, refreshDaily, toast }) {
  const get = id => document.getElementById(id);
  const apiBase = '/api/incidents';
  const form = get('case-form');
  const deleteForm = get('case-delete-form');
  const deleteToggle = get('case-delete-toggle');
  const deletePanel = get('case-removal');
  const filters = get('case-filters');
  const reportForm = get('case-report-form');
  const importForm = get('case-import-form');
  const lookupForm = get('case-lookup-form');
  const nav = [...document.querySelectorAll('[data-case-tab]')];
  const panels = {
    cases: 'case-table-panel', overdue: 'case-table-panel', history: 'case-table-panel', removed: 'case-table-panel', reports: 'case-report-panel',
    lookup: 'case-lookup-panel', import: 'case-import-panel', alerts: 'case-alerts-panel',
    editor: 'case-editor',
  };
  const sections = [
    ['Incident details', ['inc', 'site', 'date', 'time', 'location', 'customer', 'level', 'type', 'department', 'case_summary']],
    ['References and ownership', ['prb', 'vendor_number', 'po_status', 'issuer', 'ir_author']],
    ['Response and follow-up', ['status', 'close_date', 'last_update', 'ir', 'follow_up', 'quotation', 'action_taken', 'remark']],
  ];
  const textAreas = new Set(['case_summary', 'action_taken', 'remark']);
  const required = new Set(['inc', 'site', 'date', 'case_summary', 'status']);
  const dateFields = new Set(['date', 'close_date', 'last_update']);
  const optionLabel = key => meta.fields.find(([name]) => name === key)?.[1] ?? key;
  const whole = new Intl.NumberFormat();
  const pct = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
  const dateTime = new Intl.DateTimeFormat('en-HK', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Hong_Kong' });
  let meta;
  let tab = 'cases';
  let activePanel = 'cases';
  let detail;
  let page = 1;
  let reportData;
  let requestNumber = 0;
  let lookupRequest = 0;
  const listTabs = ['cases', 'overdue', 'history', 'removed'];

  function announce(message = '', target = 'case-error') {
    const error = get(target);
    if (!error) return;
    error.textContent = message;
    error.hidden = !message;
  }

  async function action(work, trigger, errorTarget = 'case-error') {
    if (trigger?.disabled) return;
    if (trigger) trigger.disabled = true;
    announce();
    if (errorTarget !== 'case-error') announce('', errorTarget);
    try {
      await work();
    } catch (error) {
      announce(error.message, errorTarget);
    } finally {
      if (trigger) trigger.disabled = false;
    }
  }

  function post(route, body, method = 'POST') {
    return api(apiBase + route, { method, body: JSON.stringify(body) });
  }

  function show(panel) {
    activePanel = panel;
    const active = panels[panel];
    for (const id of new Set(Object.values(panels))) get(id).hidden = id !== active;
    for (const button of nav) button.setAttribute('aria-pressed', String(button.dataset.caseTab === panel));
  }

  function makeOptions(values, empty, selected = '') {
    return `<option value="">${esc(empty)}</option>` + values.map(value => (
      `<option value="${esc(value)}"${value === selected ? ' selected' : ''}>${esc(value)}</option>`
    )).join('');
  }

  async function loadMeta() {
    meta = await api(apiBase + '/meta');
    const badge = get('badge-incidents');
    badge.textContent = whole.format(meta.total);
    badge.hidden = !meta.total;
    for (const dropdown of document.querySelectorAll('[data-case-option]')) {
      const selected = dropdown.value;
      dropdown.innerHTML = makeOptions(meta.options[dropdown.dataset.caseOption], 'All', selected);
    }
    if (!reportForm.elements.year.value) reportForm.elements.year.value = meta.today.slice(0, 4);
  }

  function table(headers, rows, label) {
    return `<div class="case-table-wrap" tabindex="0" role="region" aria-label="${esc(label)}">
      <table class="case-table"><thead><tr>${headers.map(header => `<th scope="col">${esc(header)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }

  function caseButton(item) {
    return `<button type="button" class="btn-text case-record-button" data-open-case="${esc(item.key)}">${esc(incidentLabel(item))}</button>`;
  }

  function incidentLabel(item) {
    return item.inc || (item.source_row ? `Workbook row ${item.source_row}` : 'Unnumbered incident');
  }

  function casePath(key) {
    return '/' + key.split('/').map(encodeURIComponent).join('/');
  }

  function status(item) {
    const value = item.status || 'Unspecified';
    const name = value.toLowerCase().replace(/[^a-z]/g, '-');
    return `<span class="case-status case-status-${name}">${esc(value)}</span>`;
  }

  function due(item) {
    if (!item.overdue) return '—';
    const stage = item.age_days >= 90 ? 'critical' : item.age_days >= 30 ? 'late' : 'due';
    return `<span class="case-due case-due-${stage}">${whole.format(item.age_days)} days</span>`;
  }

  async function loadList() {
    const number = ++requestNumber;
    const query = new URLSearchParams(new FormData(filters));
    if (tab !== 'overdue') query.delete('overdue');
    if (tab === 'history') query.set('history', '1');
    if (tab === 'removed') query.set('removed', '1');
    query.set('page', page);
    get('case-list').innerHTML = '<p class="case-message">Loading cases…</p>';
    get('case-pager').hidden = true;
    const result = await api(apiBase + '?' + query);
    if (number !== requestNumber || !listTabs.includes(activePanel)) return;
    page = result.page;
    const rows = result.rows.map(item => [
      caseButton(item) + (item.number_exception ? ' <span class="case-flag">Needs INC</span>' : ''),
      esc(item.site || '—'), esc(item.date || '—'),
      `<span class="case-list-summary">${esc(item.case_summary || '—')}</span>`,
      status(item), due(item), sameYes(item.ir) ? '<span class="case-flag">Yes</span>' : esc(item.ir || '—'),
      sameYes(item.follow_up) ? '<span class="case-flag">Yes</span>' : esc(item.follow_up || '—'),
      sameYes(item.quotation) ? '<span class="case-flag">Yes</span>' : esc(item.quotation || '—'),
    ]);
    get('case-list').innerHTML = rows.length
      ? table(['INC Number', 'Site', 'Date', 'Case', 'CSOC status', 'Overdue', 'IR', 'Follow-up', 'Quotation'], rows, 'Incident cases')
      : `<p class="case-message">${tab === 'overdue' ? 'No cases meet this overdue threshold.' : 'No cases match these filters.'}</p>`;
    get('case-pager').hidden = false;
    get('case-page-label').textContent = `${whole.format(result.total)} cases · Page ${page} of ${result.pages}`;
    get('case-prev').disabled = page <= 1;
    get('case-next').disabled = page >= result.pages;
  }

  function sameYes(value) {
    return value?.trim().toLowerCase() === 'yes';
  }

  async function selectTab(next) {
    tab = next;
    page = 1;
    show(next);
    get('case-age-filter').hidden = next !== 'overdue';
    get('case-table-note').hidden = next !== 'overdue';
    if (listTabs.includes(next)) await loadList();
    if (next === 'reports') await loadReport();
    if (next === 'alerts') await loadAlerts();
    if (next === 'import') updateAdmin();
  }

  function field(key, item) {
    const value = item ? item[key] ?? '' : (key === 'status' ? 'In Progress' : key === 'date' || key === 'last_update' ? meta.today : '');
    const base = `class="input" name="${key}" ${required.has(key) ? 'required' : ''}`;
    let control;
    if (textAreas.has(key)) {
      control = `<textarea ${base} rows="3" maxlength="20000">${esc(value)}</textarea>`;
    } else if (meta.new_options[key]) {
      const values = [...meta.new_options[key]];
      if (value && !values.includes(value)) values.push(value);
      control = `<select ${base}>${makeOptions(values, 'Not set', value)}</select>`;
      if (['site', 'type', 'department'].includes(key)) {
        control = `<input ${base} list="case-option-${key}" value="${esc(value)}" maxlength="20000">
          <datalist id="case-option-${key}">${meta.options[key].map(option => `<option value="${esc(option)}"></option>`).join('')}</datalist>`;
      }
    } else {
      let type = 'text';
      if (dateFields.has(key) && (!value || /^\d{4}-\d{2}-\d{2}$/.test(value))) type = 'date';
      if (key === 'time' && (!value || /^\d{2}:\d{2}$/.test(value))) type = 'time';
      const limits = key === 'inc' ? `maxlength="30" autocapitalize="characters" spellcheck="false" ${item ? 'readonly' : 'placeholder="INC000000"'}` : 'maxlength="20000"';
      control = `<input ${base} type="${type}" value="${esc(value)}" ${limits}>`;
    }
    return `<label${textAreas.has(key) ? ' class="case-full"' : ''}>${esc(optionLabel(key))}${required.has(key) ? ' *' : ''}${control}</label>`;
  }

  function renderEditor(next) {
    detail = next;
    const item = next?.incident;
    const editable = !item?.historical && !item?.removed && next?.sync?.state !== 'pending';
    show('editor');
    const title = get('case-editor-title');
    title.textContent = item ? incidentLabel(item) : 'New INC';
    setDeletePanel(false);
    updateDeleteAction();
    form.innerHTML = sections.map(([title, keys]) => (
      `<fieldset class="case-fieldset" ${editable ? '' : 'disabled'}><legend>${title}</legend><div class="case-form-grid">${keys.map(key => field(key, item)).join('')}</div></fieldset>`
    )).join('') + (editable ? `
      <label class="case-reason">Reason for change<input class="input" name="reason" maxlength="2000" placeholder="Required to reopen a case"></label>
      <p id="case-save-error" class="case-message case-error" role="alert" hidden></p>
      <div id="case-matches" aria-live="polite"></div>
      <div class="case-actions"><button type="submit" class="btn btn-primary">${item ? 'Save changes' : 'Create INC'}</button>
      <span class="case-note">Recorded as <strong>${esc(getActor() || '—')}</strong></span></div>` : '');
    get('case-related').innerHTML = item ? related(next) : '';
    title.focus();
  }

  function describeEntry(entry) {
    return `<button type="button" class="btn-text mono" data-view-ob="${esc(entry.ob_number)}">${esc(entry.ob_number)}</button> · ${esc(entry.log_date || 'Date unavailable')}
      ${esc(entry.time_started || '')}<p>${esc(entry.description || '')}</p>`;
  }

  function related(data) {
    const editable = !data.incident.historical && !data.incident.removed && data.sync?.state !== 'pending';
    const links = data.links.map(link => `<li>${describeEntry(link.entry)}
      ${editable && !link.automatic ? `<button type="button" class="btn btn-secondary btn-sm" data-unlink-ob="${link.id}">Remove link</button>` : ''}</li>`).join('');
    const canCorrect = !data.incident.removed && (!data.incident.historical || data.incident.number_exception) && data.sync?.state !== 'pending';
    return `<div class="case-related">
      ${data.incident.removed ? '<p class="case-message" role="status">Deleted from the Incident Register. Audit history and linked OB entries are available below.</p>' : ''}
      ${data.sync?.state === 'pending' ? `<div class="case-message" role="status">Syncing with Daily Log.
        <button type="button" class="btn-text" data-open-case="${esc(data.incident.key)}">Refresh status</button></div>` : ''}
      ${data.sync?.state === 'failed' ? `<div class="case-message case-error" role="alert">${esc(data.sync.error)}</div>` : ''}
      ${canCorrect ? `<section id="case-number-correction" class="case-block" ${getAdmin() ? '' : 'hidden'}>
        <h3>Correct INC number</h3>
        <form id="case-number-form" class="case-filters">
          <label>New INC number<input class="input" name="inc" required maxlength="30" spellcheck="false"></label>
          <label>Reason<input class="input" name="reason" required maxlength="2000"></label>
          <button type="submit" class="btn btn-secondary">Apply correction</button>
        </form><p id="case-number-error" class="case-message case-error" role="alert" hidden></p>
      </section>` : ''}
      ${data.aliases.length ? `<p class="case-note">Previous INC numbers: ${esc(data.aliases.join(', '))}</p>` : ''}
      <section class="case-block">
        <h3>Linked Daily Log entries</h3>
        ${links ? `<ul class="case-ob-list">${links}</ul>` : '<p class="case-note">No OB entries linked.</p>'}
        ${editable ? `<form id="case-ob-form" class="case-filters">
          <label>OB number<input class="input" name="ob"></label>
          <button type="submit" class="btn btn-secondary">Find OB</button>
          <button type="button" id="case-suggest" class="btn btn-secondary"${data.incident.inc ? '' : ' disabled'}>Find by INC</button>
        </form>
        <p id="case-ob-error" class="case-message case-error" role="alert" hidden></p>
        <div id="case-ob-results" aria-live="polite"></div>` : ''}
      </section>
      <section class="case-block">
        <h3>Change history</h3>
        <ol class="case-history">${data.history.map(historyItem).join('')}</ol>
      </section>
      ${sourceDetails(data.source)}
      ${data.legacy.length ? `<section class="case-block"><h3>Historical records</h3><ul>
        ${data.legacy.map(item => `<li>${caseButton(item)} · ${esc(item.date || 'Date unavailable')}${item.source_row ? ` · Workbook row ${item.source_row}` : ''}</li>`).join('')}
      </ul></section>` : ''}
      </div>`;
  }

  function historyItem(change) {
    const actionNames = { CREATE: 'INC created', UPDATE: 'Case updated', IMPORT: 'Workbook import', LINK_OB: 'OB linked', UNLINK_OB: 'OB link removed', INC_CORRECTED: 'INC number corrected', INC_REMOVED: 'INC deleted' };
    const changes = change.action === 'UPDATE'
      ? meta.fields.filter(([key]) => change.before[key] !== change.after[key]).map(([key, label]) => (
        `<li><strong>${esc(label)}</strong> ${esc(change.before[key] || '—')} → ${esc(change.after[key] || '—')}</li>`
      )).join('') : change.action === 'INC_CORRECTED' ? `<li>${esc(change.before.inc || 'Unnumbered')} → ${esc(change.after.inc)}</li>` : '';
    return `<li><strong>${esc(actionNames[change.action] || change.action)}</strong>
        <span class="case-note">${esc(dateTime.format(new Date(change.at)))} · ${esc(change.actor)}</span>
        ${change.reason ? `<p>${esc(change.reason)}</p>` : ''}
        ${changes ? `<ul>${changes}</ul>` : ''}</li>`;
  }

  function sourceDetails(source) {
    if (!source) return '';
    const notes = source.notes.map(note => `<li><strong>${esc(note.cell)}</strong> ${esc(note.text)}</li>`).join('');
    return `<details class="case-block"><summary>Original workbook values</summary>
      <p class="case-note">${esc(source.filename)}</p>
      ${notes ? `<ul class="case-legacy-notes">${notes}</ul>` : ''}
      <dl class="case-source">${meta.fields.map(([key, label]) => (
        `<div><dt>${esc(label)}</dt><dd>${esc(source.original[key]?.value ?? '—')}</dd></div>`
      )).join('')}</dl></details>`;
  }

  async function openCase(key) {
    const result = await api(apiBase + casePath(key));
    renderEditor(result);
  }

  async function saveCase(event) {
    event.preventDefault();
    await action(async () => {
      const data = Object.fromEntries(new FormData(form));
      const { reason, ...values } = data;
      const item = detail?.incident;
      try {
        const result = await post(item ? casePath(item.key) : '', {
          values, reason, actor: getActor(), revision: item?.revision,
        }, item ? 'PUT' : 'POST');
        await loadMeta();
        renderEditor(result);
        if (result.sync?.state === 'pending') return;
        if (!item) await refreshDaily();
        toast(item ? 'Incident updated.' : 'INC and Daily Log entry created.', 'success');
      } catch (error) {
        if (error.data?.code === 'DUPLICATE_INC' && error.data.matches.length) {
          get('case-matches').innerHTML = `<div class="case-message"><strong>Existing INC matches</strong>
            <ul>${error.data.matches.map(match => `<li>${caseButton(match)} · ${esc(match.site || '—')} · ${status(match)}</li>`).join('')}</ul></div>`;
          get('case-matches').querySelector('button').focus();
        }
        throw error;
      }
    }, event.submitter, 'case-save-error');
  }

  async function obSuggestions(ob, trigger) {
    await action(async () => {
      const key = detail.incident.key;
      const result = await api(`${apiBase}${casePath(key)}/ob-suggestions${ob ? '?' + new URLSearchParams({ ob }) : ''}`);
      if (detail?.incident.key !== key || activePanel !== 'editor') return;
      const rows = result.entries.map(entry => {
        const linked = detail.links.some(link => link.entry.id === entry.id && link.entry.created_at === entry.created_at);
        const attrs = `data-ob-id="${entry.id}" data-ob-number="${esc(entry.ob_number)}" data-ob-time="${esc(entry.created_at)}"`;
        return `<li>${describeEntry(entry)}<button type="button" class="btn btn-secondary btn-sm" ${attrs}
          ${linked ? 'disabled' : ''}>${linked ? 'Linked' : 'Link this OB'}</button></li>`;
      });
      get('case-ob-results').innerHTML = rows.length ? `<ul class="case-ob-list">${rows.join('')}</ul>`
        : '<p class="case-note">No matching Daily Log entries.</p>';
    }, trigger, 'case-ob-error');
  }

  function numberRows(labels, values) {
    return labels.map((label, index) => [esc(label), whole.format(values[index])]);
  }

  function ageText(data) {
    return `As of ${esc(data.as_of)} (Hong Kong). Active includes In Progress, On Hold and Mitigated.`;
  }

  function renderReport() {
    const data = reportData;
    const site = data.sites.find(item => item.site === get('case-report-site').value);
    const months = data.monthly.map(item => item.month);
    const monthly = (key, labels) => labels.map((label, index) => [
      esc(label), ...data.monthly.map(item => whole.format(item[key][index])),
    ]);
    const target = get('case-report');
    if (site) {
      const reportRows = data.types.flatMap((type, index) => ['total', 'active', 'closed'].map((key, row) => [
        `${esc(type)} · ${['Total', 'Active', 'Closed'][row]}`,
        ...site.months.map(month => whole.format(month[index][key])),
      ]));
      reportRows.push(['All listed types', ...site.months.map(month => whole.format(month.reduce((sum, item) => sum + item.total, 0)))]);
      target.innerHTML = `<section class="case-block"><h3>${esc(site.site)} · ${esc(data.year)}</h3>
        <p class="case-note">${ageText(data)} Closed includes Resolved, Transfer and Cancel.</p>
        ${table(['Type and outcome', ...months], reportRows, 'Site monthly incident report')}</section>`;
      return;
    }
    const totals = data.totals;
    const summary = [
      ['All INC numbers', totals.all_inc], ['INC numbers in ' + data.year, totals.year_inc],
      ['PRB numbers in ' + data.year, totals.year_prb], ['PRB numbers outside ' + data.year, totals.other_year_prb],
      ['Need follow-up', totals.follow_up], ['Active 7+ days', totals.ages[0]],
      ['Active 30+ days', totals.ages[1]], ['Active 90+ days', totals.ages[2]],
      ['Outside listed sites in ' + data.year, totals.unmapped_sites], ['Outside listed types in ' + data.year, totals.unmapped_types],
    ].map(([label, value]) => [esc(label), whole.format(value)]);
    target.innerHTML = `
      <section class="case-block"><h3>All-site summary</h3><p class="case-note">${ageText(data)}</p>
        <div class="case-report-summary">
          ${table(['Measure', 'Count'], summary, 'Summary totals')}
          <div>${table(['Case type', data.year], numberRows(data.types, totals.types), 'Year counts by type')}
            ${table(['CSOC status', data.year], numberRows(data.statuses, totals.status), 'Year counts by status')}</div>
        </div>
      </section>
      <section class="case-block"><h3>Site outcomes</h3><p class="case-note">All years. Closed includes Resolved, Transfer and Cancel. The closure rate uses cases with a recorded status.</p>
        ${table(['Site', 'Active', 'Active 7+ days', 'Closed', 'Closure rate'], data.sites.map(item => [
          esc(item.site), whole.format(item.active), whole.format(item.overdue), whole.format(item.closed),
          item.closure_rate === null ? '—' : pct.format(item.closure_rate),
        ]), 'Site outcomes')}
      </section>
      <section class="case-block"><h3>Monthly counts · ${esc(data.year)}</h3>
        ${table(['CSOC status', ...months], [...monthly('status', data.statuses),
          ['All cases', ...data.monthly.map(item => whole.format(item.total))]], 'Monthly counts by status')}
        ${table(['Level', ...months], monthly('levels', data.levels), 'Monthly counts by level')}
        ${table(['Case type', ...months], monthly('types', data.types), 'Monthly counts by type')}
      </section>`;
  }

  async function loadReport() {
    get('case-report').innerHTML = '<p class="case-message">Loading reports…</p>';
    const data = await api(apiBase + '/report?' + new URLSearchParams(new FormData(reportForm)));
    reportData = data;
    const chooser = get('case-report-site');
    const selected = chooser.value;
    chooser.innerHTML = makeOptions(data.sites.map(item => item.site), 'All sites', selected);
    renderReport();
  }

  async function lookup(event) {
    event.preventDefault();
    const request = ++lookupRequest;
    await action(async () => {
      const references = lookupForm.elements.references.value;
      const data = await post('/lookup', { references });
      if (request !== lookupRequest) return;
      const rows = data.results.flatMap(result => result.cases.length ? result.cases.map(item => [
        esc(result.reference), caseButton(item), esc(item.site || '—'), status(item),
      ]) : [[esc(result.reference), 'No match in register', '—', '—']]);
      get('case-lookup-result').innerHTML = table(['Reference', 'Case', 'Site', 'CSOC status'], rows, 'INC and PRB results');
    }, event.submitter);
  }

  function setDeletePanel(open) {
    deletePanel.hidden = !open;
    deleteToggle.setAttribute('aria-expanded', String(open));
    if (open) {
      get('case-delete-number').textContent = detail.incident.inc;
      deleteForm.elements.reason.focus();
    } else {
      deleteForm.reset();
      announce('', 'case-delete-error');
    }
  }

  function updateDeleteAction() {
    const item = detail?.incident;
    const available = getAdmin() && item && !item.historical && !item.removed && detail.sync?.state !== 'pending';
    deleteToggle.hidden = !available;
    if (!available) setDeletePanel(false);
  }

  function updateAdmin() {
    const unlocked = getAdmin();
    get('case-import-locked').hidden = unlocked;
    importForm.hidden = !unlocked;
    if (!unlocked) get('case-import-result').replaceChildren();
    nav.find(button => button.dataset.caseTab === 'removed').hidden = !unlocked;
    const correction = get('case-number-correction');
    if (correction) correction.hidden = !unlocked;
    updateDeleteAction();
    if (!unlocked && detail?.incident.removed) {
      detail = null;
      form.replaceChildren();
      get('case-related').replaceChildren();
      if (activePanel === 'editor') void action(() => selectTab('cases'));
    }
    if (!unlocked && tab === 'removed') void action(() => selectTab('cases'));
  }

  async function preview(event) {
    event.preventDefault();
    await action(async () => {
      const file = importForm.elements.workbook.files[0];
      const target = get('case-import-result');
      target.innerHTML = '<p class="case-message">Reading workbook…</p>';
      try {
        const data = await api(apiBase + '/import/preview', {
          method: 'POST', body: file,
          headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
        });
        if (data.already_imported) {
          target.innerHTML = `<p class="case-message">Already imported · ${whole.format(data.row_count)} rows · ${esc(data.filename)}</p>`;
          return;
        }
        target.innerHTML = `
          <h3>${whole.format(data.row_count)} rows ready for review</h3>
          <p class="case-note">${esc(data.filename)} · All_Site</p>
          ${renderReportCheck(data.report_check)}
          ${Object.keys(data.issue_counts).length ? table(['Review item', 'Rows'], Object.entries(data.issue_counts)
            .map(([issue, count]) => [esc(issue), whole.format(count)]), 'Import review totals') : '<p>No exceptions detected.</p>'}
          <details class="case-extra"><summary>Rows flagged for review (${data.flagged_rows.length})</summary>
            ${table(['Excel row', 'Site', 'INC', 'PRB', 'Review items'], data.flagged_rows.map(item => [
              item.row, esc(item.site || '—'), esc(item.inc || '—'), esc(item.prb || '—'), esc(item.issues.join(', ')),
            ]), 'Flagged source rows')}</details>
          <details class="case-extra"><summary>First ${data.samples.length} source rows</summary>
            ${table(['Row', ...meta.fields.map(([, label]) => label)], data.samples.map(item => [
              item.row, ...meta.fields.map(([key]) => esc(item[key] ?? '—')),
            ]), 'Import sample rows')}</details>
          <div class="case-actions"><button type="button" class="btn btn-primary" data-confirm-import="${esc(data.id)}">Confirm import</button></div>`;
      } catch (error) {
        target.replaceChildren();
        throw error;
      }
    }, event.submitter);
  }

  function renderReportCheck(check) {
    if (!check.matched && !check.differences.length) return '';
    return `<details class="case-extra"${check.differences.length ? ' open' : ''}>
      <summary>Report comparison · ${whole.format(check.matched)} match · ${whole.format(check.differences.length)} differ</summary>
      <p class="case-note">Comparison uses the saved workbook totals. Age-based totals are recalculated as of today.</p>
      ${check.differences.length ? table(['Worksheet', 'Cell', 'Excel', 'Platform'], check.differences.map(item => [
        esc(item.sheet), esc(item.cell), whole.format(item.workbook), whole.format(item.platform),
      ]), 'Workbook report differences') : ''}</details>`;
  }

  async function confirmImport(token) {
    const result = await post('/import/confirm', { id: token });
    get('case-import-result').innerHTML = `<p class="case-message">${whole.format(result.row_count)} rows imported from ${esc(result.filename)}.</p>`;
    await loadMeta();
    toast('Incident Report import complete.', 'success');
  }

  get('view-incidents').addEventListener('click', event => {
    const trigger = event.target.closest('button');
    if (!trigger) return;
    const { caseTab, openCase: openKey, confirmImport: token, obId, obNumber, obTime, unlinkOb, viewOb } = trigger.dataset;
    if (caseTab) void action(() => selectTab(caseTab), trigger);
    if (openKey) void action(() => openCase(openKey), trigger);
    if (viewOb) openDailyLog(viewOb);
    if (token) void action(() => confirmImport(token), trigger);
    if (trigger.id === 'case-suggest') void obSuggestions('', trigger);
    if (obId || unlinkOb) void action(async () => {
      const key = detail.incident.key;
      const route = casePath(key) + '/ob-links';
      const result = obId
        ? await post(route, { entry_id: Number(obId), ob_number: obNumber, created_at: obTime, actor: getActor() })
        : await post(route + '/' + unlinkOb, { actor: getActor() }, 'DELETE');
      if (activePanel === 'editor' && detail?.incident.key === key) get('case-related').innerHTML = related(detail = result);
      toast(obId ? 'OB linked to case.' : 'OB link removed.', 'success');
    }, trigger, 'case-ob-error');
  });
  deleteToggle.addEventListener('click', () => setDeletePanel(deletePanel.hidden));
  get('case-delete-cancel').addEventListener('click', () => {
    setDeletePanel(false);
    deleteToggle.focus();
  });
  deleteForm.addEventListener('submit', event => {
    event.preventDefault();
    void action(async () => {
      const item = detail.incident;
      const reason = deleteForm.elements.reason.value.trim();
      if (!reason) throw new Error('Enter a reason for deletion.');
      const result = await post(casePath(item.key), { reason, revision: item.revision }, 'DELETE');
      if (activePanel === 'editor' && detail?.incident.key === item.key) renderEditor(result);
      await loadMeta();
      toast('INC deleted. Audit history retained.', 'success');
    }, event.submitter, 'case-delete-error');
  });
  get('case-related').addEventListener('submit', event => {
    if (event.target.id === 'case-number-form') {
      event.preventDefault();
      void action(async () => {
        const item = detail.incident;
        const values = Object.fromEntries(new FormData(event.target));
        const result = await post(casePath(item.key) + '/number', { ...values, revision: item.revision });
        renderEditor(result);
        if (result.sync?.state !== 'pending') toast('INC number corrected.', 'success');
      }, event.submitter, 'case-number-error');
      return;
    }
    if (event.target.id !== 'case-ob-form') return;
    event.preventDefault();
    const ob = event.target.elements.ob.value.trim();
    if (ob) void obSuggestions(ob, event.submitter);
    else announce('Enter an OB number.', 'case-ob-error');
  });
  get('btn-new-incident').addEventListener('click', () => action(async () => {
    if (!meta) await loadMeta();
    renderEditor(null);
  }, get('btn-new-incident')));
  get('case-back').addEventListener('click', () => action(() => selectTab(tab), get('case-back')));
  form.addEventListener('submit', saveCase);
  filters.addEventListener('submit', event => {
    event.preventDefault();
    page = 1;
    void action(loadList, event.submitter);
  });
  get('case-prev').addEventListener('click', () => { page -= 1; void action(loadList); });
  get('case-next').addEventListener('click', () => { page += 1; void action(loadList); });
  reportForm.addEventListener('submit', event => { event.preventDefault(); void action(loadReport, event.submitter); });
  get('case-report-site').addEventListener('change', () => { if (reportData) renderReport(); });
  lookupForm.addEventListener('submit', lookup);
  lookupForm.addEventListener('reset', () => {
    lookupRequest += 1;
    announce();
    get('case-lookup-result').replaceChildren();
  });
  importForm.elements.workbook.addEventListener('change', () => get('case-import-result').replaceChildren());
  importForm.addEventListener('submit', preview);
  return {
    open: key => action(async () => {
      await loadMeta();
      if (!key) return selectTab(tab);
      try {
        await openCase(key);
      } catch (error) {
        await selectTab('cases');
        throw error;
      }
    }),
    updateAdmin,
    updateOperator: () => {
      const label = form.querySelector('.case-actions strong');
      if (label) label.textContent = getActor() || '—';
    },
  };
};
