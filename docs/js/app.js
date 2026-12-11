const PAGE_SIZE = 50;

const state = {
  summary: null,
  db: null,
  dbLoadingPromise: null,
  charts: {},
  daCharts: {},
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
    ensureDbLoaded().then((db) => {
      if (db) runExplorerQuery(0);
    });
  } else if (tabName === 'analysis') {
    ensureDbLoaded().then((db) => {
      if (db) runDeepAnalysis();
    });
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
  if (!state.summary) {
    document.getElementById('upload-panel').classList.remove('hidden');
    document.getElementById('explorer-count').textContent =
      'Upload .xlsx files above to browse jobs in SQLite.';
    return null;
  }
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
      state.dbLoadingPromise = null;
      setDbStatus('loading', 'SQLite: Upload .xlsx');
      document.getElementById('explorer-count').textContent =
        'No preloaded SQLite DB — upload .xlsx files above to query jobs.';
      document.getElementById('upload-panel').classList.remove('hidden');
      return null;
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

function populateSubcategoryDropdown(category, targetId = 'f-subcategory') {
  const subSel = document.getElementById(targetId);
  if (!subSel) return;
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
  const fillSelect = (id, defaultLabel, items, getVal, getLabel) => {
    const sel = document.getElementById(id);
    if (!sel) return;
    sel.innerHTML = `<option value="">${defaultLabel}</option>`;
    items.forEach((item) => {
      const opt = document.createElement('option');
      opt.value = getVal(item);
      opt.textContent = getLabel(item);
      sel.appendChild(opt);
    });
  };

  fillSelect('f-month', 'All Months', summary.monthly_trend, (m) => m.month, (m) => `${m.month} (${fmtNum(m.count)})`);
  fillSelect('f-category', 'All Categories', summary.categories, (c) => c.category, (c) => `${c.category} (${fmtNum(c.count)})`);
  fillSelect('f-district', 'All Districts', summary.districts, (d) => d.district, (d) => `${d.district} (${fmtNum(d.count)})`);
  populateSubcategoryDropdown('', 'f-subcategory');

  fillSelect('da-month-from', 'Earliest', summary.monthly_trend, (m) => m.month, (m) => m.month);
  fillSelect('da-month-to', 'Latest', summary.monthly_trend, (m) => m.month, (m) => m.month);
  fillSelect('da-category', 'All Categories', summary.categories, (c) => c.category, (c) => `${c.category} (${fmtNum(c.count)})`);
  fillSelect('da-district', 'All Districts', summary.districts, (d) => d.district, (d) => `${d.district} (${fmtNum(d.count)})`);
  populateSubcategoryDropdown('', 'da-subcategory');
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
  if (!db) return;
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

// --- Client-Side .xlsx Parser & In-Browser SQLite Builder ---
function decodeXmlEntities(str) {
  if (!str || str.indexOf('&') === -1) return str;
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function stripXmlTags(xmlFragment) {
  return decodeXmlEntities(xmlFragment.replace(/<[^>]+>/g, ''));
}

function parseSharedStrings(xmlText) {
  const strings = [];
  let pos = 0;
  while (true) {
    const start = xmlText.indexOf('<si', pos);
    if (start === -1) break;
    const tagEnd = xmlText.indexOf('>', start);
    const end = xmlText.indexOf('</si>', tagEnd);
    if (end === -1) break;
    strings.push(stripXmlTags(xmlText.slice(tagEnd + 1, end)));
    pos = end + 5;
  }
  return strings;
}

function parseRowCells(rowXml, sharedStrings) {
  const cols = {};
  let pos = 0;
  while (true) {
    const cStart = rowXml.indexOf('<c ', pos);
    if (cStart === -1) break;
    const cTagEnd = rowXml.indexOf('>', cStart);
    if (cTagEnd === -1) break;

    const openTag = rowXml.slice(cStart, cTagEnd + 1);
    if (openTag.endsWith('/>')) {
      pos = cTagEnd + 1;
      continue;
    }

    const cEnd = rowXml.indexOf('</c>', cTagEnd);
    if (cEnd === -1) break;

    const refMatch = openTag.match(/r="([A-Z]+)\d+"/);
    if (refMatch) {
      const col = refMatch[1];
      const tMatch = openTag.match(/t="([^"]+)"/);
      const cellType = tMatch ? tMatch[1] : null;
      const body = rowXml.slice(cTagEnd + 1, cEnd);

      let val = null;
      const isIdx = body.indexOf('<is>');
      if (isIdx !== -1) {
        const isEnd = body.indexOf('</is>', isIdx);
        if (isEnd !== -1) {
          val = stripXmlTags(body.slice(isIdx + 4, isEnd));
        }
      } else {
        const vIdx = body.indexOf('<v>');
        if (vIdx !== -1) {
          const vEnd = body.indexOf('</v>', vIdx);
          if (vEnd !== -1) {
            val = decodeXmlEntities(body.slice(vIdx + 3, vEnd));
            if (cellType === 's' && sharedStrings.length) {
              val = sharedStrings[Number(val)] ?? val;
            }
          }
        }
      }
      cols[col] = val;
    }
    pos = cEnd + 4;
  }
  return cols;
}

function parseSalaryClient(raw) {
  if (!raw) return [null, null];
  const text = String(raw).trim();
  const lower = text.toLowerCase();

  let period = 'unknown';
  if (/per hour|\/hr|p\.h\.|hourly|\/hour/.test(lower)) period = 'hour';
  else if (/per day|\/day|daily/.test(lower)) period = 'day';
  else if (/per week|\/week|weekly/.test(lower)) period = 'week';
  else if (/per annum|per year|\/yr|\/year|p\.a\.|annual/.test(lower)) period = 'year';
  else if (/per month|\/month|\/mth|p\.m\.|monthly/.test(lower)) period = 'month';

  const nums = [];
  const re = /(\d[\d,]*(?:\.\d+)?)\s*(k)?/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    let val = parseFloat(m[1].replace(/,/g, ''));
    if (Number.isNaN(val)) continue;
    if (m[2]) val *= 1000;
    nums.push(val);
  }
  if (!nums.length) return [null, null];

  let sMin = nums[0];
  let sMax = nums.length >= 2 ? nums[1] : nums[0];
  if (sMax < sMin) [sMin, sMax] = [sMax, sMin];

  if (period === 'unknown') {
    if (sMin >= 5000) period = 'month';
    else if (sMin >= 40 && sMin <= 1000) period = 'hour';
  }

  const factorMap = { month: 1, year: 1 / 12, week: 4.33, day: 22, hour: 176 };
  const factor = factorMap[period];
  if (!factor) return [null, null];

  const mMin = Math.round(sMin * factor);
  const mMax = Math.round(sMax * factor);
  if (mMin < 2000 || mMax > 1000000) return [null, null];
  return [mMin, mMax];
}

function parseClassificationClient(raw) {
  if (!raw) return ['Unspecified', 'Unspecified'];
  const s = String(raw);
  const idx = s.indexOf(' - ');
  if (idx !== -1) return [s.slice(0, idx).trim(), s.slice(idx + 3).trim()];
  return [s.trim(), 'General'];
}

function parseDistrictClient(raw) {
  if (!raw) return 'Unspecified';
  const s = String(raw);
  const idx = s.indexOf(', ');
  return idx !== -1 ? s.slice(idx + 2).trim() : s.trim();
}

function computeSummaryFromDb(db) {
  const qAll = (sql) => {
    const res = db.exec(sql);
    return res.length ? res[0].values : [];
  };

  const kpiRow = qAll(`
    SELECT
      COUNT(*),
      COUNT(DISTINCT company_name),
      COUNT(DISTINCT category),
      COUNT(DISTINCT district),
      COUNT(salary_monthly_min),
      ROUND(AVG((salary_monthly_min + salary_monthly_max) / 2.0)),
      MIN(listing_date),
      MAX(listing_date)
    FROM jobs
  `)[0] || [0, 0, 0, 0, 0, null, '', ''];

  const medRow = qAll(`
    SELECT (salary_monthly_min + salary_monthly_max) / 2.0 AS mid
    FROM jobs
    WHERE salary_monthly_min IS NOT NULL
    ORDER BY mid
    LIMIT 1 OFFSET (SELECT COUNT(*) / 2 FROM jobs WHERE salary_monthly_min IS NOT NULL)
  `)[0];

  const monthly_trend = qAll(`
    SELECT listing_month, COUNT(*), ROUND(AVG((salary_monthly_min + salary_monthly_max) / 2.0))
    FROM jobs
    WHERE listing_month IS NOT NULL
    GROUP BY listing_month
    ORDER BY listing_month
  `).map(([month, count, avg_salary]) => ({ month, count, avg_salary }));

  const categories = qAll(`
    SELECT category, COUNT(*) AS cnt, COUNT(salary_monthly_min),
           ROUND(AVG((salary_monthly_min + salary_monthly_max) / 2.0))
    FROM jobs
    GROUP BY category
    ORDER BY cnt DESC
  `).map(([category, count, salary_count, avg_salary]) => ({
    category,
    count,
    salary_count,
    avg_salary,
  }));

  const category_tree = {};
  qAll(`
    SELECT category, sub_category, COUNT(*) AS cnt,
           ROUND(AVG((salary_monthly_min + salary_monthly_max) / 2.0))
    FROM jobs
    GROUP BY category, sub_category
    ORDER BY category ASC, cnt DESC, sub_category ASC
  `).forEach(([cat, sub_category, count, avg_salary]) => {
    if (!category_tree[cat]) category_tree[cat] = [];
    category_tree[cat].push({ sub_category, count, avg_salary });
  });

  const top_subcategories = qAll(`
    SELECT category, sub_category, COUNT(*) AS cnt,
           ROUND(AVG((salary_monthly_min + salary_monthly_max) / 2.0))
    FROM jobs
    GROUP BY category, sub_category
    ORDER BY cnt DESC
    LIMIT 25
  `).map(([category, sub_category, count, avg_salary]) => ({
    category,
    sub_category,
    count,
    avg_salary,
  }));

  const work_types = qAll(`
    SELECT
      CASE
        WHEN work_type LIKE '%Full time%' AND work_type NOT LIKE '%,%' THEN 'Full time'
        WHEN work_type LIKE '%Contract/Temp%' AND work_type NOT LIKE '%,%' THEN 'Contract/Temp'
        WHEN work_type LIKE '%Part time%' AND work_type NOT LIKE '%,%' THEN 'Part time'
        WHEN work_type LIKE '%Casual/Vacation%' AND work_type NOT LIKE '%,%' THEN 'Casual/Vacation'
        ELSE 'Multiple / Hybrid'
      END AS wt,
      COUNT(*) AS cnt
    FROM jobs
    GROUP BY wt
    ORDER BY cnt DESC
  `).map(([work_type, count]) => ({ work_type, count }));

  const districts = qAll(`
    SELECT district, COUNT(*) AS cnt,
           ROUND(AVG((salary_monthly_min + salary_monthly_max) / 2.0))
    FROM jobs
    GROUP BY district
    ORDER BY cnt DESC
    LIMIT 25
  `).map(([district, count, avg_salary]) => ({ district, count, avg_salary }));

  const top_companies = qAll(`
    SELECT company_name, COUNT(*) AS cnt,
           ROUND(AVG((salary_monthly_min + salary_monthly_max) / 2.0))
    FROM jobs
    WHERE company_name IS NOT NULL AND company_name != ''
    GROUP BY company_name
    ORDER BY cnt DESC
    LIMIT 25
  `).map(([company, count, avg_salary]) => ({ company, count, avg_salary }));

  const salary_buckets = qAll(`
    SELECT
      CASE
        WHEN mid < 15000 THEN '< $15k'
        WHEN mid < 20000 THEN '$15k–$20k'
        WHEN mid < 25000 THEN '$20k–$25k'
        WHEN mid < 35000 THEN '$25k–$35k'
        WHEN mid < 50000 THEN '$35k–$50k'
        WHEN mid < 75000 THEN '$50k–$75k'
        WHEN mid < 100000 THEN '$75k–$100k'
        ELSE '$100k+'
      END AS bucket,
      COUNT(*) AS cnt
    FROM (
      SELECT (salary_monthly_min + salary_monthly_max) / 2.0 AS mid
      FROM jobs
      WHERE salary_monthly_min IS NOT NULL
    )
    GROUP BY bucket
    ORDER BY MIN(mid)
  `).map(([bucket, count]) => ({ bucket, count }));

  const category_monthly = qAll(`
    SELECT listing_month, category, COUNT(*)
    FROM jobs
    WHERE listing_month IS NOT NULL
      AND category IN (
        SELECT category FROM jobs GROUP BY category ORDER BY COUNT(*) DESC LIMIT 8
      )
    GROUP BY listing_month, category
    ORDER BY listing_month, COUNT(*) DESC
  `).map(([month, category, count]) => ({ month, category, count }));

  return {
    kpis: {
      total_jobs: kpiRow[0],
      total_companies: kpiRow[1],
      total_categories: kpiRow[2],
      total_districts: kpiRow[3],
      jobs_with_salary: kpiRow[4],
      avg_monthly_salary: kpiRow[5],
      median_monthly_salary: medRow ? Math.round(medRow[0]) : null,
      min_date: kpiRow[6],
      max_date: kpiRow[7],
    },
    monthly_trend,
    categories,
    category_tree,
    top_subcategories,
    work_types,
    districts,
    top_companies,
    salary_buckets,
    category_monthly,
  };
}

function setUploadProgress(pct, text) {
  document.getElementById('upload-progress-wrap').classList.remove('hidden');
  document.getElementById('upload-progress-bar').style.width = `${pct}%`;
  document.getElementById('upload-pct').textContent = `${Math.round(pct)}%`;
  document.getElementById('upload-status-text').textContent = text;
}

async function handleXlsxFiles(fileList) {
  const files = Array.from(fileList).filter((f) => f.name.toLowerCase().endsWith('.xlsx'));
  const errEl = document.getElementById('upload-error');
  errEl.classList.add('hidden');

  if (!files.length) {
    errEl.textContent = 'Please select one or more .xlsx files.';
    errEl.classList.remove('hidden');
    return;
  }

  try {
    setDbStatus('loading', 'SQLite: Initializing…');
    setUploadProgress(2, 'Initializing WebAssembly SQLite…');

    const SQL = await initSqlJs({
      locateFile: (file) => `https://cdn.jsdelivr.net/npm/sql.js@1.12.0/dist/${file}`,
    });

    if (state.db) {
      state.db.close();
      state.db = null;
    }

    const db = new SQL.Database();
    db.run(`
      PRAGMA journal_mode = OFF;
      PRAGMA synchronous = OFF;
      CREATE TABLE jobs (
        job_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        company_name TEXT,
        district TEXT,
        listing_date TEXT,
        listing_month TEXT,
        salary_raw TEXT,
        salary_monthly_min INTEGER,
        salary_monthly_max INTEGER,
        work_type TEXT,
        category TEXT,
        sub_category TEXT,
        job_link TEXT
      );
    `);

    const insertStmt = db.prepare(
      'INSERT OR REPLACE INTO jobs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)'
    );

    let totalRows = 0;

    for (let fi = 0; fi < files.length; fi++) {
      const file = files[fi];
      const basePct = (fi / files.length) * 85;
      const fileSpan = 85 / files.length;

      setUploadProgress(basePct + 2, `Reading ${file.name} (${fi + 1}/${files.length})…`);
      const zip = await JSZip.loadAsync(file);

      let sharedStrings = [];
      const ssFile = zip.file('xl/sharedStrings.xml');
      if (ssFile) {
        const ssXml = await ssFile.async('string');
        sharedStrings = parseSharedStrings(ssXml);
      }

      const sheetPath = Object.keys(zip.files)
        .filter((n) => n.startsWith('xl/worksheets/sheet') && n.endsWith('.xml'))
        .sort()[0];
      if (!sheetPath) {
        throw new Error(`No worksheet XML found inside ${file.name}`);
      }

      setUploadProgress(basePct + fileSpan * 0.25, `Decompressing ${file.name}…`);
      const sheetXml = await zip.file(sheetPath).async('string');
      const xmlLen = sheetXml.length;

      db.run('BEGIN TRANSACTION;');
      let pos = 0;
      let isHeader = true;
      let batchCount = 0;

      while (true) {
        const rStart = sheetXml.indexOf('<row', pos);
        if (rStart === -1) break;
        const rTagEnd = sheetXml.indexOf('>', rStart);
        if (rTagEnd === -1) break;
        if (sheetXml[rTagEnd - 1] === '/') {
          pos = rTagEnd + 1;
          continue;
        }
        const rEnd = sheetXml.indexOf('</row>', rTagEnd);
        if (rEnd === -1) break;

        pos = rEnd + 6;
        if (isHeader) {
          isHeader = false;
          continue;
        }

        const rowXml = sheetXml.slice(rTagEnd + 1, rEnd);
        const r = parseRowCells(rowXml, sharedStrings);
        const jobId = r.A;
        if (!jobId) continue;

        const title = (r.B || '').trim();
        const company = (r.C || '').trim() || null;
        const district = parseDistrictClient(r.D);
        const rawDate = (r.E || '').trim();
        const listingDate = rawDate ? rawDate.slice(0, 10) : null;
        const listingMonth = rawDate ? rawDate.slice(0, 7) : null;
        const salaryRaw = (r.F || '').trim() || null;
        const [mMin, mMax] = parseSalaryClient(salaryRaw);
        const workType = (r.G || '').trim() || 'Unspecified';
        const [category, subCategory] = parseClassificationClient(r.H);
        const jobLink = (r.K || '').trim() || null;

        insertStmt.run([
          String(jobId),
          title,
          company,
          district,
          listingDate,
          listingMonth,
          salaryRaw,
          mMin,
          mMax,
          workType,
          category,
          subCategory,
          jobLink,
        ]);

        totalRows += 1;
        batchCount += 1;

        if (batchCount >= 2500) {
          batchCount = 0;
          const filePct = basePct + fileSpan * (0.25 + 0.75 * (pos / xmlLen));
          setUploadProgress(
            filePct,
            `Parsing ${file.name}… (${fmtNum(totalRows)} rows loaded)`
          );
          await new Promise((res) => setTimeout(res, 0));
        }
      }
      db.run('COMMIT;');
    }

    insertStmt.free();

    setUploadProgress(90, `Building SQLite indexes for ${fmtNum(totalRows)} rows…`);
    await new Promise((res) => setTimeout(res, 0));
    db.run(`
      CREATE INDEX idx_jobs_month ON jobs(listing_month);
      CREATE INDEX idx_jobs_date ON jobs(listing_date);
      CREATE INDEX idx_jobs_category ON jobs(category);
      CREATE INDEX idx_jobs_sub_category ON jobs(sub_category);
      CREATE INDEX idx_jobs_work_type ON jobs(work_type);
      CREATE INDEX idx_jobs_district ON jobs(district);
      CREATE INDEX idx_jobs_company ON jobs(company_name);
      CREATE INDEX idx_jobs_salary ON jobs(salary_monthly_min);
    `);

    setUploadProgress(96, 'Computing dashboard analytics…');
    await new Promise((res) => setTimeout(res, 0));

    state.db = db;
    state.dbLoadingPromise = Promise.resolve(db);
    state.selectedParentCategory = null;
    state.summary = computeSummaryFromDb(db);

    setDbStatus('ready', `SQLite: Ready (${fmtNum(totalRows)})`);
    renderOverview(state.summary);
    setUploadProgress(100, `Loaded ${fmtNum(totalRows)} jobs from ${files.length} file(s)!`);

    document.getElementById('btn-close-upload').classList.remove('hidden');
    setTimeout(() => {
      document.getElementById('upload-panel').classList.add('hidden');
    }, 800);
  } catch (err) {
    console.error(err);
    errEl.textContent = `Error parsing .xlsx: ${err.message}`;
    errEl.classList.remove('hidden');
    setDbStatus('error', 'SQLite: Error');
  }
}

function setupUploadHandlers() {
  const panel = document.getElementById('upload-panel');
  const dropzone = document.getElementById('dropzone');
  const fileInput = document.getElementById('xlsx-file-input');

  document.getElementById('btn-open-upload').addEventListener('click', () => {
    panel.classList.remove('hidden');
    if (state.summary) {
      document.getElementById('btn-close-upload').classList.remove('hidden');
    }
  });

  document.getElementById('btn-close-upload').addEventListener('click', () => {
    panel.classList.add('hidden');
  });

  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    if (e.dataTransfer?.files?.length) {
      handleXlsxFiles(e.dataTransfer.files);
    }
  });

  fileInput.addEventListener('change', () => {
    if (fileInput.files?.length) {
      handleXlsxFiles(fileInput.files);
      fileInput.value = '';
    }
  });
}

// --- Deep Analysis Tab (Live SQLite Slice Analytics) ---
function destroyDaCharts() {
  Object.values(state.daCharts).forEach((c) => c.destroy());
  state.daCharts = {};
}

function buildDeepAnalysisWhere() {
  const clauses = [];
  const params = [];

  const mFrom = document.getElementById('da-month-from').value;
  const mTo = document.getElementById('da-month-to').value;
  const cat = document.getElementById('da-category').value;
  const subCat = document.getElementById('da-subcategory').value;
  const dist = document.getElementById('da-district').value;
  const wt = document.getElementById('da-worktype').value;
  const search = document.getElementById('da-search').value.trim();

  if (mFrom) {
    clauses.push('listing_month >= ?');
    params.push(mFrom);
  }
  if (mTo) {
    clauses.push('listing_month <= ?');
    params.push(mTo);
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
  if (search) {
    clauses.push('(title LIKE ? OR company_name LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
  }

  return {
    whereSql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
    filters: { mFrom, mTo, cat, subCat, dist, wt, search },
  };
}

function querySlice(sql, params) {
  const stmt = state.db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.get());
  stmt.free();
  return rows;
}

function runDeepAnalysis() {
  if (!state.db) return;

  const { whereSql, params, filters } = buildDeepAnalysisWhere();
  const totalDataset = state.summary?.kpis?.total_jobs || 1;

  // 1. KPIs
  const kpi = querySlice(
    `SELECT
       COUNT(*),
       COUNT(DISTINCT company_name),
       COUNT(salary_monthly_min),
       ROUND(AVG((salary_monthly_min + salary_monthly_max) / 2.0)),
       MIN(listing_date),
       MAX(listing_date)
     FROM jobs ${whereSql}`,
    params
  )[0] || [0, 0, 0, null, '', ''];

  const [sliceJobs, sliceCos, salCount, avgSal, minDate, maxDate] = kpi;
  const sharePct = ((sliceJobs / totalDataset) * 100).toFixed(1);
  const rolesPerCo = sliceCos ? (sliceJobs / sliceCos).toFixed(1) : '0';
  const discRate = sliceJobs ? ((salCount / sliceJobs) * 100).toFixed(1) : '0.0';

  document.getElementById('da-slice-summary').textContent =
    `Analyzing ${fmtNum(sliceJobs)} jobs (${sharePct}% of total) · ${minDate || '—'} to ${maxDate || '—'}`;
  document.getElementById('da-kpi-jobs').textContent = fmtNum(sliceJobs);
  document.getElementById('da-kpi-share').textContent = `${sharePct}% of total market`;
  document.getElementById('da-kpi-companies').textContent = fmtNum(sliceCos);
  document.getElementById('da-kpi-roles-per-co').textContent = `${rolesPerCo} avg postings / company`;

  // 2. Salary Percentiles (P25, P50, P75, P90)
  const salWhere = whereSql
    ? `${whereSql} AND salary_monthly_min IS NOT NULL`
    : 'WHERE salary_monthly_min IS NOT NULL';
  const getPct = (p) => {
    if (!salCount) return null;
    const offset = Math.min(salCount - 1, Math.floor(salCount * p));
    const r = querySlice(
      `SELECT (salary_monthly_min + salary_monthly_max) / 2.0 AS mid
       FROM jobs ${salWhere}
       ORDER BY mid LIMIT 1 OFFSET ${offset}`,
      params
    );
    return r.length ? Math.round(r[0][0]) : null;
  };
  const p25 = getPct(0.25);
  const p50 = getPct(0.5);
  const p75 = getPct(0.75);
  const p90 = getPct(0.9);

  document.getElementById('da-kpi-median').textContent = fmtHkd(p50);
  document.getElementById('da-kpi-iqr').textContent =
    p25 && p75 ? `IQR: ${fmtHkd(p25)} – ${fmtHkd(p75)} · Mean: ${fmtHkd(avgSal)}` : `Mean: ${fmtHkd(avgSal)}`;
  document.getElementById('da-kpi-rate').textContent = `${discRate}%`;
  document.getElementById('da-kpi-p90').textContent =
    p90 ? `P90: ${fmtHkd(p90)} (${fmtNum(salCount)} w/ salary)` : `${fmtNum(salCount)} postings w/ salary`;
  document.getElementById('da-salary-benchmarks').textContent =
    salCount
      ? `P25: ${fmtHkd(p25)} · Median: ${fmtHkd(p50)} · P75: ${fmtHkd(p75)} · P90: ${fmtHkd(p90)}`
      : 'No disclosed salaries in this slice';

  // 3. Charts
  destroyDaCharts();
  const tc = getThemeColors();

  // Timeline: daily if <= 2 distinct months, else monthly
  const distinctMonths = querySlice(
    `SELECT COUNT(DISTINCT listing_month) FROM jobs ${whereSql}`,
    params
  )[0][0];
  const useDaily = distinctMonths <= 2;
  const timeRows = useDaily
    ? querySlice(
        `SELECT listing_date, COUNT(*), ROUND(AVG((salary_monthly_min + salary_monthly_max) / 2.0))
         FROM jobs ${whereSql}
         GROUP BY listing_date ORDER BY listing_date`,
        params
      )
    : querySlice(
        `SELECT listing_month, COUNT(*), ROUND(AVG((salary_monthly_min + salary_monthly_max) / 2.0))
         FROM jobs ${whereSql}
         GROUP BY listing_month ORDER BY listing_month`,
        params
      );

  state.daCharts.timeline = new Chart(document.getElementById('da-chart-timeline'), {
    type: useDaily ? 'line' : 'bar',
    data: {
      labels: timeRows.map((r) => r[0]),
      datasets: [
        {
          label: 'Postings',
          data: timeRows.map((r) => r[1]),
          borderColor: '#6366f1',
          backgroundColor: useDaily ? 'rgba(99, 102, 241, 0.18)' : 'rgba(99, 102, 241, 0.75)',
          fill: useDaily,
          tension: 0.25,
          borderRadius: 5,
          yAxisID: 'y',
        },
        {
          label: 'Avg Monthly Salary',
          data: timeRows.map((r) => r[2]),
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
        y: { position: 'left', grid: { color: tc.grid } },
        y1: {
          position: 'right',
          grid: { display: false },
          ticks: { callback: (v) => `HK$${Math.round(v / 1000)}k` },
        },
      },
    },
  });

  // Salary Buckets
  const salBuckets = querySlice(
    `SELECT
       CASE
         WHEN mid < 15000 THEN '< $15k'
         WHEN mid < 20000 THEN '$15k–$20k'
         WHEN mid < 25000 THEN '$20k–$25k'
         WHEN mid < 35000 THEN '$25k–$35k'
         WHEN mid < 50000 THEN '$35k–$50k'
         WHEN mid < 75000 THEN '$50k–$75k'
         WHEN mid < 100000 THEN '$75k–$100k'
         ELSE '$100k+'
       END AS bucket,
       COUNT(*) AS cnt
     FROM (SELECT (salary_monthly_min + salary_monthly_max) / 2.0 AS mid FROM jobs ${salWhere})
     GROUP BY bucket
     ORDER BY MIN(mid)`,
    params
  );

  state.daCharts.salary = new Chart(document.getElementById('da-chart-salary'), {
    type: 'bar',
    data: {
      labels: salBuckets.map((r) => r[0]),
      datasets: [{ label: 'Postings', data: salBuckets.map((r) => r[1]), backgroundColor: '#10b981', borderRadius: 6 }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: { x: { grid: { display: false } }, y: { grid: { color: tc.grid } } },
    },
  });

  // Category or Sub-Category Breakdown
  const groupCol = filters.cat ? 'sub_category' : 'category';
  document.getElementById('da-cat-chart-title').textContent = filters.cat
    ? `Sub-Categories in ${filters.cat}`
    : 'Top 15 Parent Categories in Slice';
  const catRows = querySlice(
    `SELECT ${groupCol}, COUNT(*) AS cnt FROM jobs ${whereSql} GROUP BY ${groupCol} ORDER BY cnt DESC LIMIT 15`,
    params
  );

  state.daCharts.cats = new Chart(document.getElementById('da-chart-cats'), {
    type: 'bar',
    data: {
      labels: catRows.map((r) => r[0]),
      datasets: [{ label: 'Postings', data: catRows.map((r) => r[1]), backgroundColor: '#6366f1', borderRadius: 5 }],
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: { x: { grid: { color: tc.grid } }, y: { grid: { display: false } } },
    },
  });

  // Top 15 Districts
  const distRows = querySlice(
    `SELECT district, COUNT(*) AS cnt FROM jobs ${whereSql} GROUP BY district ORDER BY cnt DESC LIMIT 15`,
    params
  );
  state.daCharts.districts = new Chart(document.getElementById('da-chart-districts'), {
    type: 'bar',
    data: {
      labels: distRows.map((r) => r[0]),
      datasets: [{ label: 'Postings', data: distRows.map((r) => r[1]), backgroundColor: '#06b6d4', borderRadius: 5 }],
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: { x: { grid: { color: tc.grid } }, y: { grid: { display: false } } },
    },
  });

  // Work Types
  const wtRows = querySlice(
    `SELECT
       CASE
         WHEN work_type LIKE '%Full time%' AND work_type NOT LIKE '%,%' THEN 'Full time'
         WHEN work_type LIKE '%Contract/Temp%' AND work_type NOT LIKE '%,%' THEN 'Contract/Temp'
         WHEN work_type LIKE '%Part time%' AND work_type NOT LIKE '%,%' THEN 'Part time'
         WHEN work_type LIKE '%Casual/Vacation%' AND work_type NOT LIKE '%,%' THEN 'Casual/Vacation'
         ELSE 'Multiple / Hybrid'
       END AS wt,
       COUNT(*) AS cnt
     FROM jobs ${whereSql}
     GROUP BY wt ORDER BY cnt DESC`,
    params
  );
  state.daCharts.worktypes = new Chart(document.getElementById('da-chart-worktypes'), {
    type: 'doughnut',
    data: {
      labels: wtRows.map((r) => r[0]),
      datasets: [{ data: wtRows.map((r) => r[1]), backgroundColor: PALETTE, borderWidth: 0 }],
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } } },
  });

  // Top Common Job Titles
  const titleRows = querySlice(
    `SELECT title, COUNT(*) AS cnt, ROUND(AVG((salary_monthly_min + salary_monthly_max) / 2.0))
     FROM jobs ${whereSql}
     GROUP BY title ORDER BY cnt DESC LIMIT 15`,
    params
  );
  const titlesBody = document.querySelector('#da-table-titles tbody');
  titlesBody.innerHTML =
    titleRows
      .map(
        ([title, cnt, avg], i) => `
      <tr class="clickable-row" data-title="${escapeHtml(title)}">
        <td>${i + 1}</td>
        <td>${escapeHtml(title)}</td>
        <td class="num">${fmtNum(cnt)}</td>
        <td class="num">${fmtHkd(avg)}</td>
      </tr>`
      )
      .join('') || '<tr><td colspan="4">No matching roles.</td></tr>';
  titlesBody.querySelectorAll('tr[data-title]').forEach((tr) => {
    tr.addEventListener('click', () =>
      drillToExplorer({ category: filters.cat, subCategory: filters.subCat, district: filters.dist, search: tr.dataset.title })
    );
  });

  // Top Hiring Companies in Slice
  const coWhere = whereSql
    ? `${whereSql} AND company_name IS NOT NULL AND company_name != ''`
    : "WHERE company_name IS NOT NULL AND company_name != ''";
  const coRows = querySlice(
    `SELECT company_name, COUNT(*) AS cnt,
            ROUND(AVG((salary_monthly_min + salary_monthly_max) / 2.0)),
            MAX(salary_monthly_max)
     FROM jobs ${coWhere}
     GROUP BY company_name ORDER BY cnt DESC LIMIT 20`,
    params
  );
  const coBody = document.querySelector('#da-table-companies tbody');
  coBody.innerHTML =
    coRows
      .map(([co, cnt, avg, maxS], i) => {
        const pct = sliceJobs ? ((cnt / sliceJobs) * 100).toFixed(1) : '0.0';
        return `
      <tr class="clickable-row" data-company="${escapeHtml(co)}">
        <td>${i + 1}</td>
        <td>${escapeHtml(co)}</td>
        <td class="num">${fmtNum(cnt)}</td>
        <td class="num">${pct}%</td>
        <td class="num">${fmtHkd(avg)}</td>
        <td class="num">${fmtHkd(maxS)}</td>
      </tr>`;
      })
      .join('') || '<tr><td colspan="6">No matching companies.</td></tr>';
  coBody.querySelectorAll('tr[data-company]').forEach((tr) => {
    tr.addEventListener('click', () =>
      drillToExplorer({ category: filters.cat, subCategory: filters.subCat, district: filters.dist, search: tr.dataset.company })
    );
  });
}

// --- Initialization ---
async function init() {
  setupUploadHandlers();

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.getElementById('theme-toggle').addEventListener('click', () => {
    const html = document.documentElement;
    const next = html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    html.setAttribute('data-theme', next);
    document.getElementById('theme-toggle').textContent = next === 'dark' ? '☀' : '🌙';
    if (state.summary) renderCharts(state.summary);
    if (state.db && document.getElementById('tab-analysis').classList.contains('active')) {
      runDeepAnalysis();
    }
  });

  // Deep Analysis listeners
  document.getElementById('da-category').addEventListener('change', (e) => {
    populateSubcategoryDropdown(e.target.value, 'da-subcategory');
    runDeepAnalysis();
  });
  ['da-month-from', 'da-month-to', 'da-subcategory', 'da-district', 'da-worktype'].forEach((id) => {
    document.getElementById(id).addEventListener('change', runDeepAnalysis);
  });
  document.getElementById('da-btn-apply').addEventListener('click', runDeepAnalysis);
  document.getElementById('da-search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') runDeepAnalysis();
  });
  document.getElementById('da-btn-reset').addEventListener('click', () => {
    ['da-month-from', 'da-month-to', 'da-category', 'da-district', 'da-worktype', 'da-search'].forEach(
      (id) => (document.getElementById(id).value = '')
    );
    populateSubcategoryDropdown('', 'da-subcategory');
    runDeepAnalysis();
  });
  document.getElementById('da-btn-to-explorer').addEventListener('click', () => {
    const mFrom = document.getElementById('da-month-from').value;
    const mTo = document.getElementById('da-month-to').value;
    drillToExplorer({
      category: document.getElementById('da-category').value,
      subCategory: document.getElementById('da-subcategory').value,
      district: document.getElementById('da-district').value,
      search: document.getElementById('da-search').value.trim(),
    });
    if (mFrom && mFrom === mTo) {
      document.getElementById('f-month').value = mFrom;
      runExplorerQuery(0);
    }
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

  try {
    const resp = await fetch('data/summary.json');
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    state.summary = await resp.json();
    renderOverview(state.summary);
  } catch {
    document.getElementById('header-subtitle').textContent =
      'No preloaded dataset — upload .xlsx files to analyze';
    setDbStatus('loading', 'SQLite: Upload .xlsx');
    document.getElementById('upload-panel').classList.remove('hidden');
  }
}

init();
