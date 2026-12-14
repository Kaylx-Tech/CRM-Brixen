"""Accountancy › File the Company Tax Return (CT600) with HMRC through Corporation Tax online.

For a small UK company with one trade (or a dormant one): the team enters the accounts (or copies them from the
Companies House filing) and a short tax computation; this module works out the Corporation Tax, builds

  * the CT600 return (HMRC CT schema v1.994, namespace http://www.govtalk.gov.uk/taxation/CT/5),
  * the accounts as iXBRL (services/ch_accounts_filing.build_ixbrl, FRC 2025 taxonomy, with the legal form and
    principal activity HMRC's joint filing checks want),
  * the tax computation as iXBRL (HMRC CT computational taxonomy 2024, ct-comp-2024.xsd),

puts both documents in the return, seals it with the IRmark and sends it to the HMRC Transaction Engine (Document
Submission Protocol 2.0): submit, then poll until HMRC answers, then delete the answer from the engine.

  compute(data)            the tax computation (adjusted profit, capital allowances, losses, tax by financial year,
                           marginal relief, tax payable)
  check(data)              plain-English problems that stop a filing
  build_ct600(data)        the IRenvelope (str); build_computations(data) the computation iXBRL (str)
  submit(company_id, ...)  builds, seals, sends and records one return
  status(submission_id)    polls HMRC; an accepted live return is recorded against the company

Out of scope (the screen says so): groups and group relief, more than one trade, property or investment income,
chargeable gains, close-company loans (CT600A), R&D and creative reliefs, Northern Ireland rates, ring fence trades,
accounting periods that start before 1 April 2023 or are longer than 12 months, amended returns.

Sources: HMRC CT600 RIM artefacts v1.994 (schema, specification and business rules), Transaction Engine Document
Submission Protocol 2.0, IRmark generation guide for Gateway Protocol services, HMRC Prescription of Computations
(November 2025), Taxonomies accepted by HMRC, Joint filing common validation checks v4.4a.
"""
import base64
import datetime
import hashlib
import html
import json
import re
import time
import urllib.request
from decimal import ROUND_DOWN, ROUND_HALF_UP, Decimal

from db import execute_db, query_db
from services import ch_accounts_filing as chf

LIVE_URL = 'https://transaction-engine.tax.service.gov.uk/submission'
TEST_URL = 'https://test-transaction-engine.tax.service.gov.uk/submission'
GOVTALK_CLASS = 'HMRC-CT-CT600'
CT_NS = 'http://www.govtalk.gov.uk/taxation/CT/5'
COMP_NS = 'http://www.hmrc.gov.uk/schemas/ct/comp/2024-01-01'
COMP_ENTRY_POINT = 'http://www.hmrc.gov.uk/schemas/ct/comp/2024-01-01/ct-comp-2024.xsd'
UTR_SCHEME = 'http://www.hmrc.gov.uk/UTR/CT'
FINAL = ('ACCEPT', 'REJECT')

# Corporation Tax from 1 April 2023: small profits rate up to the lower limit, main rate above the upper limit,
# marginal relief between (CTA 2010 Part 3A). Limits are for a 12-month period with no associated companies.
SMALL_RATE = Decimal('19')
MAIN_RATE = Decimal('25')
LOWER_LIMIT = Decimal('50000')
UPPER_LIMIT = Decimal('250000')
MR_FRACTION = Decimal('3') / Decimal('200')
FIRST_FY = 2023

# The computation, in the order HMRC prescribes (Prescription of Computations, Part 1-3); costs are positive amounts
ADD_BACKS = (
    ('depreciation', 'Depreciation', 'AdjustmentsDepreciation'),
    ('entertaining', 'Entertaining', 'AdjustmentsEntertaining'),
    ('other_additions', 'Other disallowable expenditure', 'AdjustmentsOtherAdditions'),
)
DEDUCTIONS = (
    ('income_not_taxable', 'Income not taxable as trading income', 'AdjustmentsOtherIncomeNotTaxable'),
    ('other_deductions', 'Other allowable deductions', 'AdjustmentsOtherDeductions'),
)
EXPORT_CHOICES = ('goods', 'services', 'both', 'neither')
COMP_FIELDS = ('profit_before_tax', 'turnover', 'capital_allowances', 'losses_brought_forward',
               'associated_companies', 'tax_already_paid') + tuple(k for k, _l, _t in ADD_BACKS + DEDUCTIONS)

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS hmrc_ct_submissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL,
    period_start DATE,
    period_end DATE,
    kind TEXT NOT NULL DEFAULT 'trading',
    utr TEXT,
    data_json TEXT NOT NULL DEFAULT '{}',
    irmark TEXT,
    tax_payable TEXT,
    transaction_id TEXT,
    correlation_id TEXT,
    response_endpoint TEXT,
    poll_interval INTEGER,
    gateway_test INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'SENDING',
    message TEXT,
    errors_json TEXT NOT NULL DEFAULT '[]',
    created_by INTEGER,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    checked_at TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_hmrc_ct_submissions_company ON hmrc_ct_submissions(company_id, id DESC);
"""


def ensure_schema():
    from db import get_db
    get_db().executescript(SCHEMA_SQL)


# ── settings ───────────────────────────────────────────────────────────────────────────────────────────────────────

def _credentials():
    return {
        'user_id': chf._setting('hmrc_ct_user_id'),
        'password': chf._setting('hmrc_ct_password'),
        'vendor_id': chf._setting('hmrc_ct_vendor_id'),
        'product': chf._setting('hmrc_ct_product'),
        'version': chf._setting('hmrc_ct_version') or '1.0',
        'sender': chf._setting('hmrc_ct_sender') or 'Agent',
        'email': chf._setting('hmrc_ct_email'),
        'live': chf._setting('hmrc_ct_live') == '1',
    }


def settings():
    """What the screen may show: never the Government Gateway password."""
    c = _credentials()
    return {
        'user_id': c['user_id'],
        'has_password': bool(c['password']),
        'vendor_id': c['vendor_id'],
        'product': c['product'],
        'version': c['version'],
        'sender': c['sender'],
        'email': c['email'],
        'live': c['live'],
        'ready': bool(c['user_id'] and c['password'] and c['vendor_id'] and c['product']),
    }


def save_settings(data):
    data = data if isinstance(data, dict) else {}
    user_id = re.sub(r'\s+', '', str(data.get('user_id') or ''))[:40]
    vendor = re.sub(r'\s+', '', str(data.get('vendor_id') or ''))
    if vendor and not re.fullmatch(r'\d{4}', vendor):
        return None, 'The vendor ID is the 4-digit number HMRC gave your software.'
    product = re.sub(r'\s+', ' ', str(data.get('product') or '')).strip()[:60]
    version = re.sub(r'\s+', '', str(data.get('version') or ''))[:20] or '1.0'
    sender = 'Company' if str(data.get('sender') or '') == 'Company' else 'Agent'
    email = str(data.get('email') or '').strip()[:200]
    if email:
        from utils.validation import email_problem
        if email_problem(email):
            return None, email_problem(email)
    chf._set('hmrc_ct_user_id', user_id)
    chf._set('hmrc_ct_vendor_id', vendor)
    chf._set('hmrc_ct_product', product)
    chf._set('hmrc_ct_version', version)
    chf._set('hmrc_ct_sender', sender)
    chf._set('hmrc_ct_email', email)
    chf._set('hmrc_ct_live', '1' if data.get('live') else '0')
    password = str(data.get('password') or '')
    if password.strip():
        chf._set('hmrc_ct_password', password.strip()[:100])
    elif data.get('clear_password'):
        chf._set('hmrc_ct_password', '')
    return settings(), None


# ── the return data ────────────────────────────────────────────────────────────────────────────────────────────────

def _d(value):
    return chf._date(value)


def _fy(day):
    """The financial year a day falls in (FY2024 runs from 1 April 2024 to 31 March 2025)."""
    return day.year if day >= datetime.date(day.year, 4, 1) else day.year - 1


def _accounts_data(data):
    """The accounts part of the form in the shape ch_accounts_filing expects."""
    acc = data.get('accounts') if isinstance(data.get('accounts'), dict) else {}
    dormant = str(data.get('kind') or '') == 'dormant'
    out = dict(acc)
    out.update({
        'kind': 'dormant' if dormant else 'micro',
        'company_name': data.get('company_name'),
        'company_number': data.get('company_number'),
        # accounts for more than 12 months (or from before the business started) go with each return they cover
        'period_start': data.get('accounts_start') or data.get('period_start'),
        'period_end': data.get('accounts_end') or data.get('period_end'),
        'include_pl': not dormant,
        'never_traded': bool(data.get('never_traded')),
    })
    return out


def normalise(data):
    data = data if isinstance(data, dict) else {}
    comp = data.get('comp') if isinstance(data.get('comp'), dict) else {}
    acc = chf.normalise(_accounts_data(data))
    out = {
        'kind': 'dormant' if str(data.get('kind') or '') == 'dormant' else 'trading',
        'company_name': re.sub(r'\s+', ' ', str(data.get('company_name') or '')).strip(),
        'company_number': re.sub(r'\s+', '', str(data.get('company_number') or '')).upper(),
        'utr': re.sub(r'\D', '', str(data.get('utr') or '')),
        'period_start': str(data.get('period_start') or '')[:10],
        'period_end': str(data.get('period_end') or '')[:10],
        'principal_activity': re.sub(r'\s+', ' ', str(data.get('principal_activity') or '')).strip()[:300],
        'declarant_name': re.sub(r'\s+', ' ', str(data.get('declarant_name') or '')).strip(),
        'declarant_status': re.sub(r'\s+', ' ', str(data.get('declarant_status') or '')).strip(),
        # boxes 616-618: did the company sell goods or services to anyone outside the UK (optional)
        'exports': str(data.get('exports') or '') if str(data.get('exports') or '') in EXPORT_CHOICES else '',
        # an overdrawn director's or shareholder's loan at the period end needs the CT600A pages (not built yet)
        'loan_to_participators': bool(data.get('loan_to_participators')),
        'accounts': acc,
        'accounts_start': acc['period_start'],
        'accounts_end': acc['period_end'],
        # the profit is spread by days from here to the end of the accounts (a new company: when it started business)
        'trade_start': str(data.get('trade_start') or '')[:10] or acc['period_start'],
        'multiple': bool(data.get('multiple')),
        'bad_numbers': [],
    }
    # starting points from the profit and loss account when the team has not typed them
    pl = acc['pl']
    defaults = {
        'profit_before_tax': pl['profit'] + pl['tax'],
        'turnover': pl['turnover'],
        'depreciation': pl['depreciation'],
    }
    for key in COMP_FIELDS:
        raw = comp.get(key)
        if str(raw if raw is not None else '').strip() == '' and key in defaults:
            out[key] = defaults[key]
            continue
        v = chf._num(raw)
        if v is None:
            out['bad_numbers'].append(key)
            v = 0
        out[key] = v
    return out


def _money(value):
    return Decimal(value).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)


def _share(d, amount):
    """The part of an amount for the whole accounts that falls in this return, by days (CTA 2010 s1172). Worked out
    from running totals, so the returns for one set of accounts always add up to the amount."""
    start, end = _d(d['period_start']), _d(d['period_end'])
    first, last = _d(d['trade_start']), _d(d['accounts_end'])
    if not (start and end and first and last) or (start <= first and end >= last) or not first <= start <= end <= last:
        return amount
    total = (last - first).days + 1

    def upto(days):
        return int((Decimal(amount) * days / total).quantize(Decimal('1'), rounding=ROUND_HALF_UP))

    return upto((end - first).days + 1) - upto((start - first).days)


def split(data):
    """The returns HMRC needs for one set of accounts. data: the form, with the period of the accounts as its period,
    trade_start (when a new company started business) and comp.capital_allowances_first (equipment bought in the first
    return's period). A return covers at most 12 months: longer accounts need two. A loss goes on to the next return,
    and tax already paid goes to the first return first."""
    data = dict(data) if isinstance(data, dict) else {}
    comp = dict(data.get('comp') or {})
    in_first = comp.pop('capital_allowances_first', None)
    data['comp'] = comp
    start, end = _d(data.get('period_start')), _d(data.get('period_end'))
    began = _d(data.get('trade_start'))
    if not start or not end or end < start:
        return [data]
    dormant = str(data.get('kind') or '') == 'dormant'
    first = began if began and start < began <= end and not dormant else start
    ends = []
    at = first
    while at <= end and len(ends) < 2:
        stop = min(_twelve_months_on(at), end)
        ends.append((at, stop))
        at = stop + datetime.timedelta(days=1)
    if len(ends) == 1 and first == start:
        data.pop('trade_start', None)
        return [data]
    out = []
    losses, paid = comp.get('losses_brought_forward'), max(chf._num(comp.get('tax_already_paid')) or 0, 0)
    equipment = max(chf._num(comp.get('capital_allowances')) or 0, 0)
    early = min(max(chf._num(in_first) or 0, 0), equipment) if len(ends) > 1 else equipment
    for i, (a, b) in enumerate(ends):
        one = dict(data, period_start=a.isoformat(), period_end=b.isoformat(), accounts_start=start.isoformat(),
                   accounts_end=end.isoformat(), trade_start=first.isoformat(), multiple=len(ends) > 1)
        one['comp'] = dict(comp, losses_brought_forward=losses, tax_already_paid=0,
                           capital_allowances=early if i == 0 else equipment - early)
        r = compute(one)
        # the last return takes whatever is left, so nothing paid is lost (more than the tax shows as overpaid)
        here = paid if i == len(ends) - 1 else min(paid, int(r['tax_payable'].to_integral_value(rounding=ROUND_DOWN)))
        one['comp']['tax_already_paid'] = here
        paid -= here
        losses = r['losses_carried_forward']
        out.append(one)
    return out


def compute(data):
    """The tax computation as a dict of whole-pound and pound-and-pence amounts."""
    d = data if isinstance(data, dict) and 'bad_numbers' in data and 'utr' in data else normalise(data)
    start, end = _d(d['period_start']), _d(d['period_end'])
    r = {'dormant': d['kind'] == 'dormant'}
    if r['dormant']:
        for k in ('adjusted', 'after_ca', 'trading_profit', 'loss_arising', 'losses_used', 'net_trading',
                  'chargeable', 'losses_carried_forward'):
            r[k] = 0
        r['losses_carried_forward'] = max(d['losses_brought_forward'], 0)
        r['add_backs'] = r['deductions'] = 0
    else:
        r['add_backs'] = sum(max(d[k], 0) for k, _l, _t in ADD_BACKS)
        r['deductions'] = sum(max(d[k], 0) for k, _l, _t in DEDUCTIONS)
        r['adjusted_whole'] = d['profit_before_tax'] + r['add_backs'] - r['deductions']
        r['adjusted'] = _share(d, r['adjusted_whole'])
        r['turnover'] = _share(d, max(d['turnover'], 0))
        r['after_ca'] = r['adjusted'] - max(d['capital_allowances'], 0)
        r['trading_profit'] = max(r['after_ca'], 0)
        r['loss_arising'] = max(-r['after_ca'], 0)
        r['losses_used'] = min(max(d['losses_brought_forward'], 0), r['trading_profit'])
        r['net_trading'] = r['trading_profit'] - r['losses_used']
        r['chargeable'] = r['net_trading']
        r['losses_carried_forward'] = max(d['losses_brought_forward'], 0) - r['losses_used'] + r['loss_arising']
    r['years'] = []
    if start and end and end >= start:
        total_days = (end - start).days + 1
        fy1 = _fy(start)
        split = datetime.date(fy1 + 1, 3, 31)
        days1 = (min(end, split) - start).days + 1
        portions = [(fy1, days1)]
        if end > split:
            portions.append((fy1 + 1, total_days - days1))
        profit_left = r['chargeable']
        associates = max(d['associated_companies'], 0)
        for i, (fy, days) in enumerate(portions):
            if i == len(portions) - 1:
                profit = profit_left
            else:
                profit = int((Decimal(r['chargeable']) * days / total_days).quantize(Decimal('1'), rounding=ROUND_HALF_UP))
            profit_left -= profit
            # the limits are for 12 months: a full year with a 29 February is 366 days and still gets them once
            share = Decimal(days) / Decimal(max(total_days, 365) if total_days <= 366 else 365) / Decimal(associates + 1)
            lower, upper = LOWER_LIMIT * share, UPPER_LIMIT * share
            small = profit <= lower
            rate = SMALL_RATE if small else MAIN_RATE
            relief = Decimal(0)
            if not small and profit < upper:
                relief = MR_FRACTION * (upper - Decimal(profit))
            r['years'].append({
                'fy': fy, 'days': days, 'profit': profit, 'rate': rate,
                'tax': _money(Decimal(profit) * rate / 100), 'marginal_relief': relief,
                'lower_limit': int(lower.quantize(Decimal('1'), rounding=ROUND_HALF_UP)),
                'upper_limit': int(upper.quantize(Decimal('1'), rounding=ROUND_HALF_UP)),
            })
    r['corporation_tax'] = sum((y['tax'] for y in r['years']), Decimal('0.00'))
    r['marginal_relief'] = _money(sum((y['marginal_relief'] for y in r['years']), Decimal(0)))
    r['small_or_marginal'] = any(y['rate'] == SMALL_RATE or y['marginal_relief'] > 0 for y in r['years'])
    r['net_tax'] = r['corporation_tax'] - r['marginal_relief']
    r['tax_payable'] = r['net_tax']
    paid = _money(max(d['tax_already_paid'], 0))
    r['tax_already_paid'] = paid
    r['outstanding'] = r['tax_payable'] - paid if r['tax_payable'] >= paid else Decimal('0.00')
    r['overpaid'] = paid - r['tax_payable'] if paid > r['tax_payable'] else Decimal('0.00')
    return r


def _twelve_months_on(start):
    """The last day of a 12-month accounting period that starts on start."""
    try:
        anniversary = start.replace(year=start.year + 1)
    except ValueError:  # 29 February
        anniversary = datetime.date(start.year + 1, 3, 1)
    return anniversary - datetime.timedelta(days=1)


def check(data):
    """Problems that stop the return, in plain English (empty when it can go)."""
    d = normalise(data)
    problems = []
    if len(d['company_name']) < 2:
        problems.append('Enter the company name as it is at Companies House.')
    if not chf.company_number_parts(d['company_number']):
        problems.append('Enter a valid company number (8 digits, or SC/NI followed by 6 digits).')
    if not re.fullmatch(r'\d{10}', d['utr']):
        problems.append("Enter the company's 10-digit Unique Taxpayer Reference (UTR).")
    start, end = _d(d['period_start']), _d(d['period_end'])
    today = datetime.date.today()
    if not start or not end or end < start:
        problems.append('Enter the start and end of the accounting period (the end must be after the start).')
    else:
        if end > _twelve_months_on(start):
            problems.append('A Company Tax Return covers at most 12 months. For longer accounts use "Year-end filing '
                            '(guided)", which makes the two returns HMRC needs.')
        acc_start, acc_end = _d(d['accounts_start']), _d(d['accounts_end'])
        if acc_start and acc_end and not (acc_start <= start and end <= acc_end):
            problems.append('The return must fall inside the period of the accounts.')
        if start < datetime.date(FIRST_FY, 4, 1):
            problems.append('This screen only files periods that start on or after 1 April 2023.')
        if end >= today:
            problems.append('The accounting period must have ended before the return is filed.')
    if len(d['declarant_name']) < 2:
        problems.append('Enter the name of the person making the declaration.')
    if len(d['declarant_status']) < 2:
        problems.append('Enter their status (for example Director, or Agent).')
    if d['loan_to_participators']:
        problems.append("A director or shareholder owed the company money at the end of the period (an overdrawn "
                        "director's loan, or another loan to a participator). That needs the CT600A pages and may mean "
                        "s455 tax, which this screen cannot file yet: file this return another way, or clear the loan "
                        "question if the loan was not overdrawn.")
    if d['bad_numbers']:
        problems.append('Some amounts in the tax computation are not numbers. Use whole pounds, for example 1250.')
    for label, key in (('Capital allowances', 'capital_allowances'), ('Losses brought forward', 'losses_brought_forward'),
                       ('Associated companies', 'associated_companies'), ('Tax already paid', 'tax_already_paid'),
                       ('Turnover', 'turnover')):
        if d[key] < 0:
            problems.append(f'{label} cannot be negative.')
    acc_data = _accounts_data(data if isinstance(data, dict) else {})
    for p in chf.check(acc_data, need_auth=False):
        problems.append('Accounts: ' + p)
    if d['kind'] == 'trading' and not d['principal_activity']:
        problems.append("Describe the company's principal activity (for example: Software consultancy).")
    if d['kind'] == 'dormant' and (d['profit_before_tax'] or d['accounts']['pl']['turnover']):
        problems.append('A dormant company has no turnover or profit. Choose Trading instead.')
    return problems


# ── XML helpers (the CT600 body is written already in canonical form, which the IRmark needs) ────────────────────

def _t(value):
    """Escape character data the way XML canonicalisation writes it."""
    return str(value if value is not None else '').replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;') \
        .replace('\r', '&#xD;')


def _a(value):
    """Escape an attribute value the way XML canonicalisation writes it."""
    return (str(value if value is not None else '').replace('&', '&amp;').replace('<', '&lt;').replace('"', '&quot;')
            .replace('\t', '&#x9;').replace('\n', '&#xA;').replace('\r', '&#xD;'))


def _el(name, content):
    return f'<{name}>{content}</{name}>'


def _pounds(value):
    return f'{int(value)}.00'


def _pence(value):
    return f'{_money(value):.2f}'


def _clean_name(value, length):
    """Free text for the CT600: the schema refuses £ $ # ~ and the euro sign."""
    return re.sub(r'[£$#~€]', '', str(value or ''))[:length].strip()


# ── the tax computation (iXBRL) ────────────────────────────────────────────────────────────────────────────────────

def build_computations(data):
    d = normalise(data)
    r = compute(d)
    start, end = d['period_start'], d['period_end']
    product = _credentials()['product'] or 'Accountancy software'

    def context(cid, period, members):
        seg = ''.join(f'<xbrldi:explicitMember dimension="ct-comp:{dim}">ct-comp:{mem}</xbrldi:explicitMember>'
                      for dim, mem in members)
        per = (f'<xbrli:instant>{period}</xbrli:instant>' if isinstance(period, str)
               else f'<xbrli:startDate>{period[0]}</xbrli:startDate><xbrli:endDate>{period[1]}</xbrli:endDate>')
        return (f'<xbrli:context id="{cid}"><xbrli:entity><xbrli:identifier scheme="{UTR_SCHEME}">{d["utr"]}'
                f'</xbrli:identifier><xbrli:segment>{seg}</xbrli:segment></xbrli:entity>'
                f'<xbrli:period>{per}</xbrli:period></xbrli:context>')

    # the accounts can cover longer than this return: their figures carry the accounts' own dates
    long_accounts = (d['trade_start'], d['accounts_end']) != (start, end) and not r['dormant']
    whole = 'accounts' if long_accounts else 'trade'
    contexts = (
        context('company_info', end, [('BusinessTypeDimension', 'Company')]) +
        context('company', (start, end), [('BusinessTypeDimension', 'Company')]) +
        context('trade', (start, end), [('BusinessTypeDimension', 'Trade'), ('LossReformDimension', 'Post-lossReform'),
                                        ('TerritoryDimension', 'UK')]) +
        (context('accounts', (d['trade_start'], d['accounts_end']),
                 [('BusinessTypeDimension', 'Trade'), ('LossReformDimension', 'Post-lossReform'),
                  ('TerritoryDimension', 'UK')]) if long_accounts else '')
    )
    units = ('<xbrli:unit id="GBP"><xbrli:measure>iso4217:GBP</xbrli:measure></xbrli:unit>'
             '<xbrli:unit id="pure"><xbrli:measure>xbrli:pure</xbrli:measure></xbrli:unit>')

    def text(name, ctx, value):
        return f'<ix:nonNumeric name="ct-comp:{name}" contextRef="{ctx}">{_t(value)}</ix:nonNumeric>'

    def money(name, ctx, value, decimals=0):
        value = Decimal(value)
        shown = f'{abs(value):,.{decimals}f}'
        sign = ' sign="-"' if value < 0 else ''
        tag = (f'<ix:nonFraction name="ct-comp:{name}" contextRef="{ctx}" unitRef="GBP" decimals="{decimals}" '
               f'format="ixt:num-dot-decimal"{sign}>{shown}</ix:nonFraction>')
        return f'({tag})' if value < 0 else tag

    def row(label, cell, klass=''):
        return f'<tr{klass}><td>{_t(label)}</td><td class="num">{cell}</td></tr>'

    hidden = [text('NameOfProductionSoftware', 'company_info', product)]
    body = []
    body.append(f'<h1>{text("CompanyName", "company_info", d["company_name"])}</h1>')
    body.append(f'<p>Unique Taxpayer Reference: {text("TaxReference", "company_info", d["utr"])}</p>')
    body.append('<p>Corporation Tax computation for the period from '
                f'{text("StartOfPeriodCoveredByReturn", "company_info", start)} to '
                f'{text("EndOfPeriodCoveredByReturn", "company_info", end)}</p>')
    if r['dormant']:
        body.append('<p>The company was dormant throughout the period: it had no income, no expenditure and no '
                    'profits chargeable to Corporation Tax.</p>')
    else:
        trade = [row('Profit/(loss) before tax per statutory accounts',
                     money('ProfitLossPerAccounts', whole, d['profit_before_tax']))]
        if r['add_backs']:
            trade.append('<tr class="head"><td colspan="2">Accounting disallowable expenditure added back</td></tr>')
            for key, label, tag in ADD_BACKS:
                if d[key] > 0:
                    trade.append(row(label, money(tag, whole, d[key])))
        if r['deductions']:
            trade.append('<tr class="head"><td colspan="2">Accounting non-taxable income deducted</td></tr>')
            for key, label, tag in DEDUCTIONS:
                if d[key] > 0:
                    trade.append(row(label, money(tag, whole, -d[key])))
        if long_accounts:
            days = (_d(end) - _d(start)).days + 1
            total = (_d(d['accounts_end']) - _d(d['trade_start'])).days + 1
            amount = r['adjusted_whole']
            trade.append(row(f'Adjusted result for the accounts, {chf._long_date(d["trade_start"])} to '
                             f'{chf._long_date(d["accounts_end"])} ({total} days)',
                             f'({-amount:,})' if amount < 0 else f'{amount:,}'))
            trade.append(f'<tr class="head"><td colspan="2">Time apportioned to this return: {days} of {total} days'
                         '</td></tr>')
        if r['adjusted'] >= 0:
            trade.append(row('Adjusted profit', money('AdjustedProfitForThePeriod', 'trade', r['adjusted']), ' class="total"'))
        else:
            trade.append(row('Adjusted loss', money('AdjustedLossOfPeriod', 'trade', -r['adjusted']), ' class="total"'))
        if d['capital_allowances'] > 0:
            trade.append(row('Capital allowances', money('TotalCapitalAllowances', 'trade', -d['capital_allowances'])))
        body.append('<h2>Trading income</h2><table><tbody>' + ''.join(trade) + '</tbody></table>')
        tax = [row('Trading profits', money('AdjustedTradingProfitOfThisPeriod', 'company', r['trading_profit']))]
        if r['losses_used']:
            tax.append(row('Trading losses brought forward set against trading profits',
                           money('TradingLossesBroughtForwardSetAgainstTradingProfits', 'company', -r['losses_used'])))
        tax.append(row('Net trading profits', money('NetTradingProfits', 'company', r['net_trading'])))
        tax.append(row('Profits before other deductions and reliefs',
                       money('ProfitsBeforeOtherDeductionsAndReliefs', 'company', r['chargeable'])))
        tax.append(row('Profits chargeable to Corporation Tax',
                       money('TotalProfitsChargeableToCorporationTax', 'company', r['chargeable']), ' class="total"'))
        body.append('<h2>Profits chargeable to Corporation Tax</h2><table><tbody>' + ''.join(tax) + '</tbody></table>')
        if r['loss_arising']:
            body.append(f'<p>Trading loss of this period carried forward: £{r["loss_arising"]:,}.</p>')
    calc = []
    if d['associated_companies'] or r['years']:
        calc.append(row('Number of associated companies in this period',
                        f'<ix:nonFraction name="ct-comp:NumberOfAssociatedCompaniesInThisPeriod" contextRef="company" '
                        f'unitRef="pure" decimals="0" format="ixt:num-dot-decimal">{max(d["associated_companies"], 0)}'
                        f'</ix:nonFraction>'))
    for i, y in enumerate(r['years'][:2]):
        n = f'FY{i + 1}'
        calc.append(f'<tr class="head"><td colspan="2">Financial year {y["fy"]} ({y["days"]} days)</td></tr>')
        calc.append(row('Profit chargeable', money(f'{n}AmountOfProfitChargeableAtFirstRate', 'company', y['profit'])))
        calc.append(row('Rate of tax (%)',
                        f'<ix:nonFraction name="ct-comp:{n}FirstRateOfTax" contextRef="company" unitRef="pure" '
                        f'decimals="2" scale="-2" format="ixt:num-dot-decimal">{y["rate"]:.2f}</ix:nonFraction>'))
        calc.append(row('Tax', money(f'{n}TaxAtFirstRate', 'company', y['tax'], 2)))
        if y['marginal_relief'] > 0:
            calc.append(row(f'Marginal relief: 3/200 x (£{y["upper_limit"]:,} - £{y["profit"]:,})',
                            f'({_money(y["marginal_relief"]):,.2f})'))
    calc.append(row('Corporation Tax', money('CorporationTaxChargeable', 'company', r['corporation_tax'], 2)))
    if r['marginal_relief'] > 0:
        calc.append(row('Marginal relief',
                        money('MarginalRateReliefForRingFenceTradesPayable', 'company', -r['marginal_relief'], 2)))
    calc.append(row('Corporation Tax chargeable', money('CorporationTaxChargeablePayable', 'company', r['net_tax'], 2),
                    ' class="total"'))
    calc.append(row('Tax chargeable', money('TaxChargeable', 'company', r['tax_payable'], 2)))
    calc.append(row('Tax payable', money('TaxPayable', 'company', r['tax_payable'], 2), ' class="total"'))
    body.append('<h2>Corporation Tax</h2><table><tbody>' + ''.join(calc) + '</tbody></table>')

    css = ('body{font-family:Arial,Helvetica,sans-serif;font-size:11pt;color:#000;margin:0;padding:24px}'
           '.page{max-width:720px;margin:0 auto}h1{font-size:16pt;margin:0 0 4px}h2{font-size:13pt;margin:22px 0 6px}'
           'table{width:100%;border-collapse:collapse}td{padding:4px 6px}.num{text-align:right;white-space:nowrap}'
           'tr.total td{font-weight:bold;border-top:1px solid #000}tr.head td{font-style:italic;padding-top:10px}')
    xmlns = ('xmlns="http://www.w3.org/1999/xhtml" xmlns:ix="http://www.xbrl.org/2013/inlineXBRL" '
             'xmlns:ixt="http://www.xbrl.org/inlineXBRL/transformation/2020-02-12" '
             'xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:link="http://www.xbrl.org/2003/linkbase" '
             'xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:xbrldi="http://xbrl.org/2006/xbrldi" '
             f'xmlns:iso4217="http://www.xbrl.org/2003/iso4217" xmlns:ct-comp="{COMP_NS}"')
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        f'<html {xmlns} xml:lang="en"><head><meta http-equiv="Content-Type" content="text/html; charset=UTF-8"/>'
        f'<title>{_t(d["company_name"])} - Corporation Tax computation to {_t(end)}</title>'
        f'<style type="text/css">{css}</style></head>'
        '<body><div style="display:none"><ix:header>'
        f'<ix:hidden>{"".join(hidden)}</ix:hidden>'
        f'<ix:references><link:schemaRef xlink:type="simple" xlink:href="{COMP_ENTRY_POINT}"/></ix:references>'
        f'<ix:resources>{contexts}{units}</ix:resources></ix:header></div>'
        f'<div class="page">{"".join(body)}</div></body></html>'
    )


def build_accounts(data):
    d = normalise(data)
    return chf.build_ixbrl(_accounts_data(data), hmrc={'principal_activity': d['principal_activity']})


# ── the CT600 return ───────────────────────────────────────────────────────────────────────────────────────────────

def _filename(text):
    return re.sub(r'[^A-Za-z0-9._-]', '', text)[:60] or 'document.html'


def build_ct600(data, irmark='', sender='Agent', accounts_html=None, computations_html=None):
    """The IRenvelope, written in canonical XML form (no self-closing tags, no comments, no extra spaces)."""
    d = normalise(data)
    r = compute(d)
    number = (chf.company_number_parts(d['company_number']) or ('', '', d['company_number']))[2]
    accounts_html = accounts_html if accounts_html is not None else build_accounts(data)
    dormant = r['dormant']

    header = (
        '<IRheader>'
        f'<Keys><Key Type="UTR">{d["utr"]}</Key></Keys>'
        f'<PeriodEnd>{d["period_end"]}</PeriodEnd>'
        '<DefaultCurrency>GBP</DefaultCurrency>'
        f'<IRmark Type="generic">{irmark}</IRmark>'
        f'<Sender>{sender}</Sender>'
        '</IRheader>'
    )
    info = (
        '<CompanyInformation>'
        f'<CompanyName>{_t(_clean_name(d["company_name"], 160))}</CompanyName>'
        f'<RegistrationNumber>{_t(number)}</RegistrationNumber>'
        f'<Reference>{d["utr"]}</Reference>'
        '<CompanyType>0</CompanyType>'
        f'<PeriodCovered><From>{d["period_start"]}</From><To>{d["period_end"]}</To></PeriodCovered>'
        '</CompanyInformation>'
    )
    summary = '<ReturnInfoSummary>'
    if r['overpaid'] > 0:
        summary += '<ThisPeriod>yes</ThisPeriod>'
    if d['multiple']:
        summary += '<MultipleReturns>yes</MultipleReturns>'
    same = (d['accounts_start'], d['accounts_end']) == (d['period_start'], d['period_end'])
    summary += ('<Accounts><ThisPeriodAccounts>yes</ThisPeriodAccounts></Accounts>' if same
                else '<Accounts><DifferentPeriod>yes</DifferentPeriod></Accounts>')
    summary += ('<Computations><NoComputationsReason>Company dormant</NoComputationsReason></Computations>' if dormant
                else '<Computations><ThisPeriodComputations>yes</ThisPeriodComputations></Computations>')
    summary += '</ReturnInfoSummary>'
    turnover = '' if dormant else f'<Turnover><Total>{_pounds(r["turnover"])}</Total></Turnover>'

    calc = '<CompanyTaxCalculation><Income>'
    if r['trading_profit'] > 0:
        calc += '<Trading>' + _el('Profits', _pounds(r['trading_profit']))
        if r['losses_used']:
            calc += _el('LossesBroughtForward', _pounds(r['losses_used']))
        calc += _el('NetProfits', _pounds(r['net_trading'])) + '</Trading>'
    calc += '</Income>'
    if r['chargeable'] > 0:
        calc += _el('ProfitsBeforeOtherDeductions', _pounds(r['chargeable']))
        calc += '<ChargesAndReliefs>' + _el('ProfitsBeforeDonationsAndGroupRelief', _pounds(r['chargeable'])) + \
            '</ChargesAndReliefs>'
    calc += _el('ChargeableProfits', _pounds(r['chargeable']))
    if r['chargeable'] > 0 and r['years']:
        calc += '<CorporationTaxChargeable>'
        calc += '<AssociatedCompanies>' + _el('ThisPeriod', max(d['associated_companies'], 0))
        if r['small_or_marginal']:
            calc += '<StartingOrSmallCompaniesRate>yes</StartingOrSmallCompaniesRate>'
        calc += '</AssociatedCompanies>'
        for i, y in enumerate(r['years'][:2]):
            block = 'FinancialYearOne' if i == 0 else 'FinancialYearTwo'
            calc += (f'<{block}><Year>{y["fy"]}</Year><Details>'
                     f'<Profit>{_pounds(y["profit"])}</Profit><TaxRate>{y["rate"]:.2f}</TaxRate>'
                     f'<Tax>{_pence(y["tax"])}</Tax></Details></{block}>')
        calc += '</CorporationTaxChargeable>'
        calc += _el('CorporationTax', _pence(r['corporation_tax']))
        if r['marginal_relief'] > 0:
            calc += _el('MarginalReliefForRingFenceTrades', _pence(r['marginal_relief']))
    calc += _el('NetCorporationTaxChargeable', _pence(r['net_tax']))
    calc += '</CompanyTaxCalculation>'

    outstanding = (
        '<CalculationOfTaxOutstandingOrOverpaid>'
        + _el('NetCorporationTaxLiability', _pence(r['net_tax']))
        + _el('TaxChargeable', _pence(r['tax_payable']))
        + _el('TaxPayable', _pence(r['tax_payable']))
        + '</CalculationOfTaxOutstandingOrOverpaid>'
    )
    recon = '<TaxReconciliation>'
    if r['tax_already_paid'] > 0:
        recon += _el('TaxAlreadyPaid', _pence(r['tax_already_paid']))
    recon += ('<TaxOutstandingOrOverpaid>' + (_el('TaxOverpaid', _pence(r['overpaid'])) if r['overpaid'] > 0
                                              else _el('TaxOutstanding', _pence(r['outstanding'])))
              + '</TaxOutstandingOrOverpaid>')
    if d['exports']:
        recon += ('<ExporterInformation>'
                  + ('<GoodsExported>yes</GoodsExported>' if d['exports'] in ('goods', 'both') else '')
                  + ('<ServicesExported>yes</ServicesExported>' if d['exports'] in ('services', 'both') else '')
                  + ('<NeitherGoodsNorServicesExported>yes</NeitherGoodsNorServicesExported>'
                     if d['exports'] == 'neither' else '')
                  + '</ExporterInformation>')
    recon += '</TaxReconciliation>'
    losses = ''
    if r['loss_arising'] > 0:
        losses = ('<LossesDeficitsAndExcess><AmountArising><LossesOfTradesUK>'
                  f'<Arising>{_pounds(r["loss_arising"])}</Arising>'
                  '</LossesOfTradesUK></AmountArising></LossesDeficitsAndExcess>')
    declaration = (
        '<Declaration><AcceptDeclaration>yes</AcceptDeclaration>'
        f'<Name>{_t(_clean_name(d["declarant_name"], 56))}</Name>'
        f'<Status>{_t(_clean_name(d["declarant_status"], 56))}</Status></Declaration>'
    )
    files = '<AttachedFiles><XBRLsubmission>'
    utr_tail = d['utr'][-4:]
    if not dormant:
        comp = computations_html if computations_html is not None else build_computations(data)
        files += ('<Computation><Instance><EncodedInlineXBRLDocument '
                  f'Filename="{_a(_filename(f"computations-{utr_tail}-{d["period_end"]}.html"))}">'
                  f'{base64.b64encode(comp.encode("utf-8")).decode("ascii")}'
                  '</EncodedInlineXBRLDocument></Instance></Computation>')
    files += ('<Accounts><Instance><EncodedInlineXBRLDocument '
              f'Filename="{_a(_filename(f"accounts-{utr_tail}-{d["period_end"]}.html"))}">'
              f'{base64.b64encode(accounts_html.encode("utf-8")).decode("ascii")}'
              '</EncodedInlineXBRLDocument></Instance></Accounts>')
    files += '</XBRLsubmission></AttachedFiles>'

    return (
        f'<IRenvelope xmlns="{CT_NS}">{header}'
        f'<CompanyTaxReturn ReturnType="new">{info}{summary}{turnover}{calc}{outstanding}{recon}{losses}'
        f'{declaration}{files}</CompanyTaxReturn></IRenvelope>'
    )


# ── the Transaction Engine ─────────────────────────────────────────────────────────────────────────────────────────

ENVELOPE_NS = 'http://www.govtalk.gov.uk/CM/envelope'


def irmark(govtalk_xml):
    """The IRmark: the GovTalk Body with the envelope's namespace declarations, without the IRmark element,
    canonicalised (C14N 1.0), SHA-1, base64. The body here is already written in canonical form."""
    head = re.search(r'<GovTalkMessage\b([^>]*)>', govtalk_xml).group(1)
    ns = ''.join(' ' + m for m in sorted(re.findall(r'xmlns(?::\w+)?="[^"]*"', head)))
    body = re.search(r'<Body>.*</Body>', govtalk_xml, re.S).group(0)
    body = '<Body' + ns + '>' + body[len('<Body>'):]
    body = re.sub(r'<IRmark\b[^>]*>[^<]*</IRmark>', '', body)
    body = body.replace('\r\n', '\n').replace('\r', '\n')
    return base64.b64encode(hashlib.sha1(body.encode('utf-8')).digest()).decode('ascii')


def _govtalk(qualifier, function, body, creds=None, test=True, transaction_id='', correlation_id='', keys=''):
    sender = ''
    if creds is not None:
        email = f'<EmailAddress>{_t(creds["email"])}</EmailAddress>' if creds.get('email') else ''
        sender = ('<SenderDetails><IDAuthentication>'
                  f'<SenderID>{_t(creds["user_id"])}</SenderID>'
                  f'<Authentication><Method>clear</Method><Role>principal</Role><Value>{_t(creds["password"])}</Value>'
                  f'</Authentication></IDAuthentication>{email}</SenderDetails>')
    else:
        sender = '<SenderDetails></SenderDetails>'
    routing = ''
    if creds is not None and keys:
        routing = ('<TargetDetails><Organisation>HMRC</Organisation></TargetDetails>'
                   f'<ChannelRouting><Channel><URI>{_t(creds["vendor_id"])}</URI><Product>{_t(creds["product"])}</Product>'
                   f'<Version>{_t(creds["version"])}</Version></Channel></ChannelRouting>')
    return (
        '<?xml version="1.0" encoding="UTF-8"?>'
        f'<GovTalkMessage xmlns="{ENVELOPE_NS}"><EnvelopeVersion>2.0</EnvelopeVersion><Header><MessageDetails>'
        f'<Class>{GOVTALK_CLASS}</Class><Qualifier>{qualifier}</Qualifier><Function>{function}</Function>'
        f'<TransactionID>{transaction_id}</TransactionID><CorrelationID>{correlation_id}</CorrelationID>'
        f'<Transformation>XML</Transformation><GatewayTest>{1 if test else 0}</GatewayTest>'
        f'</MessageDetails>{sender}</Header>'
        f'<GovTalkDetails><Keys>{keys}</Keys>{routing}</GovTalkDetails>'
        f'<Body>{body}</Body></GovTalkMessage>'
    )


def submission_xml(data, creds, transaction_id, test):
    """The complete, sealed submission. Returns (xml, irmark)."""
    d = normalise(data)
    accounts = build_accounts(data)
    comps = None if d['kind'] == 'dormant' else build_computations(data)
    keys = f'<Key Type="UTR">{d["utr"]}</Key>'
    unsealed = build_ct600(data, '', creds['sender'], accounts, comps)
    xml = _govtalk('request', 'submit', unsealed, creds, test, transaction_id, '', keys)
    mark = irmark(xml)
    sealed = build_ct600(data, mark, creds['sender'], accounts, comps)
    return _govtalk('request', 'submit', sealed, creds, test, transaction_id, '', keys), mark


def _tag(xml, name):
    m = re.search(rf'<(?:\w+:)?{name}\b[^>]*>(.*?)</(?:\w+:)?{name}>', xml or '', re.S)
    return html.unescape(re.sub(r'<[^>]+>', ' ', m.group(1)).strip()) if m else ''


def parse_reply(xml):
    """{'qualifier', 'correlation_id', 'endpoint', 'poll_interval', 'errors': [...], 'messages': [...], 'irmark'}."""
    xml = xml or ''
    endpoint = re.search(r'<(?:\w+:)?ResponseEndPoint\b([^>]*)>([^<]*)<', xml)
    poll = re.search(r'PollInterval="(\d+)"', endpoint.group(1)) if endpoint else None
    header_errors = re.search(r'<(?:\w+:)?GovTalkErrors\b[^>]*>(.*?)</(?:\w+:)?GovTalkErrors>', xml, re.S)
    body = re.search(r'<(?:\w+:)?Body\b[^>]*>(.*)</(?:\w+:)?Body>', xml, re.S)
    body = body.group(1) if body else ''
    errors = []
    business = re.search(r'<(?:\w+:)?ErrorResponse\b.*?</(?:\w+:)?ErrorResponse>', body, re.S)
    if business:
        for block in re.findall(r'<(?:\w+:)?Error\b[^>]*>(.*?)</(?:\w+:)?Error>', business.group(0), re.S):
            errors.append({'code': _tag(block, 'Number'), 'type': _tag(block, 'Type'), 'text': _tag(block, 'Text'),
                           'location': _tag(block, 'Location')})
    if header_errors and not errors:
        for block in re.findall(r'<(?:\w+:)?Error\b[^>]*>(.*?)</(?:\w+:)?Error>', header_errors.group(1), re.S):
            errors.append({'code': _tag(block, 'Number'), 'type': _tag(block, 'Type'), 'text': _tag(block, 'Text'),
                           'location': _tag(block, 'Location')})
    messages = [html.unescape(re.sub(r'<[^>]+>', ' ', m).strip())
                for m in re.findall(r'<(?:\w+:)?Message\b[^>]*>(.*?)</(?:\w+:)?Message>', body, re.S)]
    return {
        'qualifier': _tag(xml, 'Qualifier').lower(),
        'correlation_id': _tag(xml, 'CorrelationID'),
        'endpoint': (endpoint.group(2).strip() if endpoint else ''),
        'poll_interval': int(poll.group(1)) if poll else None,
        'timestamp': _tag(xml, 'GatewayTimestamp'),
        'errors': errors,
        'messages': [m for m in messages if m],
        'irmark': _tag(body, 'DigestValue'),
    }


def _post(url, xml, timeout=60):
    req = urllib.request.Request(url, data=xml.encode('utf-8'), method='POST',
                                 headers={'Content-Type': 'text/xml; charset=utf-8'})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode('utf-8', errors='replace')


def _transaction_id():
    return format(int(time.time() * 1000), 'X')


def _safe_endpoint(url, test):
    """Poll only HMRC's own Transaction Engine, whatever the reply names."""
    base = TEST_URL if test else LIVE_URL
    host = re.match(r'https://[^/]+', base).group(0)
    return url if isinstance(url, str) and url.startswith(host + '/') else base


# ── submissions ────────────────────────────────────────────────────────────────────────────────────────────────────

def _row_out(row):
    row = dict(row)
    return {
        'id': row['id'],
        'company_id': row['company_id'],
        'period_start': row.get('period_start'),
        'period_end': row.get('period_end'),
        'kind': row.get('kind'),
        'utr': row.get('utr'),
        'irmark': row.get('irmark'),
        'tax_payable': row.get('tax_payable'),
        'test': bool(row.get('gateway_test')),
        'status': row.get('status'),
        'message': row.get('message'),
        'errors': json.loads(row.get('errors_json') or '[]'),
        'created_at': row.get('created_at'),
        'checked_at': row.get('checked_at'),
        'created_by_name': row.get('created_by_name'),
    }


def submissions(company_id):
    ensure_schema()
    rows = query_db("""
        SELECT s.*, u.full_name AS created_by_name FROM hmrc_ct_submissions s
        LEFT JOIN users u ON u.id = s.created_by WHERE s.company_id = ? ORDER BY s.id DESC LIMIT 20;
    """, (company_id,)) or []
    return [_row_out(r) for r in rows]


def _one(sid):
    row = query_db("""SELECT s.*, u.full_name AS created_by_name FROM hmrc_ct_submissions s
                      LEFT JOIN users u ON u.id = s.created_by WHERE s.id = ?;""", (sid,), one=True)
    return _row_out(row) if row else None


def _update(sid, status_value, message, errors=None, **cols):
    sets = ['status = ?', 'message = ?', 'errors_json = ?', 'updated_at = CURRENT_TIMESTAMP']
    args = [status_value, message, json.dumps(errors or [])]
    for k, v in cols.items():
        sets.append(f'{k} = ?')
        args.append(v)
    execute_db(f"UPDATE hmrc_ct_submissions SET {', '.join(sets)} WHERE id = ?;", tuple(args) + (sid,))


def prefill(company_id):
    """Starting values: the company record, the last return sent, else the last Companies House filing's accounts."""
    ensure_schema()
    chf.ensure_schema()
    company = query_db("SELECT id, name, company_number, utr_number, director FROM companies WHERE id = ?;",
                       (company_id,), one=True)
    if not company:
        return None
    company = dict(company)
    director = str(company.get('director') or '').split(',')[0].strip()
    out = {
        'company_name': company.get('name') or '',
        'company_number': company.get('company_number') or '',
        'utr': re.sub(r'\D', '', str(company.get('utr_number') or '')),
        'kind': 'trading',
        'declarant_name': director,
        'declarant_status': 'Director' if director else '',
        'accounts': {'director': director},
        'comp': {},
    }
    last = query_db("SELECT data_json FROM hmrc_ct_submissions WHERE company_id = ? ORDER BY id DESC LIMIT 1;",
                    (company_id,), one=True)
    if last:
        try:
            saved = json.loads(last['data_json'] or '{}')
            if saved.get('accounts_start'):
                # one of two returns for long accounts: this screen starts from the accounts again
                for key in ('kind', 'principal_activity', 'declarant_name', 'declarant_status', 'exports'):
                    if key in saved:
                        out[key] = saved[key]
                raise ValueError
            for key in ('kind', 'period_start', 'period_end', 'principal_activity', 'declarant_name',
                        'declarant_status', 'accounts', 'comp', 'never_traded', 'exports'):
                if key in saved:
                    out[key] = saved[key]
            return out
        except ValueError:
            pass
    ch = companies_house_accounts(company_id)
    if ch:
        out.update({k: v for k, v in ch.items() if k in ('period_start', 'period_end', 'kind', 'never_traded')})
        out['accounts'] = ch['accounts']
    return out


def companies_house_accounts(company_id, period_end=None):
    """The accounts from the last Companies House filing (for the 'copy from Companies House filing' button)."""
    chf.ensure_schema()
    sql = "SELECT data_json FROM ch_accounts_submissions WHERE company_id = ?"
    args = [company_id]
    if period_end:
        sql += " AND period_end = ?"
        args.append(period_end)
    row = query_db(sql + " ORDER BY id DESC LIMIT 1;", tuple(args), one=True)
    if not row:
        return None
    try:
        saved = json.loads(row['data_json'] or '{}')
    except ValueError:
        return None
    accounts = {k: saved[k] for k in ('current', 'prior', 'pl', 'pl_prior', 'prior_start', 'prior_end', 'approval_date',
                                      'director', 'employees', 'prior_employees') if k in saved}
    return {
        'kind': 'dormant' if saved.get('kind') == 'dormant' else 'trading',
        'never_traded': bool(saved.get('never_traded')),
        'period_start': saved.get('period_start'),
        'period_end': saved.get('period_end'),
        'accounts': accounts,
    }


def summary(data):
    """compute() in JSON-friendly form for the screen."""
    r = compute(normalise(data))
    out = {}
    for k, v in r.items():
        if isinstance(v, Decimal):
            out[k] = f'{v:.2f}'
        elif k == 'years':
            out[k] = [{kk: (f'{vv:.2f}' if isinstance(vv, Decimal) else vv) for kk, vv in y.items()} for y in v]
        else:
            out[k] = v
    return out


def submit(company_id, data, user=None):
    """Build, seal, send and record one return. Returns (submission, None) or (None, problems list)."""
    ensure_schema()
    company = query_db("SELECT id, utr_number FROM companies WHERE id = ?;", (company_id,), one=True)
    if not company:
        return None, ['Company not found.']
    creds = _credentials()
    if not (creds['user_id'] and creds['password'] and creds['vendor_id'] and creds['product']):
        return None, ['Add the Government Gateway user ID and password, the vendor ID and the product name in the '
                      'HMRC filing settings first.']
    problems = check(data)
    if problems:
        return None, problems
    d = normalise(data)
    r = compute(d)
    test = not creds['live']
    sent = None if test else chf.live_filing('hmrc_ct_submissions', company_id, d['period_end'])
    if sent:
        return None, [f"The tax return to {chf._long_date(d['period_end'])} was already sent to HMRC "
                      f"({'accepted' if sent['status'] == 'ACCEPT' else 'waiting for their answer'}). "
                      'It cannot be sent twice.']
    tid = _transaction_id()
    xml, mark = submission_xml(data, creds, tid, test)
    sid = execute_db("""
        INSERT INTO hmrc_ct_submissions (company_id, period_start, period_end, kind, utr, data_json, irmark, tax_payable,
                                         transaction_id, gateway_test, status, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SENDING', ?);
    """, (company_id, d['period_start'], d['period_end'], d['kind'], d['utr'], json.dumps(data or {}), mark,
          f"{r['tax_payable']:.2f}", tid, 1 if test else 0, (user or {}).get('id')))
    if not str(company.get('utr_number') or '').strip():
        execute_db("UPDATE companies SET utr_number = ? WHERE id = ?;", (d['utr'], company_id))
    try:
        reply = parse_reply(_post(TEST_URL if test else LIVE_URL, xml))
    except Exception as exc:
        _update(sid, 'ERROR', chf.send_problem(exc, 'HMRC'))
        return _one(sid), None
    _apply_reply(sid, reply, test, user)
    if user:
        from services.smart_intake import log_activity
        log_activity(user, 'CT600_SENT_TO_HMRC', 'companies', company_id,
                     f"Company Tax Return to {d['period_end']} sent to HMRC ({'test' if test else 'live'}), "
                     f"IRmark {mark}")
    return _one(sid), None


def _apply_reply(sid, reply, test, user=None):
    """Record what the Transaction Engine said; finish (delete) the conversation once HMRC has answered."""
    q = reply['qualifier']
    note = ' (Test service: nothing was filed.)' if test else ''
    cols = {'checked_at': datetime.datetime.utcnow().strftime('%Y-%m-%d %H:%M:%S')}
    if reply['correlation_id']:
        cols['correlation_id'] = reply['correlation_id']
    if reply['endpoint']:
        cols['response_endpoint'] = _safe_endpoint(reply['endpoint'], test)
    if reply['poll_interval']:
        cols['poll_interval'] = reply['poll_interval']
    if q == 'acknowledgement':
        _update(sid, 'PENDING', 'Received by HMRC. Waiting for their answer: use Check status in a minute.' + note,
                [], **cols)
        return
    if q == 'response':
        text = ' '.join(reply['messages'][:2])
        _update(sid, 'ACCEPT', ('Accepted by HMRC.' + note + (f' {text}' if text else '')).strip(), [], **cols)
        row = query_db("SELECT * FROM hmrc_ct_submissions WHERE id = ?;", (sid,), one=True)
        _delete(row)
        if not test:
            _mark_filed(dict(row), user)
        return
    errors = reply['errors'] or [{'code': '', 'type': 'fatal', 'text': 'HMRC returned an error without details.'}]
    business = any(str(e.get('type') or '').lower() == 'business' for e in errors) or q == 'error' and reply['correlation_id']
    _update(sid, 'REJECT' if business else 'ERROR',
            ('Rejected by HMRC. Fix the reasons below and send again.' if business
             else 'HMRC did not accept the submission. Nothing was filed.') + note,
            [{'code': e.get('code'), 'text': e.get('text'), 'location': e.get('location')} for e in errors], **cols)
    if reply['correlation_id']:
        _delete(query_db("SELECT * FROM hmrc_ct_submissions WHERE id = ?;", (sid,), one=True))


def _delete(row):
    """DELETE_REQUEST: tell the Transaction Engine we have the answer (it would keep it for 30-60 days otherwise)."""
    if not row or not row.get('correlation_id'):
        return
    test = bool(row.get('gateway_test'))
    xml = _govtalk('request', 'delete', '', None, test, '', row['correlation_id'])
    try:
        _post(_safe_endpoint(row.get('response_endpoint'), test), xml, timeout=30)
    except Exception:
        pass


def status(submission_id, user=None):
    """Poll HMRC for a return's answer. Returns (submission, error)."""
    ensure_schema()
    row = query_db("SELECT * FROM hmrc_ct_submissions WHERE id = ?;", (submission_id,), one=True)
    if not row:
        return None, 'Submission not found'
    row = dict(row)
    if row['status'] != 'PENDING' or not row.get('correlation_id'):
        return _one(submission_id), None
    test = bool(row['gateway_test'])
    xml = _govtalk('poll', 'submit', '', None, test, '', row['correlation_id'])
    try:
        reply = parse_reply(_post(_safe_endpoint(row.get('response_endpoint'), test), xml))
    except Exception as exc:
        return None, f'Could not reach HMRC: {exc}'
    _apply_reply(submission_id, reply, test, user)
    return _one(submission_id), None


def _mark_filed(row, user=None):
    """An accepted live return: noted on the company's activity log (HMRC tab reads the latest submission)."""
    try:
        from services.smart_intake import log_activity
        if user:
            log_activity(user, 'CT600_ACCEPTED_BY_HMRC', 'companies', row['company_id'],
                         f"Company Tax Return to {row['period_end']} accepted by HMRC, tax payable £{row.get('tax_payable')}")
    except Exception:
        pass


def latest_by_company():
    """{company_id: latest submission} for the HMRC tab."""
    ensure_schema()
    rows = query_db("""
        SELECT s.* FROM hmrc_ct_submissions s
        JOIN (SELECT company_id, MAX(id) AS id FROM hmrc_ct_submissions GROUP BY company_id) m ON m.id = s.id;
    """) or []
    return {r['company_id']: _row_out(r) for r in rows}


def _ask_companies_house(company_id):
    """Save the company's latest Companies House profile, so the year to file is the one it expects now. True when it
    answered; without an answer the dates saved before are used."""
    from services.ch_refresh import apply_profile
    from services.companies_house_service import fetch_company_profile
    row = query_db("SELECT company_number FROM companies WHERE id = ?;", (company_id,), one=True)
    number = str((row or {}).get('company_number') or '').strip().upper()
    if len(number) < 6 or number.startswith('REG-'):
        return False
    try:
        profile = fetch_company_profile(number)
        if not (profile.get('success') and profile.get('data')):
            return False
        apply_profile(company_id, profile['data'])
        return True
    except Exception as exc:
        print(f"[Year end] Companies House dates for {number}: {exc}")
        return False


def year_end_prefill(company_id):
    """Starting values for the guided year-end filing (Companies House accounts and the CT600 together): the company,
    the period to file (the next one Companies House expects, else the year after the last filing), last year's
    figures from the last filing for the period before, and whether both filing accounts are set up."""
    ensure_schema()
    chf.ensure_schema()
    _ask_companies_house(company_id)
    company = query_db("""
        SELECT id, name, company_number, utr_number, director, authentication_code, inc_date, accounts_period_start,
               accounts_made_up_to, accounts_last_made_up_to, accounts_next_due FROM companies WHERE id = ?;""", (company_id,), one=True)
    if not company:
        return None
    company = dict(company)

    def iso(v):
        return str(v or '')[:10] or None

    start, end = iso(company.get('accounts_period_start')), iso(company.get('accounts_made_up_to'))
    from_record = bool(start and end)  # the year Companies House expects next
    ch_settings, ct_settings = chf.settings(), settings()
    # once filing is live, earlier test filings (often with made-up figures) are not last year's accounts
    ch_only = 'AND gateway_test = 0 ' if ch_settings.get('live') else ''
    ct_only = 'AND gateway_test = 0 ' if ct_settings.get('live') else ''
    last_ch = query_db("SELECT data_json, period_start, period_end FROM ch_accounts_submissions WHERE company_id = ? "
                       f"{ch_only}AND status IN ('ACCEPT', 'PENDING') ORDER BY id DESC LIMIT 1;", (company_id,), one=True)
    last_ct = query_db("SELECT data_json, period_end FROM hmrc_ct_submissions WHERE company_id = ? "
                       f"{ct_only}AND status IN ('ACCEPT', 'PENDING') ORDER BY id DESC LIMIT 1;", (company_id,), one=True)
    saved_ch = json.loads(last_ch['data_json'] or '{}') if last_ch else {}
    saved_ct = json.loads(last_ct['data_json'] or '{}') if last_ct else {}
    if not (start and end) and last_ch and _d(last_ch['period_end']):
        prev_end = _d(last_ch['period_end'])
        start = (prev_end + datetime.timedelta(days=1)).isoformat()
        end = _twelve_months_on(prev_end + datetime.timedelta(days=1)).isoformat()
    last_year = None
    if last_ch and start and _d(last_ch['period_end']) == _d(start) - datetime.timedelta(days=1):
        pl = saved_ch.get('pl') or {}
        if last_ct and str(last_ct['period_end'] or '')[:10] == str(last_ch['period_end'])[:10]:
            pl = (saved_ct.get('accounts') or {}).get('pl') or pl
        last_year = {'period_start': str(last_ch['period_start'] or '')[:10], 'period_end': str(last_ch['period_end'])[:10],
                     'balance_sheet': saved_ch.get('current') or {}, 'pl': pl, 'employees': saved_ch.get('employees'),
                     'kind': saved_ch.get('kind')}
    # trading losses left over on last year's return, to set against this year's profit
    losses = 0
    if last_ct and last_year and str(last_ct['period_end'] or '')[:10] == last_year['period_end']:
        losses = int(compute(saved_ct)['losses_carried_forward'])

    def sent(table):
        return {str(r['period_end'])[:10]: r['status'] for r in query_db(
            f"SELECT period_end, status FROM {table} WHERE company_id = ? AND gateway_test = 0 "
            "AND status NOT IN ('REJECT', 'ERROR', 'SENDING') ORDER BY id;", (company_id,)) or []}

    return {
        'company_name': company.get('name') or '',
        'company_number': company.get('company_number') or '',
        'utr': re.sub(r'\D', '', str(company.get('utr_number') or '')),
        'director': str(company.get('director') or '').split(',')[0].strip(),
        'auth_code': company.get('authentication_code') or '',
        'inc_date': iso(company.get('inc_date')),
        'period_start': start,
        'period_end': end,
        'dates_from_ch': from_record,
        # has Companies House ever had accounts from this company? None when it has not said
        'first_accounts': not company.get('accounts_last_made_up_to') if from_record else None,
        'dates_from_last': bool(not from_record and start and end),
        'accounts_next_due': iso(company.get('accounts_next_due')),
        'last_year': last_year,
        'principal_activity': saved_ct.get('principal_activity') or '',
        'ch_ready': bool(ch_settings.get('ready')),
        'ct_ready': ct_settings['ready'],
        'losses_forward': losses,
        # real filings already sent, {period end: status}: they cannot be sent twice
        'sent': {'ch': sent('ch_accounts_submissions'), 'ct': sent('hmrc_ct_submissions')},
        'ch_live': bool(ch_settings.get('live')),
        'ct_live': ct_settings['live'],
    }

