"""Accountancy & Tax Filing Routes (/api/accountancy, /api/admin/accountancy)
"""
import re
from datetime import datetime, timedelta
from db import query_db, execute_db
from utils.validation import validate, validation_error, parse_date
from utils.response import json_response, success_response, error_response
from services.accountancy_books import (
    build_company_books_workspace,
    BOOK_OUTFLOW_CATEGORIES,
)

def handle_accountancy_routes(environ, start_response, path, method, user, body, query):
    """Route handler for Accountancy and UK filing APIs."""
    valid_prefixes = ('/api/accountancy', '/api/admin/accountancy', '/api/client/accountancy')
    if not any(path.startswith(prefix) for prefix in valid_prefixes):
        return None

    if not user:
        return error_response(start_response, "Authentication required", status_code=401)

    user_role = user.get('role', 'CLIENT')
    user_id = user.get('id')
    is_staff = user_role in ('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'STAFF')

    def _can_access_company(company_row):
        if not company_row:
            return False
        if is_staff:
            return True
        return company_row.get('user_id') == user_id

    # ── Companies House software filing (services/ch_accounts_filing.py) ──────
    if '/ch-filing' in path or path.endswith('/accountancy/ch-settings'):
        return _ch_filing_routes(start_response, path, method, user, body)
    # ── Year-end filing › what each bank payee was, remembered per company ───
    m_rules = re.search(r'/accountancy/(\d+)/bank-rules$', path)
    if m_rules:
        return _bank_rules(start_response, int(m_rules.group(1)), method, user, body)
    # ── Year-end filing › unfinished answers, to carry on another day ─────────
    m_draft = re.search(r'/accountancy/(\d+)/year-end-draft$', path)
    if m_draft:
        return _year_end_draft(start_response, int(m_draft.group(1)), method, user, body)
    # ── Xero, read only (services/xero_connect.py) ────────────────────────────
    if '/xero' in path:
        return _xero_routes(start_response, path, method, user, body, query)
    # ── HMRC Company Tax Return (services/hmrc_ct600_filing.py) ───────────────
    if '/ct600' in path or path.endswith('/accountancy/hmrc-settings') or path.endswith('/year-end'):
        return _ct600_routes(start_response, path, method, user, body)

    # ── 1. GET /api/admin/accountancy OR /api/accountancy/filings ─────────
    if path in (
        '/api/accountancy',
        '/api/admin/accountancy',
        '/api/accountancy/filings',
        '/api/admin/accountancy/filings',
        '/api/client/accountancy'
    ) and method == 'GET':
        conditions = []
        params = []

        if not is_staff:
            conditions.append("c.user_id = ?")
            params.append(user_id)

        where_clause = f"WHERE {' AND '.join(conditions)}" if conditions else ""

        rows = query_db(f"""
            SELECT c.id, c.name as company_name, c.company_number, c.status as company_status,
                   c.accounts_next_due, c.confirmation_next_due, c.director,
                   c.reg_office, c.user_id, u.full_name as owner_name, u.email as owner_email,
                   c.identity_verified, c.psc_verified, c.account_status,
                   ca.id as filing_id, ca.status as filing_status, ca.accounts_type,
                   ca.period_start, ca.period_end, ca.due_date as filing_due_date,
                   ca.confirmation_number, ca.filed_at, ca.notes as filing_notes
            FROM companies c
            LEFT JOIN users u ON c.user_id = u.id
            LEFT JOIN company_accounts ca ON ca.company_id = c.id
            {where_clause}
            ORDER BY 
                CASE 
                    WHEN c.accounts_next_due IS NOT NULL AND c.accounts_next_due != '' THEN c.accounts_next_due 
                    ELSE '9999-12-31' 
                END ASC,
                c.name ASC;
        """, params)

        from services import accounts_orders
        ordered = accounts_orders.open_orders() if is_staff else {}
        filings_data = []
        overdue_count = 0
        due_60_count = 0
        in_progress_count = 0
        issues_count_total = 0
        filed_count = 0

        today = datetime.now().date()
        in_60_days = today + timedelta(days=60)
        seen_company_ids = set()

        for r in rows:
            cid = r['id']
            if cid in seen_company_ids:
                continue
            seen_company_ids.add(cid)

            due_str = r.get('accounts_next_due') or r.get('filing_due_date')
            filing_status = r.get('filing_status') or r.get('account_status')
            status = 'Not started'
            is_overdue = False

            if filing_status in ('Filed', 'Submitted'):
                status = 'Filed'
                filed_count += 1
            elif filing_status in ('In Progress', 'Draft', 'Ready to File', 'Ready to file', 'Review'):
                status = filing_status
                in_progress_count += 1
            elif due_str:
                try:
                    due_date = datetime.strptime(str(due_str)[:10], '%Y-%m-%d').date()
                    if due_date < today:
                        status = 'Overdue'
                        overdue_count += 1
                        is_overdue = True
                    elif due_date <= in_60_days:
                        status = 'Due Soon'
                        due_60_count += 1
                    else:
                        status = 'Active'
                except Exception:
                    status = 'Active'
            else:
                status = 'Active'

            # Calculate compliance issues count
            issues = 0
            if not r.get('reg_office') or r.get('reg_office') == 'United Kingdom':
                issues += 1
            if str(r.get('identity_verified') or '').lower() not in ('verified', '1', 'true'):
                issues += 1
            if str(r.get('psc_verified') or '').lower() not in ('verified', '1', 'true'):
                issues += 1
            if is_overdue:
                issues += 1

            issues_count_total += issues

            # Calculate Year End date
            year_end_str = ""
            if r.get('period_end'):
                try:
                    year_end_str = datetime.strptime(str(r.get('period_end'))[:10], '%Y-%m-%d').strftime('%d/%m/%Y')
                except Exception:
                    year_end_str = str(r.get('period_end'))
            elif due_str:
                try:
                    due_d = datetime.strptime(str(due_str)[:10], '%Y-%m-%d').date()
                    y_end = due_d - timedelta(days=270)
                    year_end_str = y_end.strftime('%d/%m/%Y')
                except Exception:
                    year_end_str = "31/05/2025"
            else:
                year_end_str = "31/12/2024"

            # Formatted Due Date
            formatted_due = "N/A"
            if due_str:
                try:
                    formatted_due = datetime.strptime(str(due_str)[:10], '%Y-%m-%d').strftime('%d/%m/%Y')
                except Exception:
                    formatted_due = str(due_str)

            filings_data.append({
                "id": cid,
                "company_id": cid,
                "company_name": r['company_name'],
                "company_number": r['company_number'] or "",
                "owner_name": r['owner_name'] or "",
                "owner_email": r['owner_email'] or "",
                "has_address": bool(r.get('reg_office')),
                "idv_status": "Verified" if str(r.get('identity_verified') or '').lower() in ('verified', '1', 'true') else 'Not started',
                "psc_status": "Verified" if str(r.get('psc_verified') or '').lower() in ('verified', '1', 'true') else 'Not started',
                "issues_count": issues,
                "year_end": year_end_str,
                "due_date": formatted_due,
                "raw_due_date": str(due_str) if due_str else "",
                "type": r.get('accounts_type') or "Micro-entity",
                "status": status,
                "filing_id": r.get('filing_id'),
                "confirmation_number": r.get('confirmation_number') or "",
                "notes": r.get('filing_notes') or "",
                "accounts_order": ordered.get(cid)
            })

        return success_response(start_response, data={
            "metrics": {
                "overdue": overdue_count,
                "due_in_60_days": due_60_count,
                "in_progress": in_progress_count,
                "issues": issues_count_total,
                "filed": filed_count,
                "total": len(filings_data)
            },
            "filings": filings_data,
            "companies": filings_data
        })

    # ── 2. GET /api/admin/accountancy/company-accounts ──────────────────────
    if path in ('/api/accountancy/company-accounts', '/api/admin/accountancy/company-accounts') and method == 'GET':
        if not is_staff:
            return error_response(start_response, "Access denied. Staff only.", status_code=403)
        rows = query_db("""
            SELECT c.id as company_id, c.name as company_name, c.company_number,
                   c.status as company_status, c.accounts_next_due, c.accounts_made_up_to,
                   ca.id as filing_id, ca.period_start, ca.period_end, ca.accounts_type, ca.status,
                   ca.filed_at, ca.created_at
            FROM companies c
            LEFT JOIN company_accounts ca ON ca.company_id = c.id
            ORDER BY c.name ASC;
        """)

        from services import accounts_orders
        ordered = accounts_orders.open_orders()
        due = _accounts_due(rows)
        # a company can have a row per period: its order shows on the one still to file, else the latest
        order_row = {}
        for at, r in enumerate(rows):
            key = (r.get('status') not in ('Filed', 'Submitted'), str(r.get('period_end') or ''))
            if r['company_id'] in ordered and (r['company_id'] not in order_row or key > order_row[r['company_id']][0]):
                order_row[r['company_id']] = (key, at)
        accounts = []
        for at, r in enumerate(rows):
            period_str = "2024-2025"
            if r.get('period_start') and r.get('period_end'):
                period_str = f"{str(r['period_start'])[:4]}-{str(r['period_end'])[:4]}"

            accounts.append({
                "id": r['filing_id'] or r['company_id'],
                "company_id": r['company_id'],
                "company_name": r['company_name'],
                "company_number": r['company_number'] or "",
                "period": period_str,
                "type": r.get('accounts_type') or "Micro-entity Balance Sheet",
                "status": r.get('status') or "Draft",
                "filed_at": r.get('filed_at'),
                "due_date": due[at][0],
                "due_state": due[at][1],
                "accounts_order": ordered[r['company_id']] if order_row.get(r['company_id'], (0, -1))[1] == at else None
            })

        # companies that ordered their accounts come first, then accounts that are late (the longest late on top), then
        # those due in 60 days, then the rest by name; the ordered ones follow the same order among themselves
        rank = {'overdue': 0, 'soon': 1}
        accounts.sort(key=lambda a: (not a['accounts_order'], rank.get(a['due_state'], 2),
                                     a['due_date'] if a['due_state'] else ''))
        return success_response(start_response, data={"accounts": accounts})

    # ── 3. GET /api/admin/accountancy/hmrc ──────────────────────────────────
    if path in ('/api/accountancy/hmrc', '/api/admin/accountancy/hmrc') and method == 'GET':
        if not is_staff:
            return error_response(start_response, "Access denied. Staff only.", status_code=403)
        rows = query_db("""
            SELECT c.id, c.name as company_name, c.utr_number, c.status, c.accounts_next_due,
                   ca.status as filing_status
            FROM companies c
            LEFT JOIN company_accounts ca ON ca.company_id = c.id
            ORDER BY c.name ASC;
        """)

        from services import hmrc_ct600_filing as ct600
        latest = ct600.latest_by_company()
        labels = {'ACCEPT': 'Filed with HMRC', 'REJECT': 'Rejected by HMRC', 'PENDING': 'With HMRC',
                  'ERROR': 'Not sent', 'SENDING': 'With HMRC'}

        def uk(d):
            return '/'.join(reversed(str(d or '')[:10].split('-'))) if d else ''

        ct600_data = []
        seen = set()
        for r in rows:
            if r['id'] in seen:  # one row per company (company_accounts may hold several periods)
                continue
            seen.add(r['id'])
            sub = latest.get(r['id'])
            if sub:
                status = labels.get(sub['status'], sub['status'])
                if sub['test'] and sub['status'] == 'ACCEPT':
                    status = 'Test filing accepted'
                period = f"{uk(sub['period_start'])} - {uk(sub['period_end'])}"
                tax = f"£{float(sub['tax_payable'] or 0):,.2f}"
            else:
                status = r.get('status') if r.get('status') in ('Dissolved', 'Strike off proposed') else 'Not filed'
                period, tax = '', ''
            ct600_data.append({
                "id": r['id'],
                "company_id": r['id'],
                "company_name": r['company_name'],
                "utr": r.get('utr_number') or "",
                "period": period,
                "tax_due": tax,
                "status": status
            })

        return success_response(start_response, data={"ct600": ct600_data})

    # ── 4. POST /api/admin/accountancy or /api/admin/accountancy/<id>/file ─
    match_file = re.match(r'^/api/(?:admin/)?accountancy/(?:(\d+)/file|file)$', path)
    if (path in ('/api/accountancy', '/api/admin/accountancy', '/api/client/accountancy') or match_file) and method == 'POST':
        if not is_staff:
            return error_response(start_response, "Use the staff Accountancy menu to file accounts", status_code=403)
        comp_id_from_path = match_file.group(1) if match_file else None
        company_id = comp_id_from_path or body.get('company_id')
        if not company_id:
            return validation_error(start_response, {'company_id': "Choose a company to file accounts for."})
        errors = validate(body, {
            'period_start': {'label': 'Period start', 'type': 'date'},
            'period_end': {'label': 'Year end', 'type': 'date'},
            'due_date': {'label': 'Due date', 'type': 'date'},
            'confirmation_number': {'label': 'Confirmation number', 'max_length': 60},
            'notes': {'label': 'Internal notes', 'max_length': 4000},
        })
        start_d, end_d = parse_date(body.get('period_start')), parse_date(body.get('period_end'))
        if not errors and start_d and end_d and end_d <= start_d:
            errors['period_end'] = "Year end must be after the period start."
        if errors:
            return validation_error(start_response, errors)

        try:
            company_id = int(company_id)
        except (ValueError, TypeError):
            return error_response(start_response, "Invalid company ID", status_code=400)

        company = query_db("SELECT id, user_id, name FROM companies WHERE id = ? LIMIT 1;", (company_id,), one=True)
        if not company:
            return error_response(start_response, "Company not found", status_code=404)

        accounts_type = body.get('accounts_type') or body.get('type') or 'Micro-entity'
        status = body.get('status') or 'Filed'
        period_start = body.get('period_start') or '2024-01-01'
        period_end = body.get('period_end') or '2024-12-31'
        due_date = body.get('due_date') or '2025-09-30'
        notes = body.get('notes') or body.get('submission_notes') or ''

        import secrets
        conf_num = body.get('confirmation_number') or f"AC-{secrets.randbelow(900000) + 100000}"

        # Insert or update in company_accounts
        existing = query_db("SELECT id, status FROM company_accounts WHERE company_id = ? LIMIT 1;", (company_id,), one=True)
        if existing:
            execute_db("""
                UPDATE company_accounts
                SET accounts_type = ?, status = ?, period_start = ?, period_end = ?,
                    due_date = ?, confirmation_number = ?, notes = ?, filed_at = datetime('now'), updated_at = datetime('now')
                WHERE id = ?;
            """, (accounts_type, status, period_start, period_end, due_date, conf_num, notes, existing['id']))
            filing_id = existing['id']
        else:
            filing_id = execute_db("""
                INSERT INTO company_accounts (
                    company_id, user_id, period_start, period_end, due_date,
                    accounts_type, status, confirmation_number, notes, filed_at, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'), datetime('now'));
            """, (company_id, company['user_id'] or user_id, period_start, period_end, due_date, accounts_type, status, conf_num, notes))

        # Update company's account_status
        execute_db("UPDATE companies SET account_status = ? WHERE id = ?;", (status, company_id))

        # Newly filed -> tell the customer (app.py notify_accounts_filed)
        if str(status).strip().lower() == 'filed' and str((existing or {}).get('status') or '').lower() != 'filed':
            from services.client_mail import notify_accounts_filed
            notify_accounts_filed(company_id, period_end=period_end, confirmation=conf_num, triggered_by=user_id)

        return success_response(start_response, data={
            "id": filing_id,
            "company_id": company_id,
            "confirmation_number": conf_num,
            "status": status,
            "accounts_type": accounts_type
        }, message="Company accounts filed successfully!", status_code=201)

    # ── 5. DELETE /api/admin/accountancy/<company_id> (Remove / Reset Filing) ─
    match_del_filing = re.match(r'^/api/(?:admin/)?accountancy/(\d+)$', path)
    if match_del_filing and method == 'DELETE':
        if not is_staff:
            return error_response(start_response, "Access denied. Staff only.", status_code=403)
        comp_id = int(match_del_filing.group(1))
        execute_db("DELETE FROM company_accounts WHERE company_id = ?;", (comp_id,))
        execute_db("UPDATE companies SET account_status = 'Not started' WHERE id = ?;", (comp_id,))
        return success_response(start_response, message="Filing record removed successfully.")

    # ── 6. POST /api/admin/accountancy/bulk-delete ─────────────────────────
    if path in ('/api/accountancy/bulk-delete', '/api/admin/accountancy/bulk-delete') and method == 'POST':
        if not is_staff:
            return error_response(start_response, "Access denied. Staff only.", status_code=403)
        ids = body.get('ids', [])
        if not ids or not isinstance(ids, list):
            return error_response(start_response, "No record IDs provided for deletion", status_code=400)

        placeholders = ','.join('?' for _ in ids)
        execute_db(f"DELETE FROM company_accounts WHERE company_id IN ({placeholders});", tuple(ids))
        execute_db(f"UPDATE companies SET account_status = 'Not started' WHERE id IN ({placeholders});", tuple(ids))
        return success_response(start_response, message=f"Successfully reset {len(ids)} filing records.")

    # ── 7. GET / POST / DELETE /api/admin/accountancy/<id>/books ───────────
    match_books = re.match(r'^/api/(?:admin/)?accountancy/(\d+)/books(?:/(\d+))?$', path)
    if match_books:
        comp_id = int(match_books.group(1))
        entry_id = int(match_books.group(2)) if match_books.group(2) else None

        company = query_db(
            "SELECT id, name, company_number, director, accounts_next_due, user_id, account_status FROM companies WHERE id = ? LIMIT 1;",
            (comp_id,),
            one=True,
        )
        if not company:
            return error_response(start_response, "Company not found", status_code=404)
        if not _can_access_company(company):
            return error_response(start_response, "Access denied", status_code=403)

        period_end = (query.get('period_end') or [''])[0].strip() if isinstance(query.get('period_end'), list) else str(query.get('period_end') or '').strip()

        if method == 'GET':
            workspace, err = build_company_books_workspace(
                comp_id,
                period_end=period_end or None,
                status_hint=company.get('account_status'),
            )
            if err:
                return error_response(start_response, err, status_code=404)
            # Flatten for success_response(data=...) — also keep top-level keys like app.py
            return success_response(start_response, data=workspace)

        if method == 'POST':
            if not is_staff:
                return error_response(start_response, "Access denied. Staff only.", status_code=403)
            desc = (body.get('description') or body.get('desc') or '').strip()
            amount_val = body.get('amount')
            category = body.get('category') or 'Other'
            direction = body.get('direction', 'in')
            entry_date = body.get('entry_date') or body.get('date') or str(datetime.now().date())
            period_end_body = body.get('period_end') or period_end or str(datetime.now().date())

            errors = validate({**body, 'description': desc, 'entry_date': entry_date}, {
                'description': {'label': 'Description', 'required': True, 'max_length': 200},
                'amount': {'label': 'Amount', 'required': True, 'type': 'amount', 'min': 0.01},
                'entry_date': {'label': 'Date', 'type': 'date'},
            })
            if errors:
                return validation_error(start_response, errors)

            try:
                if isinstance(amount_val, str):
                    amount_val = re.sub(r'[^\d.-]', '', amount_val)
                amount = float(amount_val)
                if direction == 'out' and amount > 0:
                    amount = -amount
                elif direction == 'in':
                    amount = abs(amount)
                elif amount > 0 and category in BOOK_OUTFLOW_CATEGORIES:
                    amount = -amount
            except (ValueError, TypeError):
                return error_response(start_response, "Valid amount is required", status_code=400)

            try:
                if '/' in str(entry_date):
                    parts = str(entry_date).split('/')
                    if len(parts) == 3:
                        entry_date = f"{parts[2]}-{parts[1]}-{parts[0]}"
            except Exception:
                entry_date = str(datetime.now().date())

            eid = execute_db("""
                INSERT INTO company_book_entries (company_id, period_end, entry_date, description, amount, category, source, created_at)
                VALUES (?, ?, ?, ?, ?, ?, 'manual', datetime('now'));
            """, (comp_id, period_end_body, entry_date, desc, amount, category))

            workspace, _ = build_company_books_workspace(comp_id, period_end=period_end_body)
            return success_response(
                start_response,
                data={"id": eid, **(workspace or {})},
                message="Book entry recorded successfully.",
                status_code=201,
            )

        if method == 'DELETE' and entry_id:
            if not is_staff:
                return error_response(start_response, "Access denied. Staff only.", status_code=403)
            execute_db("DELETE FROM company_book_entries WHERE id = ? AND company_id = ?;", (entry_id, comp_id))
            workspace, _ = build_company_books_workspace(comp_id, period_end=period_end or None)
            return success_response(
                start_response,
                data=workspace or {},
                message="Book entry deleted successfully.",
            )

    return None



def _ch_filing_routes(start_response, path, method, user, body):
    """Accountancy › File at Companies House (software filing through the XML Gateway).

    GET  /api/admin/accountancy/ch-settings              presenter account (never the authentication code)
    PUT  /api/admin/accountancy/ch-settings              save it (admins)
    GET  /api/admin/accountancy/<company>/ch-filing      form starting values, earlier submissions, settings
    POST /api/admin/accountancy/<company>/ch-filing/check    problems that stop the filing
    POST /api/admin/accountancy/<company>/ch-filing/preview  the iXBRL accounts document (html)
    POST /api/admin/accountancy/<company>/ch-filing/submit   send it (admins and managers)
    POST /api/admin/accountancy/<company>/ch-filing/manual   record accounts filed by hand on Companies House's website
    POST /api/admin/accountancy/ch-filing/<submission>/rejected  Companies House refused accounts filed by hand
    POST /api/admin/accountancy/ch-filing/<submission>/status  ask Companies House for the result
    """
    from services import ch_accounts_filing as chf
    role = user.get('role')
    if role not in ('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'STAFF'):
        return error_response(start_response, "Staff only", status_code=403)
    body = body if isinstance(body, dict) else {}

    if path.endswith('/accountancy/ch-settings'):
        if method == 'GET':
            return success_response(start_response, data={'settings': chf.settings()})
        if method == 'PUT':
            if role not in ('SUPER_ADMIN', 'ADMIN'):
                return error_response(start_response, "Only admins can change the filing account", status_code=403)
            saved, err = chf.save_settings(body)
            if err:
                return error_response(start_response, err, status_code=400)
            from services.smart_intake import log_activity
            log_activity(user, 'CH_FILING_SETTINGS', 'settings', None,
                         f"Companies House filing account saved ({'live' if saved['live'] else 'test'} service)")
            return success_response(start_response, data={'settings': saved}, message='Filing account saved')
        return error_response(start_response, "Method not allowed", status_code=405)

    m = re.match(r'^/api/(?:admin/)?accountancy/ch-filing/(\d+)/status$', path)
    if m and method == 'POST':
        sub, err = chf.status(int(m.group(1)), user)
        if err:
            return error_response(start_response, err, status_code=400)
        return success_response(start_response, data={'submission': sub})

    m = re.match(r'^/api/(?:admin/)?accountancy/ch-filing/(\d+)/rejected$', path)
    if m and method == 'POST':
        if role not in ('SUPER_ADMIN', 'ADMIN', 'MANAGER'):
            return error_response(start_response, "Only admins and managers can change a filing", status_code=403)
        sub, err = chf.manual_rejected(int(m.group(1)), user)
        if err:
            return error_response(start_response, err, status_code=400)
        return success_response(start_response, data={'submission': sub})

    m = re.match(r'^/api/(?:admin/)?accountancy/(\d+)/ch-filing(?:/(check|preview|submit|manual))?$', path)
    if not m:
        return error_response(start_response, "Not found", status_code=404)
    company_id, action = int(m.group(1)), m.group(2)
    if not query_db("SELECT 1 FROM companies WHERE id = ?;", (company_id,), one=True):
        return error_response(start_response, "Company not found", status_code=404)
    if not action and method == 'GET':
        return success_response(start_response, data={
            'prefill': chf.prefill(company_id),
            'submissions': chf.submissions(company_id),
            'settings': chf.settings(),
        })
    if method != 'POST':
        return error_response(start_response, "Method not allowed", status_code=405)
    if action == 'check':
        return success_response(start_response, data={'problems': chf.check(body)})
    if action == 'preview':
        problems = chf.check(body)
        return success_response(start_response, data={'html': chf.build_ixbrl(body), 'problems': problems})
    if action in ('submit', 'manual'):
        if role not in ('SUPER_ADMIN', 'ADMIN', 'MANAGER'):
            return error_response(start_response, "Only admins and managers can file at Companies House", status_code=403)
        if action == 'manual':
            sub, problems = chf.record_manual(company_id, body, body.get('confirmation_number'), user)
        else:
            sub, problems = chf.submit(company_id, body, user)
        if problems:
            return json_response(start_response, {'success': False, 'error': problems[0], 'problems': problems},
                                 status_code=400)
        return success_response(start_response, data={'submission': sub},
                                message=sub.get('message') if sub else None)
    return error_response(start_response, "Not found", status_code=404)


def _accounts_due(rows):
    """[(due date, state)] for the Company Accounts rows; state: 'overdue', 'soon' (within 60 days) or ''. A company can
    have several rows (one per period): only one carries the date, and none once the accounts that are due are filed."""
    def day(v):
        try:
            return datetime.strptime(str(v or '')[:10], '%Y-%m-%d').date()
        except ValueError:
            return None

    today = datetime.now().date()
    out = [('', '')] * len(rows)
    by_company = {}
    for at, r in enumerate(rows):
        by_company.setdefault(r['company_id'], []).append(at)
    for ats in by_company.values():
        r = rows[ats[0]]
        due, made_up_to = day(r.get('accounts_next_due')), day(r.get('accounts_made_up_to'))
        if not due or str(r.get('company_status') or '').strip().lower() in ('dissolved', 'closed', 'converted-closed', 'removed'):
            continue
        filed = [a for a in ats if rows[a].get('status') in ('Filed', 'Submitted')]
        if any(not made_up_to or not day(rows[a].get('period_end')) or day(rows[a]['period_end']) >= made_up_to
               for a in filed):
            continue  # already filed here: Companies House shows the next date after its next update
        row = max(ats, key=lambda a: (a not in filed, str(rows[a].get('period_end') or '')))
        state = 'overdue' if due < today else 'soon' if due <= today + timedelta(days=60) else ''
        out[row] = (due.isoformat(), state)
    return out


def _bank_rules(start_response, company_id, method, user, body):
    """GET/PUT /api/admin/accountancy/<company>/bank-rules: {rules: {payee: category}} chosen in the bank statements
    step of the guided year-end filing, so next year the same payees are sorted without asking."""
    import json as _json
    from services import ch_accounts_filing as chf
    if user.get('role') not in ('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'STAFF'):
        return error_response(start_response, "Staff only", status_code=403)
    if not query_db("SELECT 1 FROM companies WHERE id = ?;", (company_id,), one=True):
        return error_response(start_response, "Company not found", status_code=404)
    key = f'bank_rules_{company_id}'
    if method == 'GET':
        try:
            rules = _json.loads(chf._setting(key) or '{}')
        except ValueError:
            rules = {}
        return success_response(start_response, data={'rules': rules if isinstance(rules, dict) else {}})
    if method == 'PUT':
        got = (body or {}).get('rules') if isinstance(body, dict) else None
        if not isinstance(got, dict):
            return error_response(start_response, "rules must be an object", status_code=400)
        clean = {}
        for payee, cat in list(got.items())[:3000]:
            payee, cat = str(payee).strip()[:120], str(cat).strip()
            if payee and re.fullmatch(r'[a-z_]{2,30}', cat) and cat not in ('decide', 'unknown'):
                clean[payee] = cat
        chf._set(key, _json.dumps(clean))
        return success_response(start_response, data={'rules': clean})
    return error_response(start_response, "Method not allowed", status_code=405)


def _year_end_draft(start_response, company_id, method, user, body):
    """GET/PUT/DELETE /api/admin/accountancy/<company>/year-end-draft: the answers of a guided year-end filing that is
    not finished, so it can be carried on later. Never the authentication code or the bank statement lines (only the total per payee, so the
    query sheet can come back from the client days later)."""
    import datetime as _dt
    import json as _json
    from services import ch_accounts_filing as chf
    if user.get('role') not in ('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'STAFF'):
        return error_response(start_response, "Staff only", status_code=403)
    if not query_db("SELECT 1 FROM companies WHERE id = ?;", (company_id,), one=True):
        return error_response(start_response, "Company not found", status_code=404)
    key = f'year_end_draft_{company_id}'
    if method == 'GET':
        try:
            draft = _json.loads(chf._setting(key) or 'null')
        except ValueError:
            draft = None
        return success_response(start_response, data={'draft': draft if isinstance(draft, dict) else None})
    if method == 'DELETE':
        execute_db("DELETE FROM settings WHERE key = ?;", (key,))
        return success_response(start_response, data={'draft': None})
    if method == 'PUT':
        got = (body or {}).get('draft') if isinstance(body, dict) else None
        if not isinstance(got, dict):
            return error_response(start_response, "draft must be an object", status_code=400)
        keep = {k: got[k] for k in ('answers', 'period_start', 'period_end', 'step', 'choices', 'rates', 'bank_info',
                                    'also_ct', 'xero_used', 'bank_summary', 'bank_comments', 'bank_typed') if k in got}
        if isinstance(keep.get('answers'), dict):
            keep['answers'] = {k: v for k, v in keep['answers'].items() if k != 'auth_code'}
        keep['saved_at'] = _dt.datetime.utcnow().strftime('%Y-%m-%d')
        keep['saved_by'] = user.get('name') or user.get('full_name') or ''
        text = _json.dumps(keep)
        if len(text) > 400_000:
            return error_response(start_response, "Too much to save", status_code=400)
        chf._set(key, text)
        return success_response(start_response, data={'draft': keep})
    return error_response(start_response, "Method not allowed", status_code=405)


def _xero_routes(start_response, path, method, user, body, query):
    """Accountancy › Xero (read only).

    GET  /api/admin/accountancy/xero-settings              app, connection, organisations, links (never the secret)
    PUT  /api/admin/accountancy/xero-settings              {client_id, client_secret} (admins)
    POST /api/admin/accountancy/xero/connect               {redirect} → {url} Xero's login page (admins)
    POST /api/admin/accountancy/xero/callback              {code, state, redirect} finish connecting (admins)
    POST /api/admin/accountancy/xero/organisations         read the connected organisations again (admins)
    POST /api/admin/accountancy/xero/disconnect            (admins)
    PUT  /api/admin/accountancy/<company>/xero             {tenant_id} which organisation is this company (managers)
    GET  /api/admin/accountancy/<company>/xero?start=&end= the year's figures and checks from the books
    """
    from services import xero_connect as xero
    role = user.get('role')
    if role not in ('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'STAFF'):
        return error_response(start_response, "Staff only", status_code=403)
    body = body if isinstance(body, dict) else {}
    admin = role in ('SUPER_ADMIN', 'ADMIN')

    def q(name):
        v = (query or {}).get(name)
        return str((v[0] if isinstance(v, list) and v else v) or '').strip()

    def done(data, err, status=400):
        return error_response(start_response, err, status_code=status) if err else success_response(start_response, data=data)

    if path.endswith('/accountancy/xero-settings'):
        if method == 'GET':
            return success_response(start_response, data={'settings': xero.settings()})
        if method == 'PUT':
            if not admin:
                return error_response(start_response, "Only admins can change the Xero app", status_code=403)
            s, err = xero.save_settings(body)
            return done({'settings': s}, err)
        return error_response(start_response, "Method not allowed", status_code=405)

    m = re.search(r'/accountancy/xero/(connect|callback|organisations|disconnect)$', path)
    if m:
        if method != 'POST':
            return error_response(start_response, "Method not allowed", status_code=405)
        if not admin:
            return error_response(start_response, "Only admins can connect Xero", status_code=403)
        action = m.group(1)
        if action == 'connect':
            url, err = xero.authorize_url(body.get('redirect'))
            return done({'url': url}, err)
        if action == 'callback':
            s, err = xero.finish(body.get('code'), body.get('state'), body.get('redirect'),
                                 user.get('name') or user.get('email') or '')
            return done({'settings': s}, err)
        if action == 'organisations':
            _, err = xero.refresh_organisations()
            return done({'settings': xero.settings()}, err)
        return success_response(start_response, data={'settings': xero.disconnect()})

    m = re.search(r'/accountancy/(\d+)/xero$', path)
    if m:
        company_id = int(m.group(1))
        if not query_db("SELECT 1 FROM companies WHERE id = ?;", (company_id,), one=True):
            return error_response(start_response, "Company not found", status_code=404)
        if method == 'PUT':
            if role not in ('SUPER_ADMIN', 'ADMIN', 'MANAGER'):
                return error_response(start_response, "Only managers and admins can link Xero", status_code=403)
            links, err = xero.link(company_id, str(body.get('tenant_id') or ''))
            return done({'links': links}, err)
        if method == 'GET':
            data, err = xero.figures(company_id, q('start'), q('end'))
            return done({'figures': data}, err)
        return error_response(start_response, "Method not allowed", status_code=405)
    return error_response(start_response, "Not found", status_code=404)


def _ct600_routes(start_response, path, method, user, body):
    """Accountancy › Company Tax Return (CT600) to HMRC through Corporation Tax online.

    GET  /api/admin/accountancy/hmrc-settings                Government Gateway, vendor and product (never the password)
    PUT  /api/admin/accountancy/hmrc-settings                save them (admins)
    GET  /api/admin/accountancy/<company>/ct600              form starting values, earlier returns, settings
    GET  /api/admin/accountancy/<company>/ct600/companies-house   accounts from the last Companies House filing
    POST /api/admin/accountancy/<company>/ct600/calculate    the tax computation and problems that stop the return
    POST /api/admin/accountancy/<company>/ct600/returns      the one or two returns for a set of accounts
    POST /api/admin/accountancy/<company>/ct600/preview      {doc: accounts|computations} the iXBRL document (html)
    POST /api/admin/accountancy/<company>/ct600/submit       send it (admins and managers)
    POST /api/admin/accountancy/ct600/<submission>/status    ask HMRC for the answer
    """
    from services import hmrc_ct600_filing as ct600
    role = user.get('role')
    if role not in ('SUPER_ADMIN', 'ADMIN', 'MANAGER', 'STAFF'):
        return error_response(start_response, "Staff only", status_code=403)
    body = body if isinstance(body, dict) else {}

    if path.endswith('/accountancy/hmrc-settings'):
        if method == 'GET':
            return success_response(start_response, data={'settings': ct600.settings()})
        if method == 'PUT':
            if role not in ('SUPER_ADMIN', 'ADMIN'):
                return error_response(start_response, "Only admins can change the HMRC filing account", status_code=403)
            saved, err = ct600.save_settings(body)
            if err:
                return error_response(start_response, err, status_code=400)
            from services.smart_intake import log_activity
            log_activity(user, 'HMRC_CT_FILING_SETTINGS', 'settings', None,
                         f"HMRC Corporation Tax filing account saved ({'live' if saved['live'] else 'test'} service)")
            return success_response(start_response, data={'settings': saved}, message='HMRC filing account saved')
        return error_response(start_response, "Method not allowed", status_code=405)

    m = re.match(r'^/api/(?:admin/)?accountancy/ct600/(\d+)/status$', path)
    if m and method == 'POST':
        sub, err = ct600.status(int(m.group(1)), user)
        if err:
            return error_response(start_response, err, status_code=400)
        return success_response(start_response, data={'submission': sub})

    m = re.match(r'^/api/(?:admin/)?accountancy/(\d+)/year-end$', path)
    if m and method == 'GET':
        found = ct600.year_end_prefill(int(m.group(1)))
        if not found:
            return error_response(start_response, "Company not found", status_code=404)
        return success_response(start_response, data={'prefill': found})

    m = re.match(r'^/api/(?:admin/)?accountancy/(\d+)/ct600(?:/(calculate|returns|preview|submit|companies-house))?$', path)
    if not m:
        return error_response(start_response, "Not found", status_code=404)
    company_id, action = int(m.group(1)), m.group(2)
    if not query_db("SELECT 1 FROM companies WHERE id = ?;", (company_id,), one=True):
        return error_response(start_response, "Company not found", status_code=404)
    if method == 'GET' and not action:
        return success_response(start_response, data={
            'prefill': ct600.prefill(company_id),
            'submissions': ct600.submissions(company_id),
            'settings': ct600.settings(),
            'has_companies_house_accounts': bool(ct600.companies_house_accounts(company_id)),
        })
    if method == 'GET' and action == 'companies-house':
        found = ct600.companies_house_accounts(company_id)
        if not found:
            return error_response(start_response, "No Companies House filing found for this company", status_code=404)
        return success_response(start_response, data={'accounts': found})
    if method != 'POST':
        return error_response(start_response, "Method not allowed", status_code=405)
    if action == 'calculate':
        return success_response(start_response, data={'summary': ct600.summary(body), 'problems': ct600.check(body)})
    if action == 'returns':
        parts = ct600.split(body)
        return success_response(start_response, data={'returns': [
            {'data': one, 'summary': ct600.summary(one), 'problems': ct600.check(one)} for one in parts]})
    if action == 'preview':
        doc = str(body.get('doc') or 'computations')
        if doc == 'accounts':
            page = ct600.build_accounts(body)
        elif str(body.get('kind') or '') == 'dormant':
            return error_response(start_response, "A dormant company's return has no tax computation", status_code=400)
        else:
            page = ct600.build_computations(body)
        return success_response(start_response, data={'html': page, 'problems': ct600.check(body)})
    if action == 'submit':
        if role not in ('SUPER_ADMIN', 'ADMIN', 'MANAGER'):
            return error_response(start_response, "Only admins and managers can file with HMRC", status_code=403)
        sub, problems = ct600.submit(company_id, body, user)
        if problems:
            return json_response(start_response, {'success': False, 'error': problems[0], 'problems': problems},
                                 status_code=400)
        return success_response(start_response, data={'submission': sub},
                                message=sub.get('message') if sub else None)
    return error_response(start_response, "Not found", status_code=404)
