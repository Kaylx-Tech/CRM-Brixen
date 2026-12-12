"""Keeping every company's Companies House data fresh (status, accounts and confirmation statement dates,
attention issues, the director's name), so a statement or accounts filed at Companies House show up quickly.

Who is checked, and how often:
  * overdue companies (accounts or confirmation statement overdue, or flagged in Attention): every 15 minutes,
    since they are the ones most likely to have just filed
  * urgent companies (never checked, something overdue or flagged, or a deadline within 30 days): every hour
  * every other live company: once a day
  * closed companies (dissolved, converted / closed): once a week
A background worker (start_worker) runs every few minutes within a budget of Companies House calls per run (the
key allows 600 requests per 5 minutes and is shared with every other feature): first the overdue companies, then
the rest. With a Companies House stream key (services/ch_stream.py) every
change Companies House publishes reaches the companies at once, and this polling is only the safety net.
Opening the Companies page also checks a few at once, and "Check Now" refreshes one company, or every company
needing attention, straight away.
"""
import datetime
import json
import threading
import time

from db import execute_db, query_db

OVERDUE_MINUTES = 15
URGENT_HOURS = 1
NORMAL_HOURS = 24
CLOSED_DAYS = 7
RUN_EVERY_SECONDS = 5 * 60
CALLS_PER_RUN = 300        # Companies House calls a worker run may use (half the limit)
PAUSE_SECONDS = 0.25       # between calls, gently
CLOSED = "('dissolved', 'closed', 'converted-closed', 'removed')"

# Which companies are due a check, most urgent and longest waiting first
DUE_SQL_BASE = f"""
    SELECT id, company_number, name, status, ch_checked_at,
           CASE WHEN COALESCE(confirmation_overdue, 0) = 1 OR COALESCE(accounts_overdue, 0) = 1
                  OR (ch_attention_json IS NOT NULL AND ch_attention_json NOT IN ('', '[]'))
                THEN 1 ELSE 0 END AS overdue,
           CASE WHEN ch_checked_at IS NULL OR ch_attention_json IS NULL
                  OR COALESCE(confirmation_overdue, 0) = 1 OR COALESCE(accounts_overdue, 0) = 1
                  OR (ch_attention_json IS NOT NULL AND ch_attention_json NOT IN ('', '[]'))
                  OR date(confirmation_next_due) <= date('now', '+30 days')
                  OR date(accounts_next_due) <= date('now', '+30 days')
                THEN 1 ELSE 0 END AS urgent
    FROM companies
    WHERE length(trim(company_number)) >= 6
      AND company_number NOT LIKE 'REG-%' AND upper(company_number) NOT LIKE 'PENDING%'
      AND (
        ch_checked_at IS NULL
        OR (lower(COALESCE(status, '')) IN {CLOSED}
            AND datetime(ch_checked_at) < datetime('now', '-{CLOSED_DAYS} days'))
        OR (lower(COALESCE(status, '')) NOT IN {CLOSED} AND (
              datetime(ch_checked_at) < datetime('now', '-{NORMAL_HOURS} hours')
              OR (datetime(ch_checked_at) < datetime('now', '-{OVERDUE_MINUTES} minutes') AND (
                    COALESCE(confirmation_overdue, 0) = 1 OR COALESCE(accounts_overdue, 0) = 1
                    OR (ch_attention_json IS NOT NULL AND ch_attention_json NOT IN ('', '[]'))))
              OR (datetime(ch_checked_at) < datetime('now', '-{URGENT_HOURS} hours') AND (
                    ch_attention_json IS NULL
                    OR COALESCE(confirmation_overdue, 0) = 1 OR COALESCE(accounts_overdue, 0) = 1
                    OR (ch_attention_json NOT IN ('', '[]'))
                    OR date(confirmation_next_due) <= date('now', '+30 days')
                    OR date(accounts_next_due) <= date('now', '+30 days')))))
      )
"""
DUE_SQL = (f"SELECT * FROM ({DUE_SQL_BASE}) ORDER BY (ch_checked_at IS NULL) DESC, overdue DESC, urgent DESC, "
           "ch_checked_at ASC LIMIT ?;")
OVERDUE_DUE_SQL = f"SELECT * FROM ({DUE_SQL_BASE}) WHERE overdue = 1 ORDER BY ch_checked_at ASC LIMIT ?;"


def accounts_period(d):
    """(start, end, last made up to) of the accounts Companies House expects next, from a company profile. When it
    gives no start date: the day after the last accounts, or the day the company was set up for its first accounts."""
    accounts = d.get('accounts') or {}
    following, last = accounts.get('next_accounts') or {}, accounts.get('last_accounts') or {}
    end = str(following.get('period_end_on') or accounts.get('next_made_up_to') or '')[:10] or None
    last_end = str(last.get('made_up_to') or last.get('period_end_on') or '')[:10] or None
    start = str(following.get('period_start_on') or '')[:10] or None
    if end and not start:
        if last_end:
            try:
                start = (datetime.date.fromisoformat(last_end) + datetime.timedelta(days=1)).isoformat()
            except ValueError:
                pass
        else:
            start = str(d.get('date_of_creation') or '')[:10] or None
    return start, end, last_end


def apply_profile(company_id, d):
    """Save a Companies House company profile (from the REST API or the stream) on one company."""
    from services.ch_attention import issues_from_profile, office_text_from_profile
    from services.smart_intake import companies_house_status_value
    accounts = d.get('accounts') or {}
    confirmation = d.get('confirmation_statement') or {}
    # The registered office too: attention also reads the stored address (the Cardiff default address), so an
    # address changed at Companies House must replace the old one here or the warning never clears
    office = office_text_from_profile(d) or None
    period_start, period_end, last_made_up_to = accounts_period(d)
    sic = ', '.join(str(c) for c in d.get('sic_codes') or [] if c) or None  # the business activity codes
    execute_db("""
        UPDATE companies
        SET status = ?, inc_date = COALESCE(?, inc_date), reg_office = COALESCE(?, reg_office),
            sic_codes = COALESCE(?, sic_codes),
            accounts_next_due = ?, accounts_overdue = ?,
            accounts_period_start = ?, accounts_made_up_to = ?, accounts_last_made_up_to = ?,
            confirmation_next_due = ?, confirmation_overdue = ?,
            ch_attention_json = ?, ch_checked_at = datetime('now')
        WHERE id = ?;
    """, (companies_house_status_value(d.get('company_status'), d.get('company_status_detail')),
          d.get('date_of_creation'), office, sic,
          accounts.get('next_due') or (accounts.get('next_accounts') or {}).get('due_on'),
          1 if accounts.get('overdue') else 0,
          period_start, period_end, last_made_up_to,
          confirmation.get('next_due'), 1 if confirmation.get('overdue') else 0,
          json.dumps(issues_from_profile(d)), company_id))


def refresh_company(company):
    """Update one company from its Companies House profile now. True when Companies House answered."""
    from services.companies_house_service import fetch_company_profile
    profile = fetch_company_profile(company['company_number'])
    if not (profile.get('success') and profile.get('data')):
        # Mark it checked so one bad number never blocks the queue; stored dates still drive attention
        execute_db("UPDATE companies SET ch_checked_at = datetime('now'), "
                   "ch_attention_json = COALESCE(ch_attention_json, '[]') WHERE id = ?;", (company['id'],))
        return False
    apply_profile(company['id'], profile['data'])
    return True


def refresh_due(limit, overdue_only=False):
    """Check up to `limit` companies that are due (only overdue ones if asked).
    Returns how many were checked."""
    from services.companies_house_service import get_ch_api_key
    if limit <= 0 or not get_ch_api_key():
        return 0
    done = 0
    for company in query_db(OVERDUE_DUE_SQL if overdue_only else DUE_SQL, (int(limit),)) or []:
        try:
            refresh_company(company)
        except Exception as exc:
            print(f"[CH refresh] {company.get('company_number')}: {exc}")
        done += 1
        time.sleep(PAUSE_SECONDS)
    return done


def refresh_now(company_ids):
    """Check these companies straight away (Check Now). Returns {checked, updated}."""
    checked = updated = 0
    for cid in [int(c) for c in company_ids if str(c).isdigit()][:100]:
        row = query_db("SELECT id, company_number FROM companies WHERE id = ? AND length(trim(company_number)) >= 6 "
                       "AND company_number NOT LIKE 'REG-%' LIMIT 1;", (cid,), one=True)
        if not row:
            continue
        checked += 1
        if refresh_company(dict(row)):
            updated += 1
        if checked > 1:
            time.sleep(PAUSE_SECONDS)
    return {'checked': checked, 'updated': updated}


# ── the director's name ─────────────────────────────────────────────────────
_DIRECTOR_LOOKED_UP = {}
DIRECTOR_RETRY_SECONDS = 12 * 3600


def is_placeholder_director(value):
    return str(value or '').strip().lower() in ('', 'director', 'directors')


def fill_missing_directors(limit=5):
    """Give companies saved without a director's name (only the stand-in word "Director") their real one:
    from the company's own directors list, else the first active director at Companies House. Each company is
    looked up at most every 12 hours. Returns how many Companies House calls were made."""
    rows = query_db("""
        SELECT id, company_number FROM companies
        WHERE (director IS NULL OR lower(trim(director)) IN ('', 'director', 'directors'))
          AND length(trim(company_number)) >= 6 AND company_number NOT LIKE 'REG-%'
        ORDER BY id DESC LIMIT 50;
    """) or []
    now = time.time()
    calls = 0
    for row in rows:
        known = query_db("SELECT name FROM company_directors WHERE company_id = ? AND trim(name) != '' "
                         "AND lower(trim(name)) != 'director' ORDER BY id LIMIT 1;", (row['id'],), one=True)
        if known:
            execute_db("UPDATE companies SET director = ? WHERE id = ?;", (known['name'], row['id']))
            continue
        key = row['company_number']
        if now - _DIRECTOR_LOOKED_UP.get(key, 0) < DIRECTOR_RETRY_SECONDS:
            continue
        if calls >= limit:
            break
        _DIRECTOR_LOOKED_UP[key] = now
        calls += 1
        from services.smart_intake import fetch_companies_house_primary_director
        name = fetch_companies_house_primary_director(row['company_number'])
        if name and not is_placeholder_director(name):
            execute_db("UPDATE companies SET director = ? WHERE id = ?;", (name, row['id']))
    return calls


# ── the worker ──────────────────────────────────────────────────────────────

def run_once():
    """One pass within the call budget: overdue companies first, then everything else that is due.
    Returns how many Companies House calls were made."""
    used = refresh_due(CALLS_PER_RUN, overdue_only=True)
    used += refresh_due(CALLS_PER_RUN - used)
    used += fill_missing_directors(limit=min(3, max(0, CALLS_PER_RUN - used)))
    return used


def start_worker():
    def _loop():
        time.sleep(60)  # let the server start first
        while True:
            try:
                checked = run_once()
                if checked:
                    print(f"[CH refresh] checked {checked} compan{'y' if checked == 1 else 'ies'}")
            except Exception as exc:
                print(f"[CH refresh] run skipped: {exc}")
            time.sleep(RUN_EVERY_SECONDS)
    threading.Thread(target=_loop, name='ch-refresh', daemon=True).start()
