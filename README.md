# JobsDB HK Market Intelligence — SQLite & GitHub Pages Dashboard

An end-to-end data pipeline and static web dashboard for **112,410** JobsDB Hong Kong job postings (Jul–Nov 2026), backed by **SQLite** and deployable directly to **GitHub Pages**.

## Architecture

1. **ETL Pipeline ([`scripts/build_db.py`](scripts/build_db.py))**
   - Streams all `.xlsx` files from `Jobsdb_data_sxlsx/` using Python's built-in `zipfile` and `xml.etree.ElementTree` (zero external dependencies).
   - Normalizes salaries (monthly, annual, hourly, daily, `k` notation) into `salary_monthly_min` / `salary_monthly_max` (HKD), extracts `category` / `sub_category`, and normalizes `district`.
   - Outputs:
     - `data/jobsdb_full.sqlite` (~397 MB): Full local SQLite database including `teaser`, `bullet_points`, and `job_ad_details`.
     - `docs/data/jobsdb_web.sqlite.gz` (~9.4 MB): Gzip-compressed, indexed SQLite database loaded in-browser via `sql.js` (WebAssembly).
     - `docs/data/summary.json` (~18.6 KB): Pre-aggregated KPIs and chart datasets for instant dashboard rendering.

2. **GitHub Pages Web App (`docs/`)**
   - **Overview Tab**: Instant-loading KPI cards, Monthly Volume & Salary trend, Salary Distribution, Top 15 Categories & Districts (click-to-filter), Work Type breakdown, and Top Companies/Sub-categories.
   - **Job Explorer Tab**: Live in-browser SQLite search, multi-facet filtering, sorting, and pagination across all 112,410 jobs.
   - **SQL Console Tab**: Run arbitrary SQLite queries against the `jobs` table with preset analytical queries and CSV export.

## Rebuild Database

```powershell
python scripts/build_db.py
```

## Preview Locally

```powershell
python -m http.server 8080 --directory docs
```
Then open `http://localhost:8080` in your browser.

## Deploy to GitHub Pages

1. Initialize Git (if not already) and push to GitHub (`.gitignore` automatically excludes `Jobsdb_data_sxlsx/` and `data/` so only `scripts/` and `docs/` are pushed):
   ```powershell
   git init
   git add .
   git commit -m "Add JobsDB SQLite pipeline and GitHub Pages dashboard"
   git branch -M main
   git remote add origin https://github.com/<your-username>/<your-repo>.git
   git push -u origin main
   ```
2. On GitHub, go to **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to **Deploy from a branch**.
4. Select branch **`main`** and folder **`/docs`**, then click **Save**.
5. Your dashboard will be live at `https://<your-username>.github.io/<your-repo>/`.

https://nathan00yiu.github.io/Jobsdb_fulldata_category/ 
