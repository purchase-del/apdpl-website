import { auth, onAuthStateChanged, signInWithPopup, signOut, googleProvider } from './firebase.js';
import { loadAdminPerformance, verifyAdminAccess, resolveDashboardRole, dashboardPathForRole, DashboardAccessError } from './performance-data.js';
import { startSyncStatus } from './sync-status.mjs';
import { escapeHtml } from './html-escape.mjs';

/* APDPL Admin Performance Dashboard
   Layers: CONFIG → DataSource → Calc → Query → Render → Events. */
'use strict';

startSyncStatus(document.getElementById('syncStatus'));

  /* ---------- CONFIG ---------- */
  const CONFIG = {
    distributors: [],
    products: [
      { key: 'pharma', label: 'Pharma' },
      { key: 'pl', label: 'PL' },
      { key: 'zenvito', label: 'Zenvito' }
    ],
    fiscalYearStartMonth: 4,   // YTD starts in April. Use 1 for calendar year.
    // UOB counts unique outlets, so monthly values cannot simply be added.
    // 'average' (per month) | 'latest' (last month in range) | 'sum'
    uobRule: 'average',
    ranks: [
      { code: 'A', name: 'Achiever', min: 80 },
      { code: 'B', name: 'Progressive', min: 70 },
      { code: 'C', name: 'Developing', min: 50 },
      { code: 'D', name: 'Needs Focus', min: -Infinity }
    ]
  };

  /* ---------- DATA SOURCE (local JSON snapshot) ---------- */
  const DataSource = (function () {
    return {
      async load(inputRecords) {
        let payload;
        if (Array.isArray(inputRecords)) payload = { records: inputRecords };
        else {
          if (!['localhost', '127.0.0.1', '::1'].includes(window.location.hostname)) {
            throw new Error('Local JSON preview is available only on localhost.');
          }
          const response = await fetch('./data/sample-performance.json', { cache: 'no-store' });
          if (!response.ok) throw new Error(`HTTP ${response.status} while loading sample-performance.json`);
          payload = await response.json();
        }
        if (!Array.isArray(payload.records)) throw new Error('The JSON does not contain a records array.');
        const fields = ['Distributor_Code','Distributor_Name','Salesman_Key','Salesman_Code','Salesman_Name','Email_ID','Target_Pharma','Target_Pl','Target_Zenvito','Achievement_Pharma','Achievement_Pl','Achievement_Zenvito','Achievement_Pharma_%','Achievement_Pl_%','Achievement_Zenvito_%','UOB_Pharma','UOB_Pl','UOB_Zenvito','New_UOB_Pharma','New_UOB_Pl','New_UOB_Zenvito'];
        const map = (r, index) => ({ source: r, month: 'snapshot', id: `record-${index + 1}`, code: String(r.Salesman_Code ?? ''), name: r.Salesman_Name || '', distributor: r.Distributor_Name || '', distributorCode: r.Distributor_Code, salesmanKey: r.Salesman_Key, email: r.Email_ID,
          target: { pharma: r.Target_Pharma, pl: r.Target_Pl, zenvito: r.Target_Zenvito }, achievement: { pharma: r.Achievement_Pharma, pl: r.Achievement_Pl, zenvito: r.Achievement_Zenvito },
          sourcePct: { pharma: r['Achievement_Pharma_%'], pl: r['Achievement_Pl_%'], zenvito: r['Achievement_Zenvito_%'] },
          uob: { pharma: r.UOB_Pharma, pl: r.UOB_Pl, zenvito: r.UOB_Zenvito }, newUob: { pharma: r.New_UOB_Pharma, pl: r.New_UOB_Pl, zenvito: r.New_UOB_Zenvito } });
        payload.records.forEach((r) => { const missing = fields.some((field) => !Object.prototype.hasOwnProperty.call(r, field)); if (missing) throw new Error('A record is missing one or more expected fields.'); });
        return { records: payload.records.filter((r) => r.Salesman_Key).map(map), recordCount: payload.record_count };
      }
    };
  })();

  /* ---------- CALCULATIONS (pure) ---------- */
  const Calc = {
    num(v) {
      if (v === null || v === undefined || v === '') return 0;
      const n = typeof v === 'string' ? Number(v.replace(/[,₹\s]/g, '')) : Number(v);
      return Number.isFinite(n) ? n : 0;
    },
    percent(achievement, target) {
      return Calc.num(target) > 0 ? (Calc.num(achievement) / Calc.num(target)) * 100 : null;
    },
    rank(pct) {
      if (pct === null) return null;
      const rounded = Math.round(pct * 100) / 100;   // matches the displayed 2 decimals
      return CONFIG.ranks.find((r) => rounded >= r.min);
    },
    sumFields(rows, group) {
      return Object.fromEntries(CONFIG.products.map(({ key }) =>
        [key, rows.reduce((s, r) => s + Calc.num(r[group] && r[group][key]), 0)]));
    },
    total(values) { return CONFIG.products.reduce((s, { key }) => s + values[key], 0); },
    // Adds product %, overall figures and rank to a {target, achievement, uob, newUob} object.
    derive(row) {
      const pct = Object.fromEntries(CONFIG.products.map(({ key }) =>
        [key, row.sourcePct ? (row.sourcePct[key] == null ? null : Calc.num(row.sourcePct[key]) * 100) : Calc.percent(row.achievement[key], row.target[key])]));
      const totalTarget = Calc.total(row.target);
      const totalAchievement = Calc.total(row.achievement);
      const overall = Calc.percent(totalAchievement, totalTarget);
      return Object.assign(row, {
        pct, totalTarget, totalAchievement, overall,
        grade: Calc.rank(overall),
        totalUob: Calc.total(row.uob), totalNewUob: Calc.total(row.newUob)
      });
    },
    // One row per salesman for the selected months.
    aggregate(records, months) {
      const wanted = new Set(months);
      const bySalesman = new Map();
      records.filter((r) => wanted.has(r.month)).forEach((r) => {
        const id = r.id;
        if (!bySalesman.has(id)) bySalesman.set(id, []);
        bySalesman.get(id).push(r);
      });
      return Array.from(bySalesman, ([id, list]) => {
        list.sort((a, b) => a.month.localeCompare(b.month));
        const last = list[list.length - 1];
        let uob = Calc.sumFields(CONFIG.uobRule === 'latest' ? [last] : list, 'uob');
        if (CONFIG.uobRule === 'average') {
          CONFIG.products.forEach(({ key }) => { uob[key] = Math.round(uob[key] / list.length); });
        }
        const derived = Calc.derive({
          id, code: last.code, name: last.name, distributor: last.distributor,
          source: last.source, distributorCode: last.distributorCode, salesmanKey: last.salesmanKey, email: last.email,
          sourcePct: last.sourcePct,
          target: Calc.sumFields(list, 'target'),
          achievement: Calc.sumFields(list, 'achievement'),
          uob, newUob: last.newUob
        });
        return derived;
      });
    },
    totals(rows) {
        return Calc.derive({
        target: Calc.sumFields(rows, 'target'), achievement: Calc.sumFields(rows, 'achievement'),
        uob: Calc.sumFields(rows, 'uob'), newUob: Calc.sumFields(rows, 'newUob')
      });
    }
  };

  /* ---------- QUERY (filtering, ranking, sorting) ---------- */
  const Query = {
    get(row, path) { return path.split('.').reduce((o, k) => (o == null ? o : o[k]), row); },
    compare(a, b, dir) {
      const aBlank = a === null || a === undefined, bBlank = b === null || b === undefined;
      if (aBlank || bBlank) return aBlank - bBlank;   // blanks always last
      return (typeof a === 'string' ? a.localeCompare(b) : a - b) * dir;
    },
    // Position by overall %, highest first. Equal values share a position.
    assignPositions(rows) {
      const ordered = rows.slice().sort((a, b) => Query.compare(a.overall, b.overall, -1) || a.name.localeCompare(b.name));
      ordered.forEach((r, i) => {
        r.position = r.overall === null ? null
          : (i && r.overall === ordered[i - 1].overall ? ordered[i - 1].position : i + 1);
      });
      return ordered;
    },
    filter(rows, { search, grade }) {
      const q = search.trim().toLowerCase();
      return rows.filter((r) =>
        (!q || r.name.toLowerCase().includes(q) || r.code.toLowerCase().includes(q) || String(r.salesmanKey || '').toLowerCase().includes(q) || String(r.distributorCode || '').toLowerCase().includes(q) || String(r.email || '').toLowerCase().includes(q)) &&
        (grade === 'all' || (r.grade && r.grade.code === grade)));
    },
    sort(rows, { key, dir }) {
      return rows.slice().sort((a, b) =>
        Query.compare(Query.get(a, key), Query.get(b, key), dir) || Query.compare(a.position, b.position, 1));
    }
  };

  /* ---------- RENDER ---------- */
  const $ = (id) => document.getElementById(id);
  const esc = escapeHtml;
  const money = (n) => n === null || n === undefined ? '—' : '₹' + Math.round(n).toLocaleString('en-IN');
  const count = (n) => n === null || n === undefined ? '—' : Math.round(n).toLocaleString('en-IN');
  const pctText = (p) => p === null || p === undefined ? '—' : p.toFixed(2) + '%';
  const band = (p) => p === null ? 'none' : Calc.rank(p).code.toLowerCase();
  const pill = (p) => `<span class="pill ${band(p)}">${pctText(p)}</span>`;
  const badge = (g) => g ? `<span class="pill ${g.code.toLowerCase()}" title="${g.name}">${g.code}</span>` : '<span class="pill none">—</span>';
  const monthLabel = (m) => m === 'snapshot' ? 'Latest snapshot' : new Date(m + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });

  const group = (title, path, format, labels) => ({
    title,
    columns: CONFIG.products.map(({ key, label }) => ({ key: `${path}.${key}`, label: labels(label), format }))
  });
  const GROUPS = [
    { title: 'Identity', columns: [
      { key: 'position', label: 'Rank' }, { key: 'name', label: 'Salesman Name' }] },
    { title: 'Overall (calculated)', columns: [
      { key: 'totalTarget', label: 'Target', format: money },
      { key: 'totalAchievement', label: 'Achievement', format: money },
      { key: 'overall', label: 'Achievement %', format: pill }] },
    group('Target', 'target', money, (p) => `${p} Target`),
    group('Achievement', 'achievement', money, (p) => `${p} Achievement`),
    group('Achievement %', 'pct', pill, (p) => `${p} Achievement %`),
    group('UOB', 'uob', count, (p) => `${p} UOB`),
    group('New UOB', 'newUob', count, (p) => `New ${p} UOB`)
  ];
  const DATA_COLUMNS = GROUPS.slice(1).flatMap((g) => g.columns);

  const state = {
    records: [], months: [], rows: [], shown: [],
    distributor: 'all', period: 'current', from: '', to: '', search: '', grade: 'all',
    sort: { key: 'overall', dir: -1 }
  };

  function selectedMonths() {
    const all = state.months, last = all.length - 1;
    if (state.period === 'current') return [all[last]];
    if (state.period === 'previous') return all.slice(Math.max(0, last - 1), last);
    if (state.period === 'custom') {
      const [a, b] = [state.from, state.to].sort();
      return all.filter((m) => m >= a && m <= b);
    }
    const [year, month] = all[last].split('-').map(Number);
    const startYear = month >= CONFIG.fiscalYearStartMonth ? year : year - 1;
    const start = `${startYear}-${String(CONFIG.fiscalYearStartMonth).padStart(2, '0')}`;
    return all.filter((m) => m >= start);
  }

  function renderHead() {
    const th = (c) => {
      const on = state.sort.key === c.key;
      const aria = on ? (state.sort.dir > 0 ? 'ascending' : 'descending') : 'none';
      const cls = c.key === 'position' ? 'stick-rank' : c.key === 'name' ? 'stick-name' : '';
      return `<th scope="col" class="${cls}" aria-sort="${aria}"><button type="button" data-sort="${c.key}">${c.label}<i aria-hidden="true">${on ? (state.sort.dir > 0 ? '▲' : '▼') : '↕'}</i></button></th>`;
    };
    $('salesHead').innerHTML =
      '<tr class="groups"><th class="stick-pair" colspan="2" scope="colgroup">Identity</th>' +
      GROUPS.slice(1).map((g) => `<th colspan="${g.columns.length}" scope="colgroup">${g.title}</th>`).join('') +
      '</tr><tr class="cols">' + GROUPS.flatMap((g) => g.columns).map(th).join('') + '</tr>';
  }

  function renderTable(totals) {
    const cells = (r) => DATA_COLUMNS.map((c) => `<td data-key="${c.key}">${c.format(Query.get(r, c.key))}</td>`).join('');
    $('salesRows').innerHTML = state.shown.length ? state.shown.map((r) =>
      `<tr data-id="${esc(r.id)}" tabindex="0" aria-label="Open details for ${esc(r.name)}">
        <td class="stick-rank"><b>${r.position === null ? '—' : r.position}</b>${badge(r.grade)}</td>
        <th scope="row" class="stick-name">${esc(r.name)}</th>
        ${cells(r)}</tr>`).join('')
      : `<tr class="empty"><td colspan="${DATA_COLUMNS.length + GROUPS[0].columns.length}"><span>No salesmen match these filters.</span></td></tr>`;
    $('salesTotal').innerHTML = state.shown.length
      ? `<tr><th class="stick-pair" colspan="2" scope="row">Total (${state.shown.length})</th>${cells(totals)}</tr>` : '';
  }

  function renderSummary(totals) {
    const empty = !state.shown.length;
    $('kpiTarget').textContent = money(totals.totalTarget);
    $('kpiAchievement').textContent = money(totals.totalAchievement);
    $('kpiPercent').textContent = pctText(totals.overall);
    $('kpiUob').textContent = count(totals.totalUob);
    $('kpiNewUob').textContent = count(totals.totalNewUob);
    $('productRows').innerHTML = CONFIG.products.map(({ key, label }) =>
      `<tr><th scope="row">${label}</th><td>${money(totals.target[key])}</td><td>${money(totals.achievement[key])}</td><td>${pill(totals.pct[key])}</td></tr>`).join('');
    $('productTotal').innerHTML =
      `<tr><th scope="row">Total</th><td>${money(totals.totalTarget)}</td><td>${money(totals.totalAchievement)}</td><td>${pctText(totals.overall)}</td></tr>`;
    $('rankSummary').innerHTML = CONFIG.ranks.map((g, i) => {
      const n = empty ? 0 : state.shown.filter((r) => r.grade && r.grade.code === g.code).length;
      const range = i === 0 ? '≥ 80%' : i === 3 ? '< 50%' : `${g.min}% – ${CONFIG.ranks[i - 1].min - 0.01}%`;
      return `<li class="${g.code.toLowerCase()}"><b>${g.code} – ${g.name}</b><small>${range}</small><strong>${n}</strong></li>`;
    }).join('');
  }

  function render() {
    const months = selectedMonths();
    // Position is assigned within distributor + period, so searching does not renumber people.
    const records = state.distributor === 'all' ? state.records : state.records.filter((r) => r.distributor === state.distributor);
    state.rows = Query.assignPositions(Calc.aggregate(records, months));
    state.shown = Query.sort(Query.filter(state.rows, state), state.sort);
    const totals = Calc.totals(state.shown);
    const span = !months.length ? 'No data' : months.length === 1 ? monthLabel(months[0])
      : `${monthLabel(months[0])} – ${monthLabel(months[months.length - 1])}`;
    const multi = months.length > 1 && CONFIG.uobRule === 'average';
    $('kpiUobLabel').textContent = multi ? 'Total UOB (monthly avg)' : 'Total UOB';
    const historyNote = state.period === 'previous' || state.period === 'ytd' ? ' · Historical periods unavailable in this single snapshot' : '';
    const sourceLabel = dataMode === 'local' ? 'LOCAL JSON PREVIEW · NOT FIRESTORE' : 'FIRESTORE';
    $('context').textContent = `${sourceLabel} · ${span} · ${state.distributor === 'all' ? 'All Units' : state.distributor} · ${state.shown.length} of ${state.rows.length} salesmen${historyNote}`;
    renderSummary(totals);
    renderHead();
    renderTable(totals);
  }

  function openDetail(id) {
    const r = state.rows.find((x) => x.id === id);
    if (!r) return;
    const stat = (label, value) => `<div><small>${label}</small><strong>${value}</strong></div>`;
    $('detailBody').innerHTML = `
      <header>
        <div><h2 id="detailName">${esc(r.name)}</h2><p>Salesman performance details</p></div>
        <button type="button" class="close" aria-label="Close details">×</button>
      </header>
      <p class="detail-context">${esc($('context').textContent.split(' · ').slice(0, 2).join(' · '))}</p>
      <div class="detail-stats">
        ${stat('Overall Target', money(r.totalTarget))}
        ${stat('Overall Achievement', money(r.totalAchievement))}
        ${stat('Overall Achievement %', pctText(r.overall))}
        ${stat('Rank', r.grade ? `${r.grade.code} – ${r.grade.name}` : 'Not ranked')}
      </div>
      ${CONFIG.products.map(({ key, label }) => `
        <section class="product-card">
          <h3>${label} ${pill(r.pct[key])}</h3>
          <div class="bar" aria-hidden="true"><span class="${band(r.pct[key])}" style="width:${Math.min(r.pct[key] || 0, 100)}%"></span></div>
          <div class="detail-stats four">
            ${stat('Target', money(r.target[key]))}${stat('Achievement', money(r.achievement[key]))}
            ${stat('UOB', count(r.uob[key]))}${stat('New UOB', count(r.newUob[key]))}
          </div>
        </section>`).join('')}`;
    $('detail').showModal();
  }

  /* ---------- EVENTS ---------- */
  function bind() {
    const on = (id, event, fn) => $(id).addEventListener(event, fn);
    const set = (key) => (e) => { state[key] = e.target.value; render(); };
    on('distributorFilter', 'change', set('distributor'));
    on('rankFilter', 'change', set('grade'));
    on('searchInput', 'input', set('search'));
    on('fromMonth', 'change', set('from'));
    on('toMonth', 'change', set('to'));
    on('periodFilter', 'change', (e) => {
      document.querySelectorAll('.custom').forEach((el) => { el.hidden = e.target.value !== 'custom'; });
      set('period')(e);
    });
    on('resetButton', 'click', () => {
      Object.assign(state, { distributor: 'all', period: 'current', search: '', grade: 'all', sort: { key: 'overall', dir: -1 } });
      $('distributorFilter').value = 'all'; $('periodFilter').value = 'current';
      $('rankFilter').value = 'all'; $('searchInput').value = '';
      document.querySelectorAll('.custom').forEach((el) => { el.hidden = true; });
      render();
    });
    on('salesHead', 'click', (e) => {
      const button = e.target.closest('[data-sort]');
      if (!button) return;
      const key = button.dataset.sort;
      const ascendingFirst = ['position', 'name', 'code', 'distributorCode', 'distributor', 'salesmanKey', 'email'].includes(key);
      state.sort = { key, dir: state.sort.key === key ? -state.sort.dir : ascendingFirst ? 1 : -1 };
      render();
      $('salesHead').querySelector(`[data-sort="${key}"]`).focus({ preventScroll: true });
    });
    on('salesRows', 'click', (e) => { const tr = e.target.closest('tr[data-id]'); if (tr) openDetail(tr.dataset.id); });
    on('salesRows', 'keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.dataset.id) { e.preventDefault(); openDetail(e.target.dataset.id); }
    });
    on('detail', 'click', (e) => { if (e.target === $('detail') || e.target.closest('.close')) $('detail').close(); });
    on('notifyButton', 'click', () => {
      const panel = $('notifyPanel');
      panel.hidden = !panel.hidden;
      $('notifyButton').setAttribute('aria-expanded', String(!panel.hidden));
    });
    document.querySelector('.sidebar').addEventListener('click', (e) => {
      const link = e.target.closest('a');
      if (link) document.querySelectorAll('.sidebar a').forEach((a) => a.classList.toggle('is-active', a === link));
    });
    on('logoutButton', 'click', logout);
    on('syncExcelButton', 'click', syncExcelNow);
  }

  let syncChannel = null;
  let currentSyncStatus = { status: 'idle', warnings: [], errors: [] };
  const SYNC_CHANNEL_NAME = 'apdpl-salesman-snapshot-updated';

  function formatSyncTime(value) {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
  }

  function renderManualStatus(result) {
    currentSyncStatus = result;
    const labels = { idle: 'Ready', running: 'Sync in progress', success: 'Completed', failed: 'Failed' };
    $('syncState').textContent = labels[result.status] || 'Local service unavailable';
    $('syncTimestamp').textContent = formatSyncTime(result.timestamp);
    $('syncUpdatedCount').textContent = result.updated_record_count == null ? '—' : String(result.updated_record_count);
    $('syncSkippedCount').textContent = result.skipped_record_count == null ? '—' : String(result.skipped_record_count);
    $('syncWarnings').textContent = (result.warnings || []).length
      ? `${result.warnings.length} warning(s). Review the local sync service log for details.`
      : '';
    $('syncErrors').textContent = (result.errors || []).length
      ? 'The local sync reported an error. Review the local sync service log for details.'
      : (result.status === 'failed' ? 'Local Excel sync failed.' : 'No errors.');
    $('syncErrors').hidden = result.status !== 'failed' && !(result.errors || []).length;
    $('syncExcelButton').disabled = result.status === 'running';
    $('syncExcelButton').textContent = result.status === 'running' ? 'Syncing…' : 'Sync Excel Now';
  }

  let dataMode = 'firestore';
  let activeUser = null;
  let localPreviewEligible = false;

  function setAdminHeaderEmail(email) {
    const adminName = document.querySelector('.admin-name');
    adminName.textContent = typeof email === 'string' && email.trim()
      ? `Admin · ${email.trim()}`
      : 'Admin';
  }

  function logout() {
    setAdminHeaderEmail('');
    signOut(auth).catch(showGateError);
  }

  function showGate(message, state = 'signed-out') {
    $('dashboardApp').hidden = true;
    $('authGate').hidden = false;
    $('authGateMessage').textContent = message;
    $('googleSignInButton').hidden = state === 'denied';
    $('authSignOutButton').hidden = !activeUser;
    $('localJsonPreviewButton').hidden = !(['localhost', '127.0.0.1', '::1'].includes(location.hostname) && state === 'network-error' && localPreviewEligible && activeUser && activeUser.emailVerified === true);
  }

  function showGateError(error) {
    console.error('Admin dashboard action failed:', error?.code || 'unknown');
    showGate('Could not complete the requested action. Check your connection and try again.', 'network-error');
  }

  async function loadDashboardData(mode = dataMode, expectedUser = auth.currentUser) {
    if (mode === 'local' && (!localPreviewEligible || !activeUser || activeUser.emailVerified !== true || !isLocalHost())) return;
    try {
      const { records, recordCount } = mode === 'local'
        ? await DataSource.load()
        : await DataSource.load(await loadAdminPerformance());
      if (mode === 'firestore' && auth.currentUser !== expectedUser) return;
      if (mode === 'local' && (!localPreviewEligible || !activeUser || activeUser !== auth.currentUser)) return;
      dataMode = mode;
      $('dashboardApp').hidden = false;
      $('authGate').hidden = true;
      setAdminHeaderEmail(activeUser?.emailVerified === true ? activeUser.email : '');
      $('sampleBadge').hidden = mode !== 'local';
      $('lastSynced').textContent = mode === 'local' ? 'Local JSON preview' : 'Live Firestore';
      $('dashboardFooter').textContent = mode === 'local'
        ? 'Aushad Pharma Distributors Pvt Ltd · Local JSON preview · Not Firestore'
        : 'Aushad Pharma Distributors Pvt Ltd · Live Firestore';
      $('context').textContent = mode === 'local' ? 'LOCAL JSON PREVIEW · NOT FIRESTORE' : 'Live Firestore performance data';
      state.records = records;
      const oldFrom = state.from, oldTo = state.to;
      state.months = [...new Set(records.map((r) => r.month))].sort();
      state.from = state.months.includes(oldFrom) ? oldFrom : state.months[0];
      state.to = state.months.includes(oldTo) ? oldTo : state.months[state.months.length - 1];
      CONFIG.distributors = [...new Set(records.map((r) => r.distributor))];
      if (state.distributor !== 'all' && !CONFIG.distributors.includes(state.distributor)) state.distributor = 'all';
      $('distributorFilter').innerHTML = '<option value="all">All Units</option>' +
        CONFIG.distributors.map((d) => `<option value="${esc(d)}">${esc(d)}</option>`).join('');
      $('distributorFilter').value = state.distributor;
      const options = state.months.map((m) => `<option value="${m}">${monthLabel(m)}</option>`).join('');
      $('fromMonth').innerHTML = $('toMonth').innerHTML = options;
      $('fromMonth').value = state.from;
      $('toMonth').value = state.to;
      if (recordCount !== undefined && recordCount !== records.length) console.warn(`JSON record_count (${recordCount}) differs from loaded salesman records (${records.length}).`);
      render();
    } catch (error) {
      if (mode === 'firestore' && auth.currentUser !== expectedUser) return;
      console.error('Admin dashboard data load failed:', error?.code || 'unknown');
      if (error instanceof DashboardAccessError || String(error?.code || '').includes('permission-denied')) {
        if (mode === 'firestore' && expectedUser && auth.currentUser === expectedUser) {
          try {
            const access = await resolveDashboardRole();
            if (access.role === 'Salesman' && auth.currentUser === expectedUser) {
              window.location.replace(dashboardPathForRole(access.role));
              return;
            }
          } catch (_roleError) {
            // Keep the Admin gate closed unless the shared resolver validates a Salesman role.
          }
        }
        localPreviewEligible = false;
        showGate(error.message || 'This account is not authorized for the Admin Dashboard.', 'denied');
      } else {
        localPreviewEligible = false;
        if (mode === 'firestore' && activeUser && ['localhost', '127.0.0.1', '::1'].includes(location.hostname)) {
          try {
            await verifyAdminAccess();
            localPreviewEligible = true;
          } catch (authorizationError) {
            if (authorizationError instanceof DashboardAccessError || String(authorizationError?.code || '').includes('permission-denied')) {
              showGate(authorizationError.message || 'This account is not authorized for the Admin Dashboard.', 'denied');
              return;
            }
          }
        }
        showGate('Could not load authorized Firestore data. Check your connection and try again. Local JSON preview is available only on localhost after Admin authorization.', 'network-error');
      }
    }
  }

  async function loadManualStatus() {
    try {
      const response = await fetch('/api/status', { cache: 'no-store' });
      if (!response.ok) throw new Error('Local sync service unavailable');
      renderManualStatus(await response.json());
    } catch (_error) {
      renderManualStatus({ status: 'failed', timestamp: null, last_success_timestamp: null,
        updated_record_count: null, skipped_record_count: null, warnings: [],
        errors: ['Local sync service unavailable. Start it with python local_sync_service.py.'] });
    }
  }

  function notifyOtherDashboards(timestamp) {
    const message = { type: 'local-json-updated', timestamp };
    if (syncChannel) syncChannel.postMessage(message);
    else {
      try { localStorage.setItem('apdpl-salesman-snapshot-updated', JSON.stringify(message)); }
      catch (_error) { /* The current dashboard has already refreshed. */ }
    }
  }

  async function syncExcelNow() {
    const button = $('syncExcelButton');
    if (button.disabled) return;
    button.disabled = true;
    renderManualStatus({ ...currentSyncStatus, status: 'running', timestamp: new Date().toISOString(), errors: [], warnings: [] });
    try {
      const response = await fetch('/api/sync', { method: 'POST', cache: 'no-store' });
      const result = await response.json();
      renderManualStatus(result);
      if (!response.ok || result.status !== 'success') {
        if (result.status === 'running') window.setTimeout(loadManualStatus, 800);
        return;
      }
      if (dataMode === 'local') {
        await loadDashboardData('local');
        notifyOtherDashboards(result.timestamp);
      } else {
        $('syncWarnings').textContent = 'The local JSON file was updated. The Firestore dashboard view was not changed.';
      }
    } catch (_error) {
      renderManualStatus({ status: 'failed', timestamp: new Date().toISOString(),
        last_success_timestamp: currentSyncStatus.last_success_timestamp || null,
        updated_record_count: 0, skipped_record_count: 0, warnings: [],
        errors: ['Could not reach the local sync service. Start it with python local_sync_service.py.'] });
    } finally {
      if (currentSyncStatus.status !== 'running') button.disabled = false;
    }
  }

  function isLocalHost() { return ['localhost', '127.0.0.1', '::1'].includes(location.hostname); }

  async function init() {
    bind();
    $('googleSignInButton').addEventListener('click', async () => {
      try { await signInWithPopup(auth, googleProvider); }
      catch (error) { showGateError(error); }
    });
    $('authSignOutButton').addEventListener('click', logout);
    $('localJsonPreviewButton').addEventListener('click', () => {
      if (localPreviewEligible && activeUser?.emailVerified === true && isLocalHost()) loadDashboardData('local');
    });
    if (!isLocalHost()) document.querySelector('.manual-sync').hidden = true;
    if ('BroadcastChannel' in window) {
      syncChannel = new BroadcastChannel(SYNC_CHANNEL_NAME);
      syncChannel.onmessage = (event) => {
        if (event.data && event.data.type === 'local-json-updated' && dataMode === 'local' && localPreviewEligible && activeUser) loadDashboardData('local');
      };
    }
    onAuthStateChanged(auth, async (user) => {
      activeUser = user || null;
      localPreviewEligible = false;
      if (!user) {
        setAdminHeaderEmail('');
        showGate('Sign in with your authorized Google account to continue.');
        return;
      }
      if (user.emailVerified !== true) {
        setAdminHeaderEmail('');
        showGate('This Google account must have a verified email address.', 'denied');
        return;
      }
      showGate('Checking Admin authorization…');
      await loadDashboardData('firestore', user);
      if (isLocalHost()) await loadManualStatus();
    });
  }

  window.APDPL = { CONFIG, DataSource, Calc, Query };
  init();
