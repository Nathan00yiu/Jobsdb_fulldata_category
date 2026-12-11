"""
Build SQLite databases and pre-aggregated dashboard JSON from JobsDB Excel exports.

Outputs:
  - data/jobsdb_full.sqlite : Full database (all columns including job_ad_details)
  - docs/data/jobsdb_web.sqlite : Compact SQLite DB for GitHub Pages (sql.js in-browser queries)
  - docs/data/summary.json : Pre-aggregated analytics JSON for instant dashboard rendering
"""

import gzip
import json
import re
import sqlite3
import time
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"

ROOT = Path(__file__).resolve().parent.parent
INPUT_DIR = ROOT / "Jobsdb_data_sxlsx"
FULL_DB_PATH = ROOT / "data" / "jobsdb_full.sqlite"
WEB_DB_PATH = ROOT / "docs" / "data" / "jobsdb_web.sqlite"
SUMMARY_PATH = ROOT / "docs" / "data" / "summary.json"

SALARY_NUM_RE = re.compile(r"(\d[\d,]*(?:\.\d+)?)\s*(k)?", re.IGNORECASE)


def parse_salary(raw: str | None):
    """Parse raw salary string into (min_val, max_val, period, monthly_min, monthly_max)."""
    if not raw:
        return None, None, None, None, None

    text = raw.strip()
    lower = text.lower()

    # Determine period
    if any(p in lower for p in ("per hour", "/hr", "p.h.", "hourly", "/hour")):
        period = "hour"
    elif any(p in lower for p in ("per day", "/day", "daily")):
        period = "day"
    elif any(p in lower for p in ("per week", "/week", "weekly")):
        period = "week"
    elif any(p in lower for p in ("per annum", "per year", "/yr", "/year", "p.a.", "annual")):
        period = "year"
    elif any(p in lower for p in ("per month", "/month", "/mth", "p.m.", "monthly")):
        period = "month"
    else:
        period = "unknown"

    # Extract numbers (handling 'k' suffix like 80k)
    nums = []
    for match in SALARY_NUM_RE.finditer(text):
        num_str = match.group(1).replace(",", "")
        try:
            val = float(num_str)
        except ValueError:
            continue
        if match.group(2):
            val *= 1000.0
        nums.append(val)

    if not nums:
        return None, None, period, None, None

    s_min = nums[0]
    s_max = nums[1] if len(nums) >= 2 else nums[0]
    if s_max < s_min:
        s_min, s_max = s_max, s_min

    # Heuristic if period is unknown: >= 120000 likely annual if > 1.5M? Keep conservative:
    effective_period = period
    if effective_period == "unknown":
        if s_min >= 5000:
            effective_period = "month"
        elif 40 <= s_min <= 1000:
            effective_period = "hour"

    # Normalize to monthly HKD
    factor = {
        "month": 1.0,
        "year": 1.0 / 12.0,
        "week": 4.33,
        "day": 22.0,
        "hour": 176.0,  # 8h * 22d
    }.get(effective_period)

    if factor is not None:
        m_min = round(s_min * factor)
        m_max = round(s_max * factor)
        # Filter out obvious garbage outliers (< 2,000 or > 1,000,000 HKD/month)
        if m_min < 2000 or m_max > 1_000_000:
            m_min, m_max = None, None
    else:
        m_min, m_max = None, None

    return round(s_min), round(s_max), period, m_min, m_max


def parse_classification(raw: str | None):
    if not raw:
        return "Unspecified", "Unspecified"
    if " - " in raw:
        cat, sub = raw.split(" - ", 1)
        return cat.strip(), sub.strip()
    return raw.strip(), "General"


def parse_district(raw: str | None):
    if not raw:
        return "Unspecified"
    if ", " in raw:
        return raw.split(", ", 1)[1].strip()
    return raw.strip()


def iter_xlsx_rows(path: Path):
    with zipfile.ZipFile(path) as z:
        with z.open("xl/worksheets/sheet1.xml") as f:
            is_header = True
            for _, elem in ET.iterparse(f, events=("end",)):
                if elem.tag == f"{NS}row":
                    if is_header:
                        is_header = False
                        elem.clear()
                        continue
                    row_vals = {}
                    for c in elem:
                        ref = c.attrib.get("r", "")
                        col = "".join(ch for ch in ref if ch.isalpha())
                        is_el = c.find(f"{NS}is")
                        v_el = c.find(f"{NS}v")
                        if is_el is not None:
                            val = "".join(is_el.itertext())
                        elif v_el is not None:
                            val = v_el.text
                        else:
                            val = None
                        row_vals[col] = val
                    yield row_vals
                    elem.clear()


SCHEMA_FULL = """
CREATE TABLE jobs (
    job_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    company_name TEXT,
    location TEXT,
    district TEXT,
    listing_date TEXT,
    listing_month TEXT,
    salary_raw TEXT,
    salary_min INTEGER,
    salary_max INTEGER,
    salary_period TEXT,
    salary_monthly_min INTEGER,
    salary_monthly_max INTEGER,
    work_type TEXT,
    classification TEXT,
    category TEXT,
    sub_category TEXT,
    teaser TEXT,
    bullet_points TEXT,
    job_link TEXT,
    job_ad_details TEXT,
    source_file TEXT
);
"""

SCHEMA_WEB = """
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
"""

INDEXES = [
    "CREATE INDEX idx_jobs_month ON jobs(listing_month);",
    "CREATE INDEX idx_jobs_date ON jobs(listing_date);",
    "CREATE INDEX idx_jobs_category ON jobs(category);",
    "CREATE INDEX idx_jobs_sub_category ON jobs(sub_category);",
    "CREATE INDEX idx_jobs_work_type ON jobs(work_type);",
    "CREATE INDEX idx_jobs_district ON jobs(district);",
    "CREATE INDEX idx_jobs_company ON jobs(company_name);",
    "CREATE INDEX idx_jobs_salary ON jobs(salary_monthly_min);",
]


def build_databases():
    t0 = time.time()
    FULL_DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    WEB_DB_PATH.parent.mkdir(parents=True, exist_ok=True)

    for p in (FULL_DB_PATH, WEB_DB_PATH):
        if p.exists():
            p.unlink()

    conn_full = sqlite3.connect(FULL_DB_PATH)
    conn_web = sqlite3.connect(WEB_DB_PATH)

    for conn, schema in ((conn_full, SCHEMA_FULL), (conn_web, SCHEMA_WEB)):
        conn.execute("PRAGMA journal_mode = OFF;")
        conn.execute("PRAGMA synchronous = OFF;")
        conn.execute("PRAGMA page_size = 4096;")
        conn.executescript(schema)

    xlsx_files = sorted(INPUT_DIR.glob("*.xlsx"))
    total_inserted = 0

    for xlsx_path in xlsx_files:
        ft0 = time.time()
        batch_full = []
        batch_web = []
        file_count = 0

        for r in iter_xlsx_rows(xlsx_path):
            job_id = r.get("A")
            if not job_id:
                continue
            title = (r.get("B") or "").strip()
            company = (r.get("C") or "").strip() or None
            location = (r.get("D") or "").strip() or None
            district = parse_district(location)
            listing_date = (r.get("E") or "").strip() or None
            listing_month = listing_date[:7] if listing_date else None
            salary_raw = (r.get("F") or "").strip() or None
            s_min, s_max, s_period, m_min, m_max = parse_salary(salary_raw)
            work_type = (r.get("G") or "").strip() or "Unspecified"
            classification = (r.get("H") or "").strip() or None
            category, sub_category = parse_classification(classification)
            teaser = (r.get("I") or "").strip() or None
            bullets = (r.get("J") or "").strip() or None
            job_link = (r.get("K") or "").strip() or None
            details = (r.get("L") or "").strip() or None

            batch_full.append((
                job_id, title, company, location, district, listing_date, listing_month,
                salary_raw, s_min, s_max, s_period, m_min, m_max,
                work_type, classification, category, sub_category,
                teaser, bullets, job_link, details, xlsx_path.name
            ))
            batch_web.append((
                job_id, title, company, district, listing_date[:10] if listing_date else None,
                listing_month, salary_raw, m_min, m_max,
                work_type, category, sub_category, job_link
            ))
            file_count += 1

            if len(batch_full) >= 5000:
                conn_full.executemany(
                    "INSERT OR REPLACE INTO jobs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    batch_full,
                )
                conn_web.executemany(
                    "INSERT OR REPLACE INTO jobs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    batch_web,
                )
                batch_full.clear()
                batch_web.clear()

        if batch_full:
            conn_full.executemany(
                "INSERT OR REPLACE INTO jobs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                batch_full,
            )
            conn_web.executemany(
                "INSERT OR REPLACE INTO jobs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                batch_web,
            )

        total_inserted += file_count
        print(f"Loaded {xlsx_path.name}: {file_count:,} rows in {time.time() - ft0:.1f}s")

    print("Creating indexes...")
    for conn in (conn_full, conn_web):
        for idx_sql in INDEXES:
            conn.execute(idx_sql)
        conn.commit()

    conn_web.execute("VACUUM;")
    conn_web.commit()

    generate_summary(conn_full)

    conn_full.close()
    conn_web.close()

    gz_path = WEB_DB_PATH.with_suffix(".sqlite.gz")
    gz_path.write_bytes(gzip.compress(WEB_DB_PATH.read_bytes(), compresslevel=9))
    WEB_DB_PATH.unlink()

    print(f"\nDone in {time.time() - t0:.1f}s! Total rows: {total_inserted:,}")
    print(f"Full DB: {FULL_DB_PATH} ({FULL_DB_PATH.stat().st_size / 1024 / 1024:.2f} MB)")
    print(f"Web DB:  {gz_path} ({gz_path.stat().st_size / 1024 / 1024:.2f} MB)")
    print(f"Summary: {SUMMARY_PATH} ({SUMMARY_PATH.stat().st_size / 1024:.1f} KB)")


def generate_summary(conn: sqlite3.Connection):
    cur = conn.cursor()

    kpis = cur.execute("""
        SELECT
            COUNT(*) AS total_jobs,
            COUNT(DISTINCT company_name) AS total_companies,
            COUNT(DISTINCT category) AS total_categories,
            COUNT(DISTINCT district) AS total_districts,
            COUNT(salary_monthly_min) AS jobs_with_salary,
            ROUND(AVG((salary_monthly_min + salary_monthly_max) / 2.0)) AS avg_monthly_salary,
            MIN(substr(listing_date, 1, 10)) AS min_date,
            MAX(substr(listing_date, 1, 10)) AS max_date
        FROM jobs
    """).fetchone()

    # Median salary
    median_row = cur.execute("""
        SELECT (salary_monthly_min + salary_monthly_max) / 2.0 AS mid
        FROM jobs
        WHERE salary_monthly_min IS NOT NULL
        ORDER BY mid
        LIMIT 1 OFFSET (SELECT COUNT(*) / 2 FROM jobs WHERE salary_monthly_min IS NOT NULL)
    """).fetchone()
    median_salary = round(median_row[0]) if median_row else None

    monthly_trend = [
        {"month": r[0], "count": r[1], "avg_salary": r[2]}
        for r in cur.execute("""
            SELECT listing_month, COUNT(*),
                   ROUND(AVG((salary_monthly_min + salary_monthly_max) / 2.0))
            FROM jobs
            WHERE listing_month IS NOT NULL
            GROUP BY listing_month
            ORDER BY listing_month
        """).fetchall()
    ]

    daily_trend = [
        {"date": r[0], "count": r[1]}
        for r in cur.execute("""
            SELECT substr(listing_date, 1, 10) AS d, COUNT(*)
            FROM jobs
            WHERE listing_date IS NOT NULL
            GROUP BY d
            ORDER BY d
        """).fetchall()
    ]

    categories = [
        {
            "category": r[0],
            "count": r[1],
            "salary_count": r[2],
            "avg_salary": r[3],
        }
        for r in cur.execute("""
            SELECT category, COUNT(*) AS cnt,
                   COUNT(salary_monthly_min),
                   ROUND(AVG((salary_monthly_min + salary_monthly_max) / 2.0))
            FROM jobs
            GROUP BY category
            ORDER BY cnt DESC
        """).fetchall()
    ]

    top_subcategories = [
        {
            "category": r[0],
            "sub_category": r[1],
            "count": r[2],
            "avg_salary": r[3],
        }
        for r in cur.execute("""
            SELECT category, sub_category, COUNT(*) AS cnt,
                   ROUND(AVG((salary_monthly_min + salary_monthly_max) / 2.0))
            FROM jobs
            GROUP BY category, sub_category
            ORDER BY cnt DESC
            LIMIT 25
        """).fetchall()
    ]

    work_types = [
        {"work_type": r[0], "count": r[1]}
        for r in cur.execute("""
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
        """).fetchall()
    ]

    districts = [
        {"district": r[0], "count": r[1], "avg_salary": r[2]}
        for r in cur.execute("""
            SELECT district, COUNT(*) AS cnt,
                   ROUND(AVG((salary_monthly_min + salary_monthly_max) / 2.0))
            FROM jobs
            GROUP BY district
            ORDER BY cnt DESC
            LIMIT 25
        """).fetchall()
    ]

    top_companies = [
        {"company": r[0], "count": r[1], "avg_salary": r[2]}
        for r in cur.execute("""
            SELECT company_name, COUNT(*) AS cnt,
                   ROUND(AVG((salary_monthly_min + salary_monthly_max) / 2.0))
            FROM jobs
            WHERE company_name IS NOT NULL AND company_name != ''
            GROUP BY company_name
            ORDER BY cnt DESC
            LIMIT 25
        """).fetchall()
    ]

    salary_buckets = [
        {"bucket": r[0], "count": r[1]}
        for r in cur.execute("""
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
        """).fetchall()
    ]

    # Category x Month matrix for stacked/grouped trend
    category_monthly = [
        {"month": r[0], "category": r[1], "count": r[2]}
        for r in cur.execute("""
            SELECT listing_month, category, COUNT(*)
            FROM jobs
            WHERE listing_month IS NOT NULL
              AND category IN (
                  SELECT category FROM jobs GROUP BY category ORDER BY COUNT(*) DESC LIMIT 8
              )
            GROUP BY listing_month, category
            ORDER BY listing_month, COUNT(*) DESC
        """).fetchall()
    ]

    # Category -> Sub-categories tree (all 30 parent categories and their children)
    category_tree: dict[str, list[dict]] = {}
    for cat, sub, cnt, avg_sal in cur.execute("""
        SELECT category, sub_category, COUNT(*) AS cnt,
               ROUND(AVG((salary_monthly_min + salary_monthly_max) / 2.0))
        FROM jobs
        GROUP BY category, sub_category
        ORDER BY category ASC, cnt DESC, sub_category ASC
    """).fetchall():
        category_tree.setdefault(cat, []).append({
            "sub_category": sub,
            "count": cnt,
            "avg_salary": avg_sal,
        })

    summary = {
        "kpis": {
            "total_jobs": kpis[0],
            "total_companies": kpis[1],
            "total_categories": kpis[2],
            "total_districts": kpis[3],
            "jobs_with_salary": kpis[4],
            "avg_monthly_salary": kpis[5],
            "median_monthly_salary": median_salary,
            "min_date": kpis[6],
            "max_date": kpis[7],
        },
        "monthly_trend": monthly_trend,
        "daily_trend": daily_trend,
        "categories": categories,
        "category_tree": category_tree,
        "top_subcategories": top_subcategories,
        "work_types": work_types,
        "districts": districts,
        "top_companies": top_companies,
        "salary_buckets": salary_buckets,
        "category_monthly": category_monthly,
    }

    SUMMARY_PATH.write_text(json.dumps(summary, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    import sys
    if "--summary-only" in sys.argv and FULL_DB_PATH.exists():
        conn = sqlite3.connect(FULL_DB_PATH)
        generate_summary(conn)
        conn.close()
        print(f"Updated {SUMMARY_PATH} ({SUMMARY_PATH.stat().st_size / 1024:.1f} KB)")
    else:
        build_databases()
