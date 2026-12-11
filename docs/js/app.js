const PAGE_SIZE = 50;

const state = {
  summary: null,
  db: null,
  dbLoadingPromise: null,
  charts: {},
  explorerPage: 0,
  explorerTotal: 0,
  lastSqlResult: null,
  selectedParentCategory: null,
};

const PALETTE = [
  '#6366f1', '#10b981', '#f59e0b', '#06b6d4',
  '#ec4899', '#8b5cf6', '#14b8a6', '#f97316',
];

function fmtNum(n) {
  return n == null ? '—' : Number(n).toLocaleString('en-US');
}

function fmtHkd(n) {
  return n == null ? '—' : `HK$${Number(n).toLocaleString('en-US')}`;
}

function escapeHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getThemeColors() {
  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  return {
    text: isLight ? '#334155' : '#cbd5e1',
    muted: isLight ? '#64748b' : '#94a3b8',
    grid: isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(148, 163, 184, 0.12)',
  };
}

// --- Tabs & Navigation ---
function switchTab(tabName) {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabName}`);
  });

  if (tabName === 'explorer') {
    ensureDbLoaded().then(() => runExplorerQuery(0));
  } else if (tabName === 'sql') {
    ensureDbLoaded();
  }
}

function drillToExplorer({ category = '', subCategory = '', district = '', search = '' }) {
  document.getElementById('f-category').value = category;
  populateSubcategoryDropdown(category);
  document.getElementById('f-subcategory').value = subCategory;
  document.getElementById('f-district').value = district;
  document.getElementById('f-search').value = search;
  document.getElementById('f-month').value = '';
  document.getElementById('f-worktype').value = '';
  document.getElementById('f-min-salary').value = '';
  switchTab('explorer');
}

// --- SQLite WebAssembly Loader ---
function setDbStatus(mode, text) {
  const dot = document.querySelector('#db-status .status-dot');
  dot.className = `status-dot ${mode}`;
  document.getElementById('db-status-text').textContent = text;
}

async function ensureDbLoaded() {
  if (state.db) return state.db;
  if (state.dbLoadingPromise) return state.dbLoadingPromise;

  const banner = document.getElementById('explorer-loading');
  banner.classList.remove('hidden');
  setDbStatus('loading', 'SQLite: Loading…');

  state.dbLoadingPromise = (async () => {
    try {
      const SQL = await initSqlJs({
        locateFile: (file) => `https://cdn.jsdelivr.net/npm/sql.js@1.12.0/dist/${file}`,
      });

      const resp = await fetch('data/jobsdb_web.sqlite.gz');
      if (!resp.ok) throw new Error(`HTTP ${resp.status} fetching SQLite DB`);

      let buffer;
      if (typeof DecompressionStream !== 'undefined') {
        const ds = new DecompressionStream('gzip');
        const decompressedStream = resp.body.pipeThrough(ds);
        buffer = await new Response(decompressedStream).arrayBuffer();
      } else {
        throw new Error('Browser does not support DecompressionStream');
      }

      state.db = new SQL.Database(new Uint8Array(buffer));
      setDbStatus('ready', 'SQLite: Ready (112.4k)');
      return state.db;
    } catch (err) {
      console.error(err);
      setDbStatus('error', 'SQLite: Error');
      document.getElementById('explorer-count').textContent = `Failed to load SQLite DB: ${err.message}`;
      throw err;
    } finally {
      banner.classList.add('hidden');
    }
  })();

  return state.dbLoadingPromise;
}

// --- Overview Rendering ---
function renderOverview(summary) {
  const { kpis } = summary;
  document.getElementById('header-subtitle').textContent =
    `${kpis.min_date} to ${kpis.max_date} · ${fmtNum(kpis.total_jobs)} Job Postings`;

  document.getElementById('kpi-total-jobs').textContent = fmtNum(kpis.total_jobs);
  document.getElementById('kpi-date-range').textContent = `${kpis.min_date} → ${kpis.max_date}`;

  document.getElementById('kpi-companies').textContent = fmtNum(kpis.total_companies);
  document.getElementById('kpi-categories-count').textContent =
    `${kpis.total_categories} categories · ${kpis.total_districts} districts`;

  document.getElementById('kpi-median-salary').textContent = fmtHkd(kpis.median_monthly_salary);
  document.getElementById('kpi-avg-salary').textContent = `Mean: ${fmtHkd(kpis.avg_monthly_salary)} / mo`;

  const discPct = ((kpis.jobs_with_salary / kpis.total_jobs) * 100).toFixed(1);
  document.getElementById('kpi-salary-rate').textContent = `${discPct}%`;
  document.getElementById('kpi-salary-count').textContent = `${fmtNum(kpis.jobs_with_salary)} postings with salary`;

  populateFilterDropdowns(summary);
  renderCategoryHierarchy(summary);
  renderTables(summary);
  renderCharts(summary);
}

function renderCategoryHierarchy(summary) {
  const parentListEl = document.getElementById('cat-parent-list');
  const cats = summary.categories || [];
  if (!cats.length) return;

  if (!state.selectedParentCategory || !summary.category_tree?.[state.selectedParentCategory]) {
    state.selectedParentCategory =
      cats.find((c) => c.category === 'Accounting')?.category || cats[0].category;
  }

  parentListEl.innerHTML = cats
    .map(
      (c) => `
      <button class="cat-parent-item ${c.category === state.selectedParentCategory ? 'active' : ''}"
              data-cat="${escapeHtml(c.category)}">
        <span>${escapeHtml(c.category)}</span>
        <span class="cat-parent-count">${fmtNum(c.count)}</span>
      </button>`
    )
    .join('');

  parentListEl.querySelectorAll('.cat-parent-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedParentCategory = btn.dataset.cat;
      parentListEl.querySelectorAll('.cat-parent-item').forEach((b) => {
        b.classList.toggle('active', b.dataset.cat === state.selectedParentCategory);
      });
      renderCategoryChildren(summary, state.selectedParentCategory);
    });
  });

  renderCategoryChildren(summary, state.selectedParentCategory);
}

function renderCategoryChildren(summary, parentCat) {
  const parentInfo = summary.categories.find((c) => c.category === parentCat);
  const children = summary.category_tree?.[parentCat] || [];
  const total = parentInfo ? parentInfo.count : children.reduce((s, c) => s + c.count, 0);

  document.getElementById('cat-child-title').textContent = `All ${parentCat}`;
  document.getElementById('cat-child-meta').textContent =
    `${fmtNum(total)} jobs · ${children.length} sub-categories · Avg ${fmtHkd(parentInfo?.avg_salary)}`;

  const tbody = document.querySelector('#table-cat-children tbody');
  tbody.innerHTML = children
    .map((ch) => {
      const pct = total ? ((ch.count / total) * 100).toFixed(1) : '0.0';
      return `
      <tr class="clickable-row" data-sub="${escapeHtml(ch.sub_category)}">
        <td>${escapeHtml(ch.sub_category)}</td>
        <td class="num">${fmtNum(ch.count)}</td>
        <td class="num">
          <span class="cat-share-wrap">
            <span class="cat-share-bar"><span class="cat-share-fill" style="width:${Math.min(100, Number(pct))}%"></span></span>
            <span>${pct}%</span>
          </span>
        </td>
        <td class="num">${fmtHkd(ch.avg_salary)}</td>
      </tr>`;
    })
    .join('');

  tbody.querySelectorAll('tr').forEach((tr) => {
    tr.addEventListener('click', () =>
      drillToExplorer({ category: parentCat, subCategory: tr.dataset.sub })
    );
  });
}

function populateSubcategoryDropdown(category) {
  const subSel = document.getElementById('f-subcategory');
  subSel.innerHTML = '';

  if (!category || !state.summary?.category_tree?.[category]) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'All Sub-Categories';
    subSel.appendChild(opt);
    subSel.disabled = true;
    return;
  }

  const parentInfo = state.summary.categories.find((c) => c.category === category);
  const allOpt = document.createElement('option');
  allOpt.value = '';
  allOpt.textContent = `All ${category} (${fmtNum(parentInfo?.count)})`;
  subSel.appendChild(allOpt);

  state.summary.category_tree[category].forEach((ch) => {
    const opt = document.createElement('option');
    opt.value = ch.sub_category;
    opt.textContent = `${ch.sub_category} (${fmtNum(ch.count)})`;
    subSel.appendChild(opt);
  });
  subSel.disabled = false;
}

function populateFilterDropdowns(summary) {
  const monthSel = document.getElementById('f-month');
  summary.monthly_trend.forEach((m) => {
    const opt = document.createElement('option');
    opt.value = m.month;
    opt.textContent = `${m.month} (${fmtNum(m.count)})`;
    monthSel.appendChild(opt);
  });

  const catSel = document.getElementById('f-category');
  summary.categories.forEach((c) => {
    const opt = document.createElement('option');
    opt.value = c.category;
    opt.textContent = `${c.category} (${fmtNum(c.count)})`;
    catSel.appendChild(opt);
  });

  const distSel = document.getElementById('f-district');
  summary.districts.forEach((d) => {
    const opt = document.createElement('option');
    opt.value = d.district;
    opt.textContent = `${d.district} (${fmtNum(d.count)})`;
    distSel.appendChild(opt);
  });
}

function renderTables(summary) {
  const compBody = document.querySelector('#table-companies tbody');
  compBody.innerHTML = summary.top_companies
    .slice(0, 15)
    .map(
      (r, i) => `
      <tr class="clickable-row" data-company="${escapeHtml(r.company)}">
        <td>${i + 1}</td>
        <td>${escapeHtml(r.company)}</td>
        <td class="num">${fmtNum(r.count)}</td>
        <td class="num">${fmtHkd(r.avg_salary)}</td>
      </tr>`
    )
    .join('');

  compBody.querySelectorAll('tr').forEach((tr) => {
    tr.addEventListener('click', () => drillToExplorer({ search: tr.dataset.company }));
  });

  const subBody = document.querySelector('#table-subcategories tbody');
  subBody.innerHTML = summary.top_subcategories
    .slice(0, 15)
    .map(
      (r, i) => `
      <tr class="clickable-row" data-cat="${escapeHtml(r.category)}" data-sub="${escapeHtml(r.sub_category)}">
        <td>${i + 1}</td>
        <td>
          <div>${escapeHtml(r.sub_category)}</div>
          <div style="font-size:0.74rem;color:var(--text-muted)">${escapeHtml(r.category)}</div>
        </td>
        <td class="num">${fmtNum(r.count)}</td>
        <td class="num">${fmtHkd(r.avg_salary)}</td>
      </tr>`
    )
    .join('');

  subBody.querySelectorAll('tr').forEach((tr) => {
    tr.addEventListener('click', () =>
      drillToExplorer({ category: tr.dataset.cat, subCategory: tr.dataset.sub })
    );
  });
}

function destroyCharts() {
  Object.values(state.charts).forEach((c) => c.destroy());
  state.charts = {};
}

function renderCharts(summary) {
  destroyCharts();
  const tc = getThemeColors();
  Chart.defaults.color = tc.text;
  Chart.defaults.font.family = "'Inter', sans-serif";

  // 1. Monthly Trend + Avg Salary
  state.charts.monthly = new Chart(document.getElementById('chart-monthly'), {
    type: 'bar',
    data: {
      labels: summary.monthly_trend.map((d) => d.month),
      datasets: [
        {
          label: 'Job Postings',
          data: summary.monthly_trend.map((d) => d.count),
          backgroundColor: 'rgba(99, 102, 241, 0.75)',
          borderRadius: 6,
          yAxisID: 'y',
        },
        {
          label: 'Avg Monthly Salary (HKD)',
          data: summary.monthly_trend.map((d) => d.avg_salary),
          type: 'line',
          borderColor: '#10b981',
          backgroundColor: '#10b981',
          tension: 0.3,
          yAxisID: 'y1',
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: { grid: { display: false } },
        y: {
          position: 'left',
          grid: { color: tc.grid },
          ticks: { callback: (v) => fmtNum(v) },
        },
        y1: {
          position: 'right',
          grid: { display: false },
          ticks: { callback: (v) => `HK$${Math.round(v / 1000)}k` },
        },
      },
    },
  });

  // 2. Salary Buckets
  state.charts.salary = new Chart(document.getElementById('chart-salary'), {
    type: 'bar',
    data: {
      labels: summary.salary_buckets.map((d) => d.bucket),
      datasets: [
        {
          label: 'Postings',
          data: summary.salary_buckets.map((d) => d.count),
          backgroundColor: '#10b981',
          borderRadius: 6,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { grid: { display: false } },
        y: { grid: { color: tc.grid } },
      },
    },
  });

  // 3. Top 15 Categories
  const topCats = summary.categories.slice(0, 15);
  state.charts.categories = new Chart(document.getElementById('chart-categories'), {
    type: 'bar',
    data: {
      labels: topCats.map((d) => d.category),
      datasets: [
        {
          label: 'Job Postings',
          data: topCats.map((d) => d.count),
          backgroundColor: '#6366f1',
          borderRadius: 5,
        },
      ],
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      onClick: (_, elements) => {
        if (elements.length) {
          const idx = elements[0].index;
          drillToExplorer({ category: topCats[idx].category });
        }
      },
      scales: {
        x: { grid: { color: tc.grid } },
        y: { grid: { display: false } },
      },
    },
  });

  // 4. Top 15 Districts
  const topDist = summary.districts.slice(0, 15);
  state.charts.districts = new Chart(document.getElementById('chart-districts'), {
    type: 'bar',
    data: {
      labels: topDist.map((d) => d.district),
      datasets: [
        {
          label: 'Job Postings',
          data: topDist.map((d) => d.count),
          backgroundColor: '#06b6d4',
          borderRadius: 5,
        },
      ],
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      onClick: (_, elements) => {
        if (elements.length) {
          const idx = elements[0].index;
          drillToExplorer({ district: topDist[idx].district });
        }
      },
      scales: {
        x: { grid: { color: tc.grid } },
        y: { grid: { display: false } },
      },
    },
  });

  // 5. Work Types Doughnut
  state.charts.worktypes = new Chart(document.getElementById('chart-worktypes'), {
    type: 'doughnut',
    data: {
      labels: summary.work_types.map((d) => d.work_type),
      datasets: [
        {
          data: summary.work_types.map((d) => d.count),
          backgroundColor: PALETTE,
          borderWidth: 0,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { position: 'bottom' },
      },
    },
  });

  // 6. Category Monthly Trend (Top 6 categories)
  const months = summary.monthly_trend.map((m) => m.month);
  const top6Cats = summary.categories.slice(0, 6).map((c) => c.category);
  const lookup = new Map();
  summary.category_monthly.forEach((row) => {
    lookup.set(`${row.month}__${row.category}`, row.count);
  });

  state.charts.catTrend = new Chart(document.getElementById('chart-cat-trend'), {
    type: 'line',
    data: {
      labels: months,
      datasets: top6Cats.map((cat, idx) => ({
        label: cat.length > 26 ? `${cat.slice(0, 24)}…` : cat,
        data: months.map((m) => lookup.get(`${m}__${cat}`) || 0),
        borderColor: PALETTE[idx % PALETTE.length],
        backgroundColor: PALETTE[idx % PALETTE.length],
        tension: 0.3,
      })),
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { position: 'bottom', labels: { boxWidth: 12 } },
      },
      scales: {
        x: { grid: { display: false } },
        y: { grid: { color: tc.grid } },
      },
    },
  });
}

// --- Job Explorer (SQLite Queries) ---
function buildExplorerWhere() {
  const clauses = [];
  const params = [];

  const search = document.getElementById('f-search').value.trim();
  const month = document.getElementById('f-month').value;
  const cat = document.getElementById('f-category').value;
  const subCat = document.getElementById('f-subcategory').value;
  const dist = document.getElementById('f-district').value;
  const wt = document.getElementById('f-worktype').value;
  const minSal = document.getElementById('f-min-salary').value.trim();

  if (search) {
    clauses.push('(title LIKE ? OR company_name LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
  }
  if (month) {
    clauses.push('listing_month = ?');
    params.push(month);
  }
  if (cat) {
    clauses.push('category = ?');
    params.push(cat);
  }
  if (subCat) {
    clauses.push('sub_category = ?');
    params.push(subCat);
  }
  if (dist) {
    clauses.push('district = ?');
    params.push(dist);
  }
  if (wt) {
    clauses.push('work_type LIKE ?');
    params.push(`%${wt}%`);
  }
  if (minSal && !Number.isNaN(Number(minSal))) {
    clauses.push('salary_monthly_min >= ?');
    params.push(Number(minSal));
  }

  return {
    whereSql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
  };
}

function runExplorerQuery(page = 0) {
  if (!state.db) return;
  state.explorerPage = page;

  const { whereSql, params } = buildExplorerWhere();
  const sortVal = document.getElementById('f-sort').value;
  const orderSql =
    sortVal === 'salary_desc'
      ? 'ORDER BY COALESCE(salary_monthly_max, 0) DESC, listing_date DESC'
      : sortVal === 'salary_asc'
      ? 'ORDER BY CASE WHEN salary_monthly_min IS NULL THEN 1 ELSE 0 END, salary_monthly_min ASC'
      : 'ORDER BY listing_date DESC';

  const countStmt = state.db.prepare(`SELECT COUNT(*) FROM jobs ${whereSql}`);
  countStmt.bind(params);
  countStmt.step();
  const total = countStmt.get()[0];
  countStmt.free();
  state.explorerTotal = total;

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  document.getElementById('explorer-count').textContent =
    `Showing ${fmtNum(total)} matching jobs`;
  document.getElementById('page-info').textContent =
    `Page ${page + 1} of ${fmtNum(totalPages)}`;
  document.getElementById('btn-prev').disabled = page <= 0;
  document.getElementById('btn-next').disabled = page + 1 >= totalPages;

  const offset = page * PAGE_SIZE;
  const rowsStmt = state.db.prepare(`
    SELECT listing_date, title, company_name, category, sub_category, district, work_type, salary_raw, job_link
    FROM jobs
    ${whereSql}
    ${orderSql}
    LIMIT ${PAGE_SIZE} OFFSET ${offset}
  `);
  rowsStmt.bind(params);

  const tbody = document.querySelector('#table-explorer tbody');
  const htmlRows = [];
  while (rowsStmt.step()) {
    const [date, title, company, cat, subCat, dist, wt, sal, link] = rowsStmt.get();
    htmlRows.push(`
      <tr>
        <td style="white-space:nowrap">${escapeHtml(date)}</td>
        <td><a class="job-link" href="${escapeHtml(link)}" target="_blank" rel="noopener">${escapeHtml(title)}</a></td>
        <td>${escapeHtml(company || 'Confidential')}</td>
        <td>
          <span class="badge">${escapeHtml(cat)}</span>
          <div class="subcat-label">${escapeHtml(subCat)}</div>
        </td>
        <td>${escapeHtml(dist)}</td>
        <td>${escapeHtml(wt)}</td>
        <td class="num" style="white-space:nowrap">${escapeHtml(sal || '—')}</td>
      </tr>
    `);
  }
  rowsStmt.free();
  tbody.innerHTML = htmlRows.join('') || '<tr><td colspan="7">No matching jobs found.</td></tr>';
}

// --- SQL Console ---
async function executeCustomSql() {
  const db = await ensureDbLoaded();
  const sql = document.getElementById('sql-editor').value.trim();
  const errEl = document.getElementById('sql-error');
  const metaEl = document.getElementById('sql-meta');
  const exportBtn = document.getElementById('btn-export-csv');
  const thead = document.querySelector('#table-sql thead');
  const tbody = document.querySelector('#table-sql tbody');

  errEl.classList.add('hidden');
  if (!sql) return;

  const t0 = performance.now();
  try {
    const results = db.exec(sql);
    const elapsed = (performance.now() - t0).toFixed(1);

    if (!results.length) {
      thead.innerHTML = '';
      tbody.innerHTML = '';
      metaEl.textContent = `Query executed in ${elapsed} ms (0 rows returned).`;
      state.lastSqlResult = null;
      exportBtn.disabled = true;
      return;
    }

    const { columns, values } = results[0];
    const displayRows = values.slice(0, 500);
    state.lastSqlResult = { columns, values };
    exportBtn.disabled = values.length === 0;

    metaEl.textContent = `Returned ${fmtNum(values.length)} rows in ${elapsed} ms${
      values.length > 500 ? ' (showing first 500)' : ''
    }.`;

    thead.innerHTML = `<tr>${columns.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}</tr>`;
    tbody.innerHTML = displayRows
      .map(
        (row) =>
          `<tr>${row
            .map((cell) => `<td>${cell == null ? '<span style="color:var(--text-muted)">NULL</span>' : escapeHtml(cell)}</td>`)
            .join('')}</tr>`
      )
      .join('');
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
    metaEl.textContent = '';
    exportBtn.disabled = true;
  }
}

function exportLastSqlCsv() {
  if (!state.lastSqlResult) return;
  const { columns, values } = state.lastSqlResult;
  const csvEscape = (v) => {
    if (v == null) return '';
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [
    columns.map(csvEscape).join(','),
    ...values.map((row) => row.map(csvEscape).join(',')),
  ];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'jobsdb_query_result.csv';
  a.click();
  URL.revokeObjectURL(url);
}

// --- Initialization ---
async function init() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.getElementById('theme-toggle').addEventListener('click', () => {
    const html = document.documentElement;
    const next = html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    html.setAttribute('data-theme', next);
    document.getElementById('theme-toggle').textContent = next === 'dark' ? '☀' : '🌙';
    if (state.summary) renderCharts(state.summary);
  });

  document.getElementById('btn-view-parent-jobs').addEventListener('click', () => {
    if (state.selectedParentCategory) {
      drillToExplorer({ category: state.selectedParentCategory });
    }
  });

  document.getElementById('f-category').addEventListener('change', (e) => {
    populateSubcategoryDropdown(e.target.value);
    runExplorerQuery(0);
  });
  document.getElementById('f-subcategory').addEventListener('change', () => runExplorerQuery(0));

  document.getElementById('btn-apply-filters').addEventListener('click', () => runExplorerQuery(0));
  document.getElementById('f-search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') runExplorerQuery(0);
  });
  document.getElementById('btn-reset-filters').addEventListener('click', () => {
    ['f-search', 'f-month', 'f-category', 'f-district', 'f-worktype', 'f-min-salary'].forEach(
      (id) => (document.getElementById(id).value = '')
    );
    populateSubcategoryDropdown('');
    document.getElementById('f-sort').value = 'date_desc';
    runExplorerQuery(0);
  });
  document.getElementById('btn-prev').addEventListener('click', () => {
    if (state.explorerPage > 0) runExplorerQuery(state.explorerPage - 1);
  });
  document.getElementById('btn-next').addEventListener('click', () => {
    runExplorerQuery(state.explorerPage + 1);
  });

  document.getElementById('btn-run-sql').addEventListener('click', executeCustomSql);
  document.getElementById('sql-editor').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      executeCustomSql();
    }
  });
  document.getElementById('btn-export-csv').addEventListener('click', exportLastSqlCsv);

  document.querySelectorAll('#sql-presets .chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.getElementById('sql-editor').value = chip.dataset.sql;
      executeCustomSql();
    });
  });

  const resp = await fetch('data/summary.json');
  state.summary = await resp.json();
  renderOverview(state.summary);
}

init();
