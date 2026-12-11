"""Accountancy › Xero: connect the firm's Xero (read only) and use a client's books to fill and check the year-end filing.

The firm registers its own app at developer.xero.com (free Starter plan: up to 5 connected organisations) and an admin
types the app's client ID and secret into "Xero" in Accountancy. "Connect Xero" sends the admin to Xero's own login page
(OAuth 2.0, authorization code); Xero sends them back to /admin/accountancy with a code, which the page posts here and
is swapped for tokens. Nobody types a Xero password here. Only read scopes are asked for, so nothing can be changed
in Xero.

Each company is linked to one Xero organisation (matched by company number or name when connecting, or chosen
by hand). For a financial year, `figures` reads the chart of accounts, the profit and loss for the year and the balance
sheet at the start and the end, and turns them into the guide's answers (yearEndPlan.js keys), with checks of the
books (suspense, uncategorised and conversion balances, an overdrawn director's loan, a negative bank balance…).
"""
import base64
import datetime
import json
import re
import secrets
import time
import urllib.error
import urllib.parse
import urllib.request

from services import ch_accounts_filing as chf

AUTHORIZE_URL = 'https://login.xero.com/identity/connect/authorize'
TOKEN_URL = 'https://identity.xero.com/connect/token'
REVOKE_URL = 'https://identity.xero.com/connect/revocation'
CONNECTIONS_URL = 'https://api.xero.com/connections'
API_URL = 'https://api.xero.com/api.xro/2.0/'
# Read only. Apps made after 2 March 2026 use Xero's granular scopes (one per report).
SCOPES = ' '.join((
    'openid', 'profile', 'email', 'offline_access',
    'accounting.settings.read',
    'accounting.reports.profitandloss.read',
    'accounting.reports.balancesheet.read',
))
STATE_MINUTES = 15

# The guide's business cost groups (yearEndPlan.js COST_GROUPS), recognised from the Xero account name.
COST_WORDS = (
    ('entertaining', r'entertain|client meal|hospitality'),
    ('staff', r'wage|salar|payroll|staff|employer.?s? (ni|national|pension)|pension|director.?s? (remuneration|fees)'),
    ('professional', r'accountan|accounting|legal|professional|audit|bookkeep|solicitor|companies house|filing fee|consultancy fees'),
    ('freelancers', r'subcontract|contractor|freelanc|outsourc|consultan'),
    ('software', r'software|subscription|computer|it (costs|services)|hosting|web ?site|internet|cloud|licen[cs]e'),
    ('marketing', r'advertis|marketing|promotion|ads\b|seo\b|sponsor'),
    ('travel', r'travel|motor|vehicle|mileage|fuel|parking|subsistence|accommodation|hotel|train|taxi|car '),
    ('bank', r'bank|interest paid|merchant|stripe|paypal fee|card fee|charges'),
    ('office', r'rent|rates|office|telephone|phone|mobile|postage|printing|stationery|utilit|light|heat|power|insurance|repairs|cleaning|equipment hire'),
    ('materials', r'purchases|cost of (sales|goods)|materials|stock|freight|carriage|packaging'),
)
CHECK_WORDS = (
    (r'suspense', 'Suspense'),
    (r'uncategori[sz]ed|ask (my|the) accountant|to be (allocated|reviewed)', 'Not yet sorted'),
    (r'historical adjustment|conversion balance', 'Historical adjustment (left over from moving to Xero)'),
    (r'rounding', 'Rounding'),
    (r'unpaid expense claims', 'Unpaid expense claims'),
)


# ── settings and connection ────────────────────────────────────────────────────────────────────────────────────────

def _json(key, default):
    try:
        return json.loads(chf._setting(key) or 'null') or default
    except ValueError:
        return default


def settings():
    """What the screen may show: never the client secret or the tokens."""
    tokens = _json('xero_tokens', {})
    return {
        'client_id': chf._setting('xero_client_id'),
        'has_secret': bool(chf._setting('xero_client_secret')),
        'ready': bool(chf._setting('xero_client_id') and chf._setting('xero_client_secret')),
        'connected': bool(tokens.get('refresh_token')),
        'connected_at': tokens.get('connected_at'),
        'connected_by': tokens.get('connected_by'),
        'organisations': _json('xero_orgs', []),
        'links': _json('xero_links', {}),
        'scopes': SCOPES,
    }


def save_settings(data):
    data = data if isinstance(data, dict) else {}
    client_id = re.sub(r'\s+', '', str(data.get('client_id') or ''))
    secret = re.sub(r'\s+', '', str(data.get('client_secret') or ''))
    if client_id and not re.fullmatch(r'[A-Za-z0-9]{20,64}', client_id):
        return None, 'The client ID is the long code shown for your app at developer.xero.com (letters and numbers).'
    if secret and len(secret) < 20:
        return None, 'That does not look like a Xero client secret.'
    if client_id != chf._setting('xero_client_id'):
        _forget()
    chf._set('xero_client_id', client_id)
    if secret:
        chf._set('xero_client_secret', secret)
    return settings(), None


def _forget():
    for key in ('xero_tokens', 'xero_orgs', 'xero_state'):
        chf._set(key, '')


def _redirect_ok(redirect):
    return isinstance(redirect, str) and re.fullmatch(r'https?://[A-Za-z0-9.-]+(:\d+)?/admin/accountancy', redirect)


def authorize_url(redirect):
    """The Xero login page to send the admin to. redirect: this site's /admin/accountancy (as registered in the app)."""
    s = settings()
    if not s['ready']:
        return None, 'Add the Xero app’s client ID and secret first.'
    if not _redirect_ok(redirect):
        return None, 'Open Accountancy from this site’s own address and try again.'
    state = secrets.token_urlsafe(24)
    chf._set('xero_state', json.dumps({'value': state, 'at': time.time(), 'redirect': redirect}))
    return AUTHORIZE_URL + '?' + urllib.parse.urlencode({
        'response_type': 'code', 'client_id': s['client_id'], 'redirect_uri': redirect, 'scope': SCOPES, 'state': state,
    }), None


def _token_request(fields):
    auth = base64.b64encode(f"{chf._setting('xero_client_id')}:{chf._setting('xero_client_secret')}".encode()).decode()
    req = urllib.request.Request(TOKEN_URL, data=urllib.parse.urlencode(fields).encode(), method='POST', headers={
        'Authorization': f'Basic {auth}', 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode('utf-8'))


def _save_tokens(got, extra=None):
    old = _json('xero_tokens', {})
    tokens = {**old, **(extra or {}),
              'access_token': got['access_token'],
              'refresh_token': got.get('refresh_token') or old.get('refresh_token'),
              'expires_at': time.time() + int(got.get('expires_in') or 1800) - 60}
    chf._set('xero_tokens', json.dumps(tokens))
    return tokens


def finish(code, state, redirect, user_name=''):
    """Xero sent the admin back: check the state, swap the code for tokens, list the organisations, link companies."""
    saved = _json('xero_state', {})
    chf._set('xero_state', '')
    if not saved or not state or not secrets.compare_digest(str(saved.get('value')), str(state)):
        return None, 'This Xero answer does not match a connection started here. Press Connect Xero again.'
    if time.time() - float(saved.get('at') or 0) > STATE_MINUTES * 60 or redirect != saved.get('redirect'):
        return None, 'The Xero login took too long. Press Connect Xero again.'
    try:
        got = _token_request({'grant_type': 'authorization_code', 'code': str(code or ''), 'redirect_uri': redirect})
    except urllib.error.HTTPError as e:
        return None, _xero_error(e, 'Xero did not accept the login')
    except (urllib.error.URLError, TimeoutError, ValueError):
        return None, 'Could not reach Xero. Try again in a minute.'
    _save_tokens(got, {'connected_at': datetime.datetime.now().isoformat(timespec='minutes'), 'connected_by': user_name})
    orgs, err = refresh_organisations()
    if err:
        return None, err
    return settings(), None


def _xero_error(e, prefix):
    try:
        detail = json.loads(e.read().decode('utf-8'))
        msg = detail.get('error_description') or detail.get('error') or detail.get('Detail') or detail.get('Message')
    except Exception:
        msg = None
    if e.code == 401:
        return f'{prefix}: the client ID or secret is wrong, or the connection was removed in Xero.'
    if e.code == 403:
        return f'{prefix}: this Xero organisation has not allowed this CRM to read it (connect it again and tick it).'
    if e.code == 429:
        return 'Xero says too many requests for now. Try again in a minute.'
    return f'{prefix} ({e.code}{": " + msg if msg else ""}).'


def _access_token():
    tokens = _json('xero_tokens', {})
    if not tokens.get('refresh_token'):
        return None, 'Xero is not connected. An admin can connect it from “Xero” in Accountancy.'
    if tokens.get('access_token') and float(tokens.get('expires_at') or 0) > time.time():
        return tokens['access_token'], None
    try:
        got = _token_request({'grant_type': 'refresh_token', 'refresh_token': tokens['refresh_token']})
    except urllib.error.HTTPError as e:
        if e.code in (400, 401):
            chf._set('xero_tokens', '')
            return None, 'The Xero connection has expired (not used for 60 days, or removed in Xero). Connect Xero again.'
        return None, _xero_error(e, 'Xero did not renew the connection')
    except (urllib.error.URLError, TimeoutError, ValueError):
        return None, 'Could not reach Xero. Try again in a minute.'
    return _save_tokens(got)['access_token'], None


def _get(url, tenant=None, params=None):
    token, err = _access_token()
    if err:
        return None, err
    headers = {'Authorization': f'Bearer {token}', 'Accept': 'application/json'}
    if tenant:
        headers['xero-tenant-id'] = tenant
    full = url + ('?' + urllib.parse.urlencode(params) if params else '')
    try:
        with urllib.request.urlopen(urllib.request.Request(full, headers=headers), timeout=45) as resp:
            return json.loads(resp.read().decode('utf-8')), None
    except urllib.error.HTTPError as e:
        return None, _xero_error(e, 'Xero refused')
    except (urllib.error.URLError, TimeoutError, ValueError):
        return None, 'Could not reach Xero. Try again in a minute.'


def _digits(v):
    return re.sub(r'[^0-9A-Z]', '', str(v or '').upper()).lstrip('0')


def _name(v):
    return re.sub(r'\b(limited|ltd|plc|llp)\b|[^a-z0-9]', '', str(v or '').lower())


def refresh_organisations():
    """The organisations the connection may read, with their company numbers; companies not yet linked are linked
    when the company number (or else the name) matches exactly."""
    conns, err = _get(CONNECTIONS_URL)
    if err:
        return None, err
    orgs = []
    for c in conns or []:
        if c.get('tenantType') not in (None, 'ORGANISATION'):
            continue
        org = {'tenant_id': c.get('tenantId'), 'name': c.get('tenantName') or '', 'number': ''}
        got, _ = _get(API_URL + 'Organisation', c.get('tenantId'))
        if got and got.get('Organisations'):
            o = got['Organisations'][0]
            org.update(number=o.get('RegistrationNumber') or '', legal_name=o.get('LegalName') or '',
                       currency=o.get('BaseCurrency') or 'GBP')
        orgs.append(org)
    chf._set('xero_orgs', json.dumps(orgs))
    links = _json('xero_links', {})
    known = {o['tenant_id'] for o in orgs}
    links = {k: v for k, v in links.items() if v in known}
    from db import query_db
    for row in query_db("SELECT id, name, company_number FROM companies;") or []:
        key = str(row['id'])
        if key in links:
            continue
        match = [o for o in orgs if o['number'] and _digits(o['number']) == _digits(row['company_number'])] or \
                [o for o in orgs if _name(o['name']) and _name(o['name']) in (_name(row['name']),)] or \
                [o for o in orgs if o.get('legal_name') and _name(o['legal_name']) == _name(row['name'])]
        if len(match) == 1:
            links[key] = match[0]['tenant_id']
    chf._set('xero_links', json.dumps(links))
    return orgs, None


def link(company_id, tenant_id):
    links = _json('xero_links', {})
    if tenant_id:
        if tenant_id not in {o['tenant_id'] for o in _json('xero_orgs', [])}:
            return None, 'That Xero organisation is not connected.'
        links[str(company_id)] = tenant_id
    else:
        links.pop(str(company_id), None)
    chf._set('xero_links', json.dumps(links))
    return links, None


def disconnect():
    tokens = _json('xero_tokens', {})
    if tokens.get('refresh_token') and chf._setting('xero_client_secret'):
        try:
            auth = base64.b64encode(f"{chf._setting('xero_client_id')}:{chf._setting('xero_client_secret')}".encode()).decode()
            req = urllib.request.Request(REVOKE_URL, method='POST', data=urllib.parse.urlencode(
                {'token': tokens['refresh_token']}).encode(), headers={
                'Authorization': f'Basic {auth}', 'Content-Type': 'application/x-www-form-urlencoded'})
            urllib.request.urlopen(req, timeout=20).close()
        except Exception:
            pass
    _forget()
    return settings()


# ── reading the books ──────────────────────────────────────────────────────────────────────────────────────────────

def _num(v):
    try:
        return float(str(v).replace(',', '') or 0)
    except ValueError:
        return 0.0


def report_lines(report):
    """Account lines of a Xero report (standard layout): [{id, name, amount, section}]. The first amount column."""
    out = []
    reports = (report or {}).get('Reports') or []
    if not reports:
        return out

    def walk(rows, section):
        for r in rows or []:
            if r.get('RowType') == 'Section':
                walk(r.get('Rows'), r.get('Title') or section)
            elif r.get('RowType') == 'Row':
                cells = r.get('Cells') or []
                if len(cells) < 2:
                    continue
                acc = next((a.get('Value') for a in (cells[0].get('Attributes') or []) if a.get('Id') == 'account'), None)
                out.append({'id': acc, 'name': cells[0].get('Value') or '', 'amount': _num(cells[1].get('Value')),
                            'section': section or ''})
    walk(reports[0].get('Rows'), '')
    return out


def _cost_group(name, kind):
    n = name.lower()
    if kind == 'WAGESEXPENSE' or kind == 'SUPERANNUATIONEXPENSE':
        return 'staff'
    for key, words in COST_WORDS:
        if re.search(words, n):
            return key
    return 'materials' if kind == 'DIRECTCOSTS' else 'other'


def _day_before(iso):
    return (datetime.date.fromisoformat(iso) - datetime.timedelta(days=1)).isoformat()


def figures(company_id, start, end):
    """The guide's answers from the linked organisation's books for start..end, every account used and where it went,
    and checks of the books."""
    try:
        datetime.date.fromisoformat(start)
        datetime.date.fromisoformat(end)
    except (TypeError, ValueError):
        return None, 'The financial year is missing.'
    tenant = _json('xero_links', {}).get(str(company_id))
    if not tenant:
        return None, 'Choose which Xero organisation is this company.'
    accounts, err = _get(API_URL + 'Accounts', tenant)
    if err:
        return None, err
    pl, err = _get(API_URL + 'Reports/ProfitAndLoss', tenant, {'fromDate': start, 'toDate': end, 'standardLayout': 'true'})
    if err:
        return None, err
    bs, err = _get(API_URL + 'Reports/BalanceSheet', tenant, {'date': end, 'standardLayout': 'true'})
    if err:
        return None, err
    opening, err = _get(API_URL + 'Reports/BalanceSheet', tenant, {'date': _day_before(start), 'standardLayout': 'true'})
    if err:
        return None, err
    org = next((o for o in _json('xero_orgs', []) if o['tenant_id'] == tenant), {})
    return work_out(accounts, pl, bs, opening, org), None


def work_out(accounts, pl, bs, opening, org=None):
    """The mapping itself (no network): Xero's chart of accounts and three reports → guide answers and checks."""
    kinds = {a.get('AccountID'): a for a in (accounts or {}).get('Accounts') or []}

    def kind(line):
        a = kinds.get(line['id']) or {}
        return a.get('Type') or ('EQUITY' if 'equity' in line['section'].lower() else '')

    def code(line):
        return (kinds.get(line['id']) or {}).get('Code') or ''

    used, checks = [], []
    ans = {'sales': 0.0, 'other_income': 0.0, 'cost_': {}}
    xero_profit = 0.0
    depreciation = ctax = 0.0
    for line in report_lines(pl):
        k, n, v = kind(line), line['name'], line['amount']
        if k in ('REVENUE', 'SALES') and not re.search(r'interest|grant|dividends? (received|income)|rental income', n, re.I):
            ans['sales'] += v
            to = 'sales'
            xero_profit += v
        elif k in ('OTHERINCOME', 'REVENUE', 'SALES'):
            ans['other_income'] += v
            to = 'other_income'
            xero_profit += v
        elif k == 'DEPRECIATN' or re.search(r'depreciation|amorti[sz]ation', n, re.I):
            depreciation += v
            to = 'not used: the guide works out depreciation itself'
            xero_profit -= v
        elif re.search(r'corporation tax|income tax expense|tax on profit', n, re.I):
            ctax += v
            to = 'not used: the guide works out the tax itself'
        elif k in ('EXPENSE', 'OVERHEADS', 'DIRECTCOSTS', 'WAGESEXPENSE', 'SUPERANNUATIONEXPENSE') or line['section']:
            g = _cost_group(n, k)
            ans['cost_'][g] = ans['cost_'].get(g, 0.0) + v
            to = f'cost_{g}'
            xero_profit -= v
        else:
            continue
        used.append({'report': 'Profit and loss', 'code': code(line), 'name': n, 'type': k, 'amount': round(v, 2), 'to': to})

    def position(report, keep):
        p = {'bank': 0.0, 'customers_owe': 0.0, 'fixed_cost': 0.0, 'fixed_net': 0.0, 'director': 0.0, 'tax': 0.0,
             'bills': 0.0, 'share_capital': 0.0, 'dividends': 0.0, 'equity': 0.0, 'banks': [], 'net': 0.0}
        for line in report_lines(report):
            k, n, v = kind(line), line['name'], line['amount']
            low = n.lower()
            sec = line['section'].lower()
            if re.search(r'director|dla\b|loan account|shareholder', low) and k not in ('EQUITY',):
                # positive among assets = owed to the company; among liabilities = owed to the director
                is_asset = k in ('CURRENT', 'PREPAYMENT', 'NONCURRENT', 'FIXED', 'BANK') or 'asset' in sec
                p['director'] += -v if is_asset else v
                to = 'director'
            elif k == 'BANK' or 'bank' in sec:
                p['bank'] += v
                p['banks'].append({'name': n, 'amount': round(v, 2)})
                to = 'bank'
            elif k in ('FIXED', 'NONCURRENT') or 'fixed asset' in sec:
                p['fixed_net'] += v
                if not re.search(r'depreciation|amorti', low):
                    p['fixed_cost'] += v
                to = 'fixed'
            elif k in ('CURRENT', 'PREPAYMENT', 'INVENTORY') or 'current asset' in sec:
                p['customers_owe'] += v
                to = 'customers_owe'
            elif k in ('CURRLIAB', 'LIABILITY', 'TERMLIAB', 'PAYGLIABILITY', 'SUPERANNUATIONLIABILITY') or 'liabilit' in sec:
                if re.search(r'corporation tax', low):
                    p['tax'] += v
                    to = 'tax'
                else:
                    p['bills'] += v
                    to = 'bills_unpaid'
            elif k == 'EQUITY' or 'equity' in sec:
                p['equity'] += v
                if re.search(r'share capital|ordinary shares|called up', low):
                    p['share_capital'] += v
                    to = 'share_capital'
                elif re.search(r'dividend', low):
                    p['dividends'] += v
                    to = 'dividends'
                else:
                    to = 'equity'
            else:
                continue
            if to in ('bank', 'fixed', 'customers_owe'):
                p['net'] += v
            elif to in ('tax', 'bills_unpaid'):
                p['net'] -= v
            if keep:
                used.append({'report': 'Balance sheet', 'code': code(line), 'name': n, 'type': k, 'amount': round(v, 2), 'to': to})
            for pattern, label in CHECK_WORDS:
                if keep and re.search(pattern, low) and abs(v) >= 0.5:
                    checks.append({'level': 'warn', 'text': f'“{n}” has {gbp(v)} in it at the year end ({label}). Sort it out in Xero before filing.'})
        return p

    close = position(bs, True)
    close['net'] -= close['director']
    open_ = position(opening, False)
    for line in report_lines(pl):
        for pattern, label in CHECK_WORDS:
            if re.search(pattern, line['name'].lower()) and abs(line['amount']) >= 0.5:
                checks.append({'level': 'warn', 'text': f'“{line["name"]}” has {gbp(line["amount"])} in the profit and loss ({label}). Sort it out in Xero before filing.'})

    if close['director'] < -0.5:
        checks.append({'level': 'stop', 'text': f'In Xero the director owes the company {gbp(-close["director"])} at the year end (an overdrawn director’s loan). That needs the CT600A pages and may mean s455 tax: ask the accountant.'})
    for b in close['banks']:
        if b['amount'] < -0.5:
            checks.append({'level': 'warn', 'text': f'“{b["name"]}” is overdrawn in Xero ({gbp(b["amount"])}). If the bank was not overdrawn, some lines are missing or not reconciled.'})
    if depreciation:
        checks.append({'level': 'info', 'text': f'Xero has {gbp(depreciation)} of depreciation; the guide works it out itself (25% a year), so the profit can differ by that.'})
    if ctax:
        checks.append({'level': 'info', 'text': f'Xero has {gbp(ctax)} of Corporation Tax in the profit and loss; the guide works out the tax itself.'})
    dividends = -(close['dividends'] - open_['dividends'])
    if close['dividends'] and not open_['dividends'] and dividends < 0:
        dividends = 0
    if open_['equity'] == 0 and open_['bank'] == 0 and open_['bills'] == 0:
        checks.append({'level': 'info', 'text': 'Xero has nothing before this year: if the company is older, last year’s figures were not entered in Xero.'})

    equipment = max(0.0, close['fixed_cost'] - open_['fixed_cost'])
    answers = {
        'sales': r0(ans['sales']),
        'other_income': r0(ans['other_income']),
        **{f'cost_{k}': r0(v) for k, v in ans['cost_'].items()},
        'equipment': 'yes' if equipment >= 0.5 else 'no',
        'equipment_cost': r0(equipment) if equipment >= 0.5 else '',
        'bank': r0(close['bank']),
        'customers_owe': r0(close['customers_owe']),
        'bills_unpaid': r0(close['bills']),
        'director_owed': r0(close['director']) if close['director'] > 0.5 else '',
        'director_owes': r0(-close['director']) if close['director'] < -0.5 else '',
        'dividends': r0(dividends) if dividends > 0.5 else '',
        'share_capital': r0(close['share_capital']) if close['share_capital'] else '',
        # what is owed for earlier years: the year-end Corporation Tax balance less this year's charge booked in Xero
        'old_tax_owed': r0(max(0.0, close['tax'] - ctax)),
    }
    prior = {
        'prior_fixed': r0(open_['fixed_net']),
        'prior_current': r0(open_['bank'] + open_['customers_owe'] + max(0.0, -open_['director'])),
        'prior_creditors': r0(open_['bills'] + open_['tax'] + max(0.0, open_['director'])),
    }
    return {
        'organisation': (org or {}).get('name'),
        'answers': answers,
        'prior': prior,
        'xero': {
            'profit_before_tax': round(xero_profit, 2),
            'tax_owed_year_end': round(close['tax'], 2),
            'fixed_assets': round(close['fixed_net'], 2),
            'depreciation': round(depreciation, 2),
            'corporation_tax': round(ctax, 2),
            'banks': close['banks'],
            'net_assets': round(close['net'], 2),
        },
        'accounts': used,
        'checks': checks,
    }


def r0(v):
    return str(int(round(v))) if v else ''


def gbp(v):
    return f'{"-" if v < 0 else ""}£{abs(v):,.2f}'
