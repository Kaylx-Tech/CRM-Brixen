"""Accountancy › File at Companies House: micro-entity (FRS 105) and dormant accounts sent through the Companies House
XML Gateway as software filing.

The accountancy team enters the balance sheet (and, if it wants to deliver it, the profit and loss account); this
module turns it into an iXBRL document (FRC 2025 taxonomy, FRS 102 entry point, as the Accounts TIS says micro-entities
must use), wraps it in a GovTalk envelope (FormSubmission, FormIdentifier "Accounts") and posts it to the gateway.
Companies House answers at once only whether the envelope and iXBRL parsed; acceptance or rejection comes later and is
read with GetSubmissionStatus (status()).

  settings() / save_settings()   the workspace's presenter account (ID, authentication code, email, package
                                 reference) and whether filings go to the test service (GatewayTest) or live
  build_ixbrl(data)              the accounts document (XHTML with inline XBRL tags)
  check(data)                    plain-English problems that stop a filing (balance sheet does not balance ...)
  submit(company_id, data, user) builds, sends and records one submission
  record_manual(company_id, ...) accounts the team filed itself on Companies House's website (WebFiling), recorded like
                                 an accepted filing; manual_rejected() when Companies House refused them afterwards
  status(submission_id)          asks Companies House for its result; an accepted filing marks the company's
                                 accounts as filed (company_accounts) and tells the client

Sources: Companies House Accounts TIS (November 2026), Filing TIS v5.3 (sections 2-4), FormSubmission-v2-11.xsd,
GetSubmissionStatus-v2-9.xsd, FRC 2025-01-01 taxonomy schemas.
"""
import base64
import datetime
import hashlib
import html
import json
import re
import secrets
import time
import urllib.error
import urllib.request

from db import execute_db, query_db

GATEWAY_URL = 'https://xmlgw.companieshouse.gov.uk/v1-0/xmlgw/Gateway'
TEST_PACKAGE_REFERENCE = '0012'
TAXONOMY = '2025-01-01'
ENTRY_POINT = f'https://xbrl.frc.org.uk/FRS-102/{TAXONOMY}/FRS-102-{TAXONOMY}.xsd'
NS = {
    'core': f'http://xbrl.frc.org.uk/fr/{TAXONOMY}/core',
    'bus': f'http://xbrl.frc.org.uk/cd/{TAXONOMY}/business',
    'direp': f'http://xbrl.frc.org.uk/reports/{TAXONOMY}/direp',
}
FINAL = ('ACCEPT', 'REJECT')

# Micro-entity balance sheet (Companies Act format, items A-K) and its FRC tags
BALANCE_SHEET = (
    ('called_up_not_paid', 'Called up share capital not paid', 'core:CalledUpShareCapitalNotPaidNotExpressedAsCurrentAsset', None),
    ('fixed_assets', 'Fixed assets', 'core:FixedAssets', None),
    ('current_assets', 'Current assets', 'core:CurrentAssets', None),
    ('prepayments', 'Prepayments and accrued income', 'core:PrepaymentsAccruedIncomeNotExpressedWithinCurrentAssetSubtotal', None),
    ('creditors_within', 'Creditors: amounts falling due within one year', 'core:Creditors', 'WithinOneYear'),
    ('net_current', 'Net current assets (liabilities)', 'core:NetCurrentAssetsLiabilities', None),
    ('total_less_current', 'Total assets less current liabilities', 'core:TotalAssetsLessCurrentLiabilities', None),
    ('creditors_after', 'Creditors: amounts falling due after more than one year', 'core:Creditors', 'AfterOneYear'),
    ('provisions', 'Provisions for liabilities', 'core:ProvisionsForLiabilitiesBalanceSheetSubtotal', None),
    ('accruals', 'Accruals and deferred income', 'core:AccruedLiabilitiesNotExpressedWithinCreditorsSubtotal', None),
    ('net_assets', 'Net assets (liabilities)', 'core:NetAssetsLiabilities', None),
    ('equity', 'Capital and reserves', 'core:Equity', None),
)
ENTERED_BS = ('called_up_not_paid', 'fixed_assets', 'current_assets', 'prepayments', 'creditors_within',
              'creditors_after', 'provisions', 'accruals', 'equity')
TOTALS = ('net_current', 'total_less_current', 'net_assets', 'equity')

# Micro-entity profit and loss account (FRS 105 format) and its FRC tags; costs are entered as positive amounts
PROFIT_AND_LOSS = (
    ('turnover', 'Turnover', 'core:TurnoverRevenue'),
    ('other_income', 'Other income', 'core:OtherOperatingIncomeFormat2'),
    ('raw_materials', 'Cost of raw materials and consumables', 'core:RawMaterialsConsumablesUsed'),
    ('staff_costs', 'Staff costs', 'core:StaffCostsEmployeeBenefitsExpense'),
    ('depreciation', 'Depreciation and other amounts written off assets', 'core:DepreciationAmortisationImpairmentExpense'),
    ('other_charges', 'Other charges', 'core:OtherOperatingExpensesFormat2'),
    ('tax', 'Tax', 'core:TaxTaxCreditOnProfitOrLossOnOrdinaryActivities'),
)

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS ch_accounts_submissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL,
    period_start DATE,
    period_end DATE,
    kind TEXT NOT NULL DEFAULT 'micro',
    data_json TEXT NOT NULL DEFAULT '{}',
    submission_number TEXT,
    transaction_id TEXT,
    gateway_test INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'SENT',
    message TEXT,
    rejections_json TEXT NOT NULL DEFAULT '[]',
    created_by INTEGER,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    checked_at TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_ch_accounts_submissions_company ON ch_accounts_submissions(company_id, id DESC);
"""

SETTING_KEYS = ('ch_presenter_id', 'ch_presenter_auth', 'ch_presenter_email', 'ch_package_reference', 'ch_filing_live')


def ensure_schema():
    from db import get_db
    get_db().executescript(SCHEMA_SQL)


# ── settings ───────────────────────────────────────────────────────────────────────────────────────────────────────

def _setting(key):
    row = query_db("SELECT value FROM settings WHERE key = ?;", (key,), one=True)
    return str((row or {}).get('value') or '').strip()


def _set(key, value):
    if query_db("SELECT 1 FROM settings WHERE key = ?;", (key,), one=True):
        execute_db("UPDATE settings SET value = ? WHERE key = ?;", (value, key))
    else:
        execute_db("INSERT INTO settings (key, value) VALUES (?, ?);", (key, value))


def _credentials():
    return {
        'presenter_id': _setting('ch_presenter_id'),
        'presenter_auth': _setting('ch_presenter_auth'),
        'email': _setting('ch_presenter_email'),
        'package_reference': _setting('ch_package_reference'),
        'live': _setting('ch_filing_live') == '1',
    }


def settings():
    """What the screen may show: never the authentication code itself."""
    c = _credentials()
    return {
        'presenter_id': c['presenter_id'],
        'has_presenter_auth': bool(c['presenter_auth']),
        'email': c['email'],
        'package_reference': c['package_reference'],
        'live': c['live'],
        'ready': bool(c['presenter_id'] and c['presenter_auth'] and (c['package_reference'] or not c['live'])),
    }


def save_settings(data):
    data = data if isinstance(data, dict) else {}
    pid = re.sub(r'\s+', '', str(data.get('presenter_id') or ''))[:40]
    email = str(data.get('email') or '').strip()[:200]
    if email:
        from utils.validation import email_problem
        if email_problem(email):
            return None, email_problem(email)
    package = re.sub(r'\s+', '', str(data.get('package_reference') or ''))[:20]
    live = bool(data.get('live'))
    if live and not package:
        return None, 'Live filing needs the package reference Companies House gave you.'
    _set('ch_presenter_id', pid)
    _set('ch_presenter_email', email)
    _set('ch_package_reference', package)
    _set('ch_filing_live', '1' if live else '0')
    auth = str(data.get('presenter_auth') or '').strip()
    if auth:
        _set('ch_presenter_auth', auth[:60])
    elif data.get('clear_presenter_auth'):
        _set('ch_presenter_auth', '')
    return settings(), None


# ── the accounts data ──────────────────────────────────────────────────────────────────────────────────────────────

def _num(value):
    text = str(value if value is not None else '').replace(',', '').replace('£', '').strip()
    if not text:
        return 0
    negative = text.startswith('(') and text.endswith(')')
    text = text.strip('()')
    try:
        amount = int(round(float(text)))
    except ValueError:
        return None
    return -amount if negative else amount


def _date(value):
    text = str(value or '').strip()[:10]
    try:
        return datetime.date.fromisoformat(text)
    except ValueError:
        return None


def company_number_parts(number):
    """(CompanyType, digits for <CompanyNumber>, full number) from a Companies House number, or None."""
    n = re.sub(r'\s+', '', str(number or '')).upper()
    if re.fullmatch(r'\d{1,8}', n):
        n = n.zfill(8)
        return 'EW', n, n
    m = re.fullmatch(r'(SC|NI)(\d{6})', n)
    if m:
        return m.group(1), m.group(2), n
    m = re.fullmatch(r'R(\d{7})', n)
    if m:
        return 'R', m.group(1), n
    return None


def normalise(data):
    """The form's fields as numbers and dates, with the balance sheet totals worked out."""
    data = data if isinstance(data, dict) else {}
    out = {
        'kind': 'dormant' if str(data.get('kind') or '') == 'dormant' else 'micro',
        'company_name': re.sub(r'\s+', ' ', str(data.get('company_name') or '')).strip(),
        'company_number': re.sub(r'\s+', '', str(data.get('company_number') or '')).upper(),
        'auth_code': re.sub(r'\s+', '', str(data.get('auth_code') or '')).upper(),
        'period_start': str(data.get('period_start') or '')[:10],
        'period_end': str(data.get('period_end') or '')[:10],
        'prior_start': str(data.get('prior_start') or '')[:10],
        'prior_end': str(data.get('prior_end') or '')[:10],
        'approval_date': str(data.get('approval_date') or '')[:10],
        'director': re.sub(r'\s+', ' ', str(data.get('director') or '')).strip(),
        'employees': _num(data.get('employees')),
        'prior_employees': _num(data.get('prior_employees')) if str(data.get('prior_employees') or '').strip() else None,
        'include_pl': bool(data.get('include_pl')) and str(data.get('kind') or '') != 'dormant',
        'never_traded': bool(data.get('never_traded')),
        'current': {},
        'prior': {},
        'pl': {},
        'pl_prior': {},
        'bad_numbers': [],
    }
    for side in ('current', 'prior'):
        src = data.get(side) if isinstance(data.get(side), dict) else {}
        vals = {}
        for key in ENTERED_BS:
            v = _num(src.get(key))
            if v is None:
                out['bad_numbers'].append(f'{side}.{key}')
                v = 0
            vals[key] = v
        vals['net_current'] = vals['current_assets'] + vals['prepayments'] - vals['creditors_within']
        vals['total_less_current'] = vals['called_up_not_paid'] + vals['fixed_assets'] + vals['net_current']
        vals['net_assets'] = vals['total_less_current'] - vals['creditors_after'] - vals['provisions'] - vals['accruals']
        out[side] = vals
    for side, key_ in (('pl', 'pl'), ('pl_prior', 'pl_prior')):
        src = data.get(key_) if isinstance(data.get(key_), dict) else {}
        vals = {}
        for key, _label, _tag in PROFIT_AND_LOSS:
            v = _num(src.get(key))
            if v is None:
                out['bad_numbers'].append(f'{side}.{key}')
                v = 0
            vals[key] = v
        vals['profit'] = (vals['turnover'] + vals['other_income'] - vals['raw_materials'] - vals['staff_costs']
                          - vals['depreciation'] - vals['other_charges'] - vals['tax'])
        out[side] = vals
    out['has_prior'] = bool(_date(out['prior_start']) and _date(out['prior_end']))
    return out


def _gbp(value):
    return f"-£{abs(value):,}" if value < 0 else f"£{value:,}"


def check(data, need_auth=True):
    """Problems that stop the filing, in plain English (empty when it can go). need_auth=False for accounts that go
    somewhere other than Companies House (the HMRC return), which needs no company authentication code."""
    d = normalise(data)
    problems = []
    if len(d['company_name']) < 3:
        problems.append('Enter the company name as it is at Companies House.')
    if not company_number_parts(d['company_number']):
        problems.append('Enter a valid company number (8 digits, or SC/NI followed by 6 digits). '
                        'Only companies registered in England and Wales, Scotland or Northern Ireland can file this way.')
    if need_auth and not re.fullmatch(r'[A-Z0-9]{6,8}', d['auth_code']):
        problems.append("Enter the company's authentication code (6 characters).")
    start, end, approved = _date(d['period_start']), _date(d['period_end']), _date(d['approval_date'])
    if not start or not end or end <= start:
        problems.append('Enter the period start and the year end (the year end must be after the start).')
    elif (end - start).days > 549:
        problems.append('An accounting period cannot be longer than 18 months.')
    if not approved:
        problems.append('Enter the date the director approved the accounts.')
    elif end and approved < end:
        problems.append('The accounts can only be approved after the year end.')
    elif approved > datetime.date.today():
        problems.append('The approval date cannot be in the future.')
    if len(d['director']) < 2:
        problems.append('Enter the name of the director signing the balance sheet.')
    if d['employees'] is None or d['employees'] < 0:
        problems.append('Enter the average number of employees (0 if none).')
    if d['bad_numbers']:
        problems.append('Some amounts are not numbers. Use whole pounds, for example 1250 or (300) for a negative.')
    for side, label in (('current', 'this year'), ('prior', 'last year')):
        if side == 'prior' and not d['has_prior']:
            continue
        v = d[side]
        if v['net_assets'] != v['equity']:
            problems.append(f"The balance sheet for {label} does not balance: net assets are {_gbp(v['net_assets'])} "
                            f"but capital and reserves are {_gbp(v['equity'])}.")
    if d['has_prior']:
        ps, pe = _date(d['prior_start']), _date(d['prior_end'])
        if not (pe < start if start else True) or pe <= ps:
            problems.append("Last year's period must end before this year's period starts.")
    if d['kind'] == 'dormant' and d['include_pl']:
        problems.append('Dormant accounts have no profit and loss account.')
    return problems


# ── iXBRL ──────────────────────────────────────────────────────────────────────────────────────────────────────────

def _e(value):
    return html.escape(str(value if value is not None else ''), quote=True)


def _long_date(value):
    d = _date(value)
    return f'{d.day} {d.strftime("%B %Y")}' if d else ''


def build_ixbrl(data, hmrc=None):
    """The accounts as one self-contained XHTML iXBRL document (str).

    hmrc: {'principal_activity': ...} when the accounts go to HMRC with a Company Tax Return, whose joint filing checks
    (3312) also want the legal form of the company and a description of its principal activities."""
    d = normalise(data)
    dormant = d['kind'] == 'dormant'
    number = (company_number_parts(d['company_number']) or ('', '', d['company_number']))[2]
    has_prior = d['has_prior']
    end_text = _long_date(d['period_end'])
    prior_text = _long_date(d['prior_end'])

    def entity():
        return (f'<xbrli:entity><xbrli:identifier scheme="http://www.companieshouse.gov.uk/">{_e(number)}'
                f'</xbrli:identifier>')

    def ctx(cid, period, members=()):
        seg = ''
        if members:
            seg = '<xbrli:segment>' + ''.join(
                f'<xbrldi:explicitMember dimension="{dim}">{mem}</xbrldi:explicitMember>' for dim, mem in members
            ) + '</xbrli:segment>'
        if isinstance(period, tuple):
            per = f'<xbrli:startDate>{period[0]}</xbrli:startDate><xbrli:endDate>{period[1]}</xbrli:endDate>'
        else:
            per = f'<xbrli:instant>{period}</xbrli:instant>'
        return f'<xbrli:context id="{cid}">{entity()}{seg}</xbrli:entity><xbrli:period>{per}</xbrli:period></xbrli:context>'

    fy = (d['period_start'], d['period_end'])
    py = (d['prior_start'], d['prior_end'])
    contexts = [
        ctx('FY', fy), ctx('BS', d['period_end']),
        ctx('FY_status', fy, [('bus:AccountsStatusDimension', 'bus:AuditExempt-NoAccountantsReport')]),
        ctx('FY_type', fy, [('bus:AccountsTypeDimension', 'bus:FullAccounts')]),
        ctx('FY_standard', fy, [('bus:AccountingStandardsDimension', 'bus:Micro-entities')]),
        ctx('FY_legislation', fy, [('bus:ApplicableLegislationDimension', 'bus:SmallCompaniesRegimeForAccounts')]),
        ctx('FY_director', fy, [('bus:EntityOfficersDimension', 'bus:Director1')]),
        ctx('BS_within', d['period_end'], [('core:MaturitiesOrExpirationPeriodsDimension', 'core:WithinOneYear')]),
        ctx('BS_after', d['period_end'], [('core:MaturitiesOrExpirationPeriodsDimension', 'core:AfterOneYear')]),
    ]
    if hmrc is not None:
        contexts.append(ctx('FY_legal', fy, [('bus:LegalFormEntityDimension', 'bus:PrivateLimitedCompanyLtd')]))
    trading_member = None
    if dormant:
        trading_member = 'bus:EntityHasNeverTraded' if d['never_traded'] else 'bus:EntityNoLongerTradingButTradedInPast'
        contexts.append(ctx('FY_trading', fy, [('bus:EntityTradingStatusDimension', trading_member)]))
    if has_prior:
        contexts += [
            ctx('PY', py), ctx('PBS', d['prior_end']),
            ctx('PBS_within', d['prior_end'], [('core:MaturitiesOrExpirationPeriodsDimension', 'core:WithinOneYear')]),
            ctx('PBS_after', d['prior_end'], [('core:MaturitiesOrExpirationPeriodsDimension', 'core:AfterOneYear')]),
        ]
    units = ('<xbrli:unit id="GBP"><xbrli:measure>iso4217:GBP</xbrli:measure></xbrli:unit>'
             '<xbrli:unit id="pure"><xbrli:measure>xbrli:pure</xbrli:measure></xbrli:unit>')

    def text(name, ctx_id, value):
        return f'<ix:nonNumeric name="{name}" contextRef="{ctx_id}">{_e(value)}</ix:nonNumeric>'

    def money(name, ctx_id, value):
        """A whole-pound amount shown as 1,234 or (1,234)."""
        shown = f'{abs(value):,}'
        sign = ' sign="-"' if value < 0 else ''
        tag = (f'<ix:nonFraction name="{name}" contextRef="{ctx_id}" unitRef="GBP" decimals="0" '
               f'format="ixt:num-dot-decimal"{sign}>{shown}</ix:nonFraction>')
        return f'({tag})' if value < 0 else tag

    hidden = [
        text('bus:EntityDormantTruefalse', 'FY', 'true' if dormant else 'false'),
        text('bus:StartDateForPeriodCoveredByReport', 'BS', d['period_start']),
        text('bus:EndDateForPeriodCoveredByReport', 'BS', d['period_end']),
        text('bus:BalanceSheetDate', 'BS', d['period_end']),
        text('core:DateAuthorisationFinancialStatementsForIssue', 'BS', d['approval_date']),
        '<ix:nonNumeric name="bus:AccountsStatusAuditedOrUnaudited" contextRef="FY_status"></ix:nonNumeric>',
        '<ix:nonNumeric name="bus:AccountsType" contextRef="FY_type"></ix:nonNumeric>',
        '<ix:nonNumeric name="bus:AccountingStandardsApplied" contextRef="FY_standard"></ix:nonNumeric>',
        '<ix:nonNumeric name="bus:ApplicableLegislation" contextRef="FY_legislation"></ix:nonNumeric>',
        '<ix:nonNumeric name="core:DirectorSigningFinancialStatements" contextRef="FY_director"></ix:nonNumeric>',
        ('<ix:nonNumeric name="bus:EntityTradingStatus" contextRef="FY_trading"></ix:nonNumeric>' if dormant
         else '<ix:nonNumeric name="bus:EntityTradingStatus" contextRef="FY"></ix:nonNumeric>'),
    ]
    if hmrc is not None:
        activity = re.sub(r'\s+', ' ', str(hmrc.get('principal_activity') or '')).strip()
        hidden += [
            '<ix:nonNumeric name="bus:LegalFormEntity" contextRef="FY_legal"></ix:nonNumeric>',
            text('bus:DescriptionPrincipalActivities', 'FY', activity or 'No description of principal activity'),
        ]

    period_word = f'for the year ended {end_text}' if (_date(d['period_end']) - _date(d['period_start'])).days >= 360 \
        else f'for the period ended {end_text}'
    head_cols = f'<th class="num">{_e(end_text)}<br/>£</th>' + (f'<th class="num">{_e(prior_text)}<br/>£</th>' if has_prior else '')

    def rows(spec, cur_ctx, prior_ctx, values, prior_values, total_keys=()):
        out = []
        for key, label, tag, maturity in spec:
            cur_id = cur_ctx + ('_within' if maturity == 'WithinOneYear' else '_after' if maturity == 'AfterOneYear' else '')
            pr_id = prior_ctx + ('_within' if maturity == 'WithinOneYear' else '_after' if maturity == 'AfterOneYear' else '')
            klass = ' class="total"' if key in total_keys else ''
            cells = f'<td class="num">{money(tag, cur_id, values[key])}</td>'
            if has_prior:
                cells += f'<td class="num">{money(tag, pr_id, prior_values[key])}</td>'
            out.append(f'<tr{klass}><td>{_e(label)}</td>{cells}</tr>')
        return ''.join(out)

    bs_rows = rows(BALANCE_SHEET, 'BS', 'PBS', d['current'], d['prior'], TOTALS)

    pl_block = ''
    if d['include_pl']:
        pl_spec = [(k, label, tag, None) for k, label, tag in PROFIT_AND_LOSS]
        pl_spec.append(('profit', 'Profit or loss', 'core:ProfitLoss', None))
        pl_block = (f'<h2>Profit and loss account</h2><p class="muted">{_e(period_word)}</p>'
                    f'<table><thead><tr><th></th>{head_cols}</tr></thead><tbody>'
                    f'{rows(pl_spec, "FY", "PY", d["pl"], d["pl_prior"], ("profit",))}</tbody></table>')

    year_end = end_text
    if dormant:
        regime = ('These accounts have been prepared and delivered in accordance with the provisions applicable to '
                  'companies subject to the small companies regime.')
        audit = (f'For the year ending {year_end} the company was entitled to exemption from audit under section 480 '
                 'of the Companies Act 2006 relating to dormant companies.')
        audit_tag = 'direp:StatementThatCompanyEntitledToExemptionFromAuditUnderSection480CompaniesAct2006RelatingToDormantCompanies'
    else:
        regime = ('These accounts have been prepared and delivered in accordance with the provisions applicable to '
                  'companies subject to the small companies regime and in accordance with the micro-entity provisions.'
                  if not d['include_pl'] else
                  'These accounts have been prepared in accordance with the micro-entity provisions.')
        audit = (f'For the year ending {year_end} the company was entitled to exemption from audit under section 477 '
                 'of the Companies Act 2006 relating to small companies.')
        audit_tag = 'direp:StatementThatCompanyEntitledToExemptionFromAuditUnderSection477CompaniesAct2006RelatingToSmallCompanies'
    members = ('The members have not required the company to obtain an audit of its accounts for the year in question '
               'in accordance with section 476.')
    directors = ('The directors acknowledge their responsibilities for complying with the requirements of the Companies '
                 'Act 2006 with respect to accounting records and the preparation of accounts.')

    employees_cells = (f'<ix:nonFraction name="core:AverageNumberEmployeesDuringPeriod" contextRef="FY" unitRef="pure" '
                       f'decimals="0" format="ixt:num-dot-decimal">{max(d["employees"] or 0, 0):,}</ix:nonFraction>')
    employees_note = f'The average number of employees during the year was {employees_cells}.'
    if has_prior and d['prior_employees'] is not None:
        employees_note += (f' Last year: <ix:nonFraction name="core:AverageNumberEmployeesDuringPeriod" contextRef="PY" '
                           f'unitRef="pure" decimals="0" format="ixt:num-dot-decimal">{max(d["prior_employees"], 0):,}'
                           f'</ix:nonFraction>.')
    dormant_note = ''
    if dormant:
        dormant_note = (f'<p>The company was dormant throughout the period ended {_e(end_text)} and made neither a '
                        f'profit nor a loss.</p>')
    pl_omitted = ''
    if not dormant and not d['include_pl']:
        pl_omitted = ('<p>The company has taken advantage of the option not to deliver a copy of the profit and loss '
                      'account to the registrar.</p>')

    css = ('body{font-family:Arial,Helvetica,sans-serif;font-size:11pt;color:#000;margin:0;padding:24px}'
           '.page{max-width:720px;margin:0 auto}h1{font-size:16pt;margin:0 0 4px}h2{font-size:13pt;margin:24px 0 6px}'
           'table{width:100%;border-collapse:collapse;margin-top:6px}td,th{padding:4px 6px;vertical-align:top}'
           'th{font-weight:bold;text-align:left}.num{text-align:right;white-space:nowrap}'
           'tr.total td{font-weight:bold;border-top:1px solid #000}.muted{color:#333}'
           '.statements p{margin:6px 0}.sign{margin-top:28px}.pb{page-break-before:always}')
    xmlns = (
        'xmlns="http://www.w3.org/1999/xhtml" xmlns:ix="http://www.xbrl.org/2013/inlineXBRL" '
        'xmlns:ixt="http://www.xbrl.org/inlineXBRL/transformation/2020-02-12" '
        'xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:link="http://www.xbrl.org/2003/linkbase" '
        'xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:xbrldi="http://xbrl.org/2006/xbrldi" '
        'xmlns:iso4217="http://www.xbrl.org/2003/iso4217" '
        + ' '.join(f'xmlns:{p}="{u}"' for p, u in NS.items())
    )
    title_kind = 'Dormant company accounts' if dormant else 'Micro-entity accounts'
    return (
        '<?xml version="1.0"?>\n'
        f'<html {xmlns} xml:lang="en">'
        f'<head><meta http-equiv="Content-Type" content="text/html; charset=UTF-8"/>'
        f'<title>{_e(d["company_name"])} - {_e(title_kind)} {_e(period_word)}</title><style type="text/css">{css}</style></head>'
        '<body><div style="display:none"><ix:header>'
        f'<ix:hidden>{"".join(hidden)}</ix:hidden>'
        f'<ix:references><link:schemaRef xlink:type="simple" xlink:href="{ENTRY_POINT}"/></ix:references>'
        f'<ix:resources>{"".join(contexts)}{units}</ix:resources>'
        '</ix:header></div>'
        '<div class="page">'
        f'<h1>{text("bus:EntityCurrentLegalOrRegisteredName", "FY", d["company_name"])}</h1>'
        f'<p>Registered number: {text("bus:UKCompaniesHouseRegisteredNumber", "FY", number)}</p>'
        f'<p><strong>{_e(title_kind)}</strong> {_e(period_word)}</p>'
        f'{pl_block}'
        f'<h2>Balance sheet</h2><p class="muted">as at {_e(end_text)}</p>'
        f'<table><thead><tr><th></th>{head_cols}</tr></thead><tbody>{bs_rows}</tbody></table>'
        f'{dormant_note}{pl_omitted}'
        '<div class="statements">'
        f'<p>{text(audit_tag, "FY", audit)}</p>'
        f'<p>{text("direp:StatementThatMembersHaveNotRequiredCompanyToObtainAnAudit", "FY", members)}</p>'
        f'<p>{text("direp:StatementThatDirectorsAcknowledgeTheirResponsibilitiesUnderCompaniesAct", "FY", directors)}</p>'
        f'<p>{text("direp:StatementThatAccountsHaveBeenPreparedInAccordanceWithProvisionsSmallCompaniesRegime", "FY", regime)}</p>'
        '</div>'
        '<div class="sign">'
        f'<p>Approved by the board of directors on {_e(_long_date(d["approval_date"]))} and signed on its behalf by:</p>'
        f'<p>{text("bus:NameEntityOfficer", "FY_director", d["director"])}<br/>Director</p>'
        '</div>'
        '<h2>Notes to the accounts</h2>'
        f'<p>{employees_note}</p>'
        '</div></body></html>'
    )


# ── the gateway ────────────────────────────────────────────────────────────────────────────────────────────────────

def _md5(value):
    return hashlib.md5(str(value).encode('utf-8')).hexdigest().lower()


def _envelope(klass, body, creds, test, transaction_id):
    email = f'<EmailAddress>{_e(creds["email"])}</EmailAddress>' if creds.get('email') else ''
    return (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<GovTalkMessage xmlns="http://www.govtalk.gov.uk/CM/envelope" xmlns:dsig="http://www.w3.org/2000/09/xmldsig#" '
        'xmlns:gt="http://www.govtalk.gov.uk/schemas/govtalk/core" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" '
        'xsi:schemaLocation="http://www.govtalk.gov.uk/CM/envelope http://xmlgw.companieshouse.gov.uk/v1-0/schema/Egov_ch-v2-0.xsd">'
        '<EnvelopeVersion>1.0</EnvelopeVersion><Header><MessageDetails>'
        f'<Class>{klass}</Class><Qualifier>request</Qualifier><TransactionID>{transaction_id}</TransactionID>'
        f'{"<GatewayTest>1</GatewayTest>" if test else ""}'
        '</MessageDetails><SenderDetails><IDAuthentication>'
        f'<SenderID>{_md5(creds["presenter_id"])}</SenderID>'
        f'<Authentication><Method>clear</Method><Value>{_md5(creds["presenter_auth"])}</Value></Authentication>'
        f'</IDAuthentication>{email}</SenderDetails></Header>'
        f'<GovTalkDetails><Keys/></GovTalkDetails><Body>{body}</Body></GovTalkMessage>'
    )


def submission_xml(data, ixbrl, creds, submission_number, transaction_id, test, today=None):
    d = normalise(data)
    ctype, digits, _full = company_number_parts(d['company_number'])
    package = TEST_PACKAGE_REFERENCE if test and not creds.get('package_reference') else creds.get('package_reference')
    filename = re.sub(r'[^A-Za-z0-9]', '', d['company_number'])[:10] + '-accounts.html'
    doc = base64.b64encode(ixbrl.encode('utf-8')).decode('ascii')
    body = (
        '<FormSubmission xmlns="http://xmlgw.companieshouse.gov.uk/Header" xmlns:bs="http://xmlgw.companieshouse.gov.uk" '
        'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" '
        'xsi:schemaLocation="http://xmlgw.companieshouse.gov.uk/Header '
        'http://xmlgw.companieshouse.gov.uk/v1-0/schema/forms/FormSubmission-v2-11.xsd">'
        '<FormHeader>'
        f'<CompanyNumber>{digits}</CompanyNumber><CompanyType>{ctype}</CompanyType>'
        f'<CompanyName>{_e(d["company_name"].upper())}</CompanyName>'
        f'<CompanyAuthenticationCode>{_e(d["auth_code"])}</CompanyAuthenticationCode>'
        f'<PackageReference>{_e(package)}</PackageReference><Language>EN</Language>'
        f'<FormIdentifier>Accounts</FormIdentifier><SubmissionNumber>{submission_number}</SubmissionNumber>'
        '</FormHeader>'
        f'<DateSigned>{d["approval_date"]}</DateSigned>'
        '<Form/>'
        f'<Document><Data>{doc}</Data><Date>{(today or datetime.date.today()).isoformat()}</Date>'
        f'<Filename>{filename}</Filename><ContentType>application/xml</ContentType><Category>ACCOUNTS</Category></Document>'
        '</FormSubmission>'
    )
    return _envelope('Accounts', body, creds, test, transaction_id)


def status_xml(creds, submission_number, transaction_id, test):
    body = ('<GetSubmissionStatus xmlns="http://xmlgw.companieshouse.gov.uk" '
            'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://xmlgw.companieshouse.gov.uk '
            'http://xmlgw.companieshouse.gov.uk/v1-0/schema/forms/GetSubmissionStatus-v2-9.xsd">'
            f'<SubmissionNumber>{submission_number}</SubmissionNumber>'
            f'<PresenterID>{_e(creds["presenter_id"])}</PresenterID></GetSubmissionStatus>')
    return _envelope('GetSubmissionStatus', body, creds, test, transaction_id)


def _tag(xml, name):
    m = re.search(rf'<(?:\w+:)?{name}\b[^>]*>(.*?)</(?:\w+:)?{name}>', xml or '', re.S)
    return html.unescape(m.group(1).strip()) if m else ''


def parse_reply(xml):
    """{'errors': [...], 'qualifier', 'timestamp', 'statuses': [{submission_number, status, rejections, comment}]}."""
    errors = []
    for block in re.findall(r'<(?:\w+:)?Error\b[^>]*>(.*?)</(?:\w+:)?Error>', xml or '', re.S):
        errors.append({'number': _tag(block, 'Number'), 'type': _tag(block, 'Type'), 'text': _tag(block, 'Text')})
    statuses = []
    for block in re.findall(r'<(?:\w+:)?Status\b[^>]*>(.*?)</(?:\w+:)?Status>', xml or '', re.S):
        if '<' not in block:
            continue
        rejections = [
            {'code': _tag(r, 'RejectCode'), 'text': _tag(r, 'Description')}
            for r in re.findall(r'<(?:\w+:)?Reject\b[^>]*>(.*?)</(?:\w+:)?Reject>', block, re.S)
        ]
        statuses.append({
            'submission_number': _tag(block, 'SubmissionNumber'),
            'status': _tag(block, 'StatusCode').upper(),
            'rejections': rejections,
            'comment': _tag(block, 'Comment'),
        })
    return {
        'errors': errors,
        'qualifier': _tag(xml, 'Qualifier'),
        'timestamp': _tag(xml, 'GatewayTimestamp'),
        'statuses': statuses,
    }


def _post(xml, timeout=60):
    req = urllib.request.Request(GATEWAY_URL, data=xml.encode('utf-8'), method='POST',
                                 headers={'Content-Type': 'text/xml; charset=utf-8'})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode('utf-8', errors='replace')


def send_problem(exc, who):
    """What to say when sending failed. Only a connection that was never made means nothing was filed: after a timeout
    or a broken answer the filing may have arrived, and sending it again could file it twice."""
    reason = getattr(exc, 'reason', exc)
    never_sent = (isinstance(exc, urllib.error.URLError) and not isinstance(exc, urllib.error.HTTPError)
                  and not isinstance(reason, TimeoutError))
    if never_sent:
        return f'Could not reach {who}: {reason}. Nothing was filed; try again.'
    return (f'{who} did not give a proper answer ({exc}). The filing may or may not have arrived: check with {who} '
            'before you send it again.')


def live_filing(table, company_id, period_end):
    """The real (not test) filing already sent for this period and not refused, if any."""
    return query_db(f"""SELECT id, status, period_end, created_at FROM {table} WHERE company_id = ? AND period_end = ?
                        AND gateway_test = 0 AND status NOT IN ('REJECT', 'ERROR')
                        AND (status != 'SENDING' OR created_at > datetime('now', '-10 minutes')) ORDER BY id DESC LIMIT 1;""",
                    (company_id, str(period_end or '')[:10]), one=True)


def _transaction_id():
    return str(int(time.time() * 1000))


def _new_submission_number():
    alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
    for _ in range(20):
        n = ''.join(secrets.choice(alphabet) for _ in range(6))
        if not query_db("SELECT 1 FROM ch_accounts_submissions WHERE submission_number = ?;", (n,), one=True):
            return n
    return secrets.token_hex(3).upper()


# ── submissions ────────────────────────────────────────────────────────────────────────────────────────────────────

def _row_out(row):
    row = dict(row)
    return {
        'id': row['id'],
        'company_id': row['company_id'],
        'period_start': row.get('period_start'),
        'period_end': row.get('period_end'),
        'kind': row.get('kind'),
        'submission_number': row.get('submission_number'),
        'transaction_id': row.get('transaction_id'),
        'test': bool(row.get('gateway_test')),
        'manual': row.get('transaction_id') == MANUAL,
        'status': row.get('status'),
        'message': row.get('message'),
        'rejections': json.loads(row.get('rejections_json') or '[]'),
        'created_at': row.get('created_at'),
        'checked_at': row.get('checked_at'),
        'created_by_name': row.get('created_by_name'),
    }


def submissions(company_id):
    ensure_schema()
    rows = query_db("""
        SELECT s.*, u.full_name AS created_by_name FROM ch_accounts_submissions s
        LEFT JOIN users u ON u.id = s.created_by WHERE s.company_id = ? ORDER BY s.id DESC LIMIT 20;
    """, (company_id,)) or []
    return [_row_out(r) for r in rows]


def prefill(company_id):
    """The form's starting values from the company record and the last filing sent."""
    ensure_schema()
    company = query_db("""
        SELECT id, name, company_number, authentication_code, director, accounts_next_due, inc_date
        FROM companies WHERE id = ?;""", (company_id,), one=True)
    if not company:
        return None
    company = dict(company)
    last = query_db("SELECT data_json FROM ch_accounts_submissions WHERE company_id = ? ORDER BY id DESC LIMIT 1;",
                    (company_id,), one=True)
    out = {
        'company_name': company.get('name') or '',
        'company_number': company.get('company_number') or '',
        'auth_code': company.get('authentication_code') or '',
        'director': str(company.get('director') or '').split(',')[0].strip(),
        'kind': 'micro',
    }
    if last:
        try:
            saved = json.loads(last['data_json'] or '{}')
            for key in ('kind', 'period_start', 'period_end', 'prior_start', 'prior_end', 'employees',
                        'prior_employees', 'current', 'prior', 'pl', 'pl_prior', 'include_pl', 'never_traded', 'director'):
                if key in saved:
                    out[key] = saved[key]
        except ValueError:
            pass
    return out


def submit(company_id, data, user=None):
    """Build, send and record one filing. Returns (submission, None) or (None, problems list)."""
    ensure_schema()
    company = query_db("SELECT id, authentication_code FROM companies WHERE id = ?;", (company_id,), one=True)
    if not company:
        return None, ['Company not found.']
    creds = _credentials()
    if not (creds['presenter_id'] and creds['presenter_auth']):
        return None, ['Add the presenter ID and authentication code from Companies House in the filing settings first.']
    if creds['live'] and not creds['package_reference']:
        return None, ['Live filing needs the package reference from Companies House in the filing settings.']
    problems = check(data)
    if problems:
        return None, problems
    d = normalise(data)
    test = not creds['live']
    sent = None if test else live_filing('ch_accounts_submissions', company_id, d['period_end'])
    if sent:
        return None, [f"The accounts to {_long_date(d['period_end'])} were already sent to Companies House "
                      f"({'accepted' if sent['status'] == 'ACCEPT' else 'waiting for their answer'}). "
                      'They cannot be sent twice.']
    ixbrl = build_ixbrl(data)
    number = _new_submission_number()
    tid = _transaction_id()
    xml = submission_xml(data, ixbrl, creds, number, tid, test)
    saved = {k: v for k, v in (data or {}).items() if k != 'auth_code'}
    sid = execute_db("""
        INSERT INTO ch_accounts_submissions (company_id, period_start, period_end, kind, data_json, submission_number,
                                             transaction_id, gateway_test, status, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'SENDING', ?);
    """, (company_id, d['period_start'], d['period_end'], d['kind'], json.dumps(saved), number, tid,
          1 if test else 0, (user or {}).get('id')))
    if d['auth_code'] and not str(company.get('authentication_code') or '').strip():
        execute_db("UPDATE companies SET authentication_code = ? WHERE id = ?;", (d['auth_code'], company_id))
    try:
        reply = parse_reply(_post(xml))
    except Exception as exc:
        _update(sid, 'ERROR', send_problem(exc, 'Companies House'), [])
        return _one(sid), None
    if reply['errors']:
        fatal = [e for e in reply['errors'] if e['type'].lower() != 'warning']
        if fatal:
            _update(sid, 'ERROR', 'Companies House did not accept the submission. Nothing was filed.',
                    [{'code': e['number'], 'text': e['text']} for e in fatal])
            return _one(sid), None
    _update(sid, 'PENDING', ('Received by Companies House' + (f" at {reply['timestamp']}" if reply['timestamp'] else '')
                             + '. Waiting for their examiners: use Check status.'
                             + (' (Test service: nothing goes on the public register.)' if test else '')), [])
    if user:
        from services.smart_intake import log_activity
        log_activity(user, 'ACCOUNTS_SENT_TO_COMPANIES_HOUSE', 'companies', company_id,
                     f"Accounts to {d['period_end']} sent to Companies House ({'test' if test else 'live'}), "
                     f"submission {number}")
    return _one(sid), None


MANUAL = 'manual'  # transaction_id of accounts filed by hand


def record_manual(company_id, data, confirmation='', user=None):
    """Record accounts the team filed itself on Companies House's website (WebFiling): nothing is sent from here. They
    count as filed, and as last year's accounts next year. Returns (submission, None) or (None, problems list)."""
    ensure_schema()
    if not query_db("SELECT 1 FROM companies WHERE id = ?;", (company_id,), one=True):
        return None, ['Company not found.']
    problems = check(data, need_auth=False)
    if problems:
        return None, problems
    d = normalise(data)
    if live_filing('ch_accounts_submissions', company_id, d['period_end']):
        return None, [f"The accounts to {_long_date(d['period_end'])} are already recorded as filed."]
    confirmation = re.sub(r'\s+', ' ', str(confirmation or '')).strip()[:60]
    saved = {k: v for k, v in (data or {}).items() if k not in ('auth_code', 'confirmation_number')}
    sid = execute_db("""
        INSERT INTO ch_accounts_submissions (company_id, period_start, period_end, kind, data_json, submission_number,
                                             transaction_id, gateway_test, status, message, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'ACCEPT', 'Filed by hand on the Companies House website.', ?);
    """, (company_id, d['period_start'], d['period_end'], d['kind'], json.dumps(saved), confirmation, MANUAL,
          (user or {}).get('id')))
    _mark_filed(dict(query_db("SELECT * FROM ch_accounts_submissions WHERE id = ?;", (sid,), one=True)), user)
    if user:
        from services.smart_intake import log_activity
        log_activity(user, 'ACCOUNTS_FILED_BY_HAND', 'companies', company_id,
                     f"Accounts to {d['period_end']} filed by hand on the Companies House website"
                     + (f", confirmation {confirmation}" if confirmation else ''))
    return _one(sid), None


def manual_rejected(submission_id, user=None):
    """Companies House refused accounts that were recorded as filed by hand: they are open again, to correct and file
    once more. Returns (submission, error)."""
    ensure_schema()
    row = query_db("SELECT * FROM ch_accounts_submissions WHERE id = ?;", (submission_id,), one=True)
    if not row or row['transaction_id'] != MANUAL:
        return None, 'Only accounts filed by hand can be marked as rejected here.'
    if row['status'] != 'ACCEPT':
        return _one(submission_id), None
    _update(submission_id, 'REJECT', 'Filed by hand on the Companies House website, and rejected by Companies House. '
                                     'Correct the accounts and file them again.', [])
    execute_db("""UPDATE company_accounts SET status = 'In Progress', filed_at = NULL, updated_at = datetime('now')
                  WHERE company_id = ? AND period_end = ? AND status = 'Filed';""", (row['company_id'], row['period_end']))
    execute_db("UPDATE companies SET account_status = 'In Progress' WHERE id = ? AND account_status = 'Filed';",
               (row['company_id'],))
    if user:
        from services.smart_intake import log_activity
        log_activity(user, 'ACCOUNTS_REJECTED', 'companies', row['company_id'],
                     f"Accounts to {row['period_end']} (filed by hand) rejected by Companies House")
    return _one(submission_id), None


def _one(sid):
    row = query_db("""SELECT s.*, u.full_name AS created_by_name FROM ch_accounts_submissions s
                      LEFT JOIN users u ON u.id = s.created_by WHERE s.id = ?;""", (sid,), one=True)
    return _row_out(row) if row else None


def _update(sid, status_value, message, rejections):
    execute_db("""UPDATE ch_accounts_submissions SET status = ?, message = ?, rejections_json = ?,
                  updated_at = CURRENT_TIMESTAMP WHERE id = ?;""",
               (status_value, message, json.dumps(rejections), sid))


def status(submission_id, user=None):
    """Ask Companies House how a submission went. Returns (submission, error)."""
    ensure_schema()
    row = query_db("SELECT * FROM ch_accounts_submissions WHERE id = ?;", (submission_id,), one=True)
    if not row:
        return None, 'Submission not found'
    row = dict(row)
    if row['status'] in FINAL or row['status'] in ('ERROR', 'SENDING'):
        return _one(submission_id), None
    creds = _credentials()
    if not (creds['presenter_id'] and creds['presenter_auth']):
        return None, 'The presenter details are missing from the filing settings.'
    try:
        reply = parse_reply(_post(status_xml(creds, row['submission_number'], _transaction_id(), bool(row['gateway_test']))))
    except Exception as exc:
        return None, f'Could not reach Companies House: {exc}'
    execute_db("UPDATE ch_accounts_submissions SET checked_at = CURRENT_TIMESTAMP WHERE id = ?;", (submission_id,))
    if reply['errors']:
        return None, '; '.join(e['text'] for e in reply['errors'] if e['text']) or 'Companies House returned an error.'
    mine = next((s for s in reply['statuses'] if s['submission_number'].upper() == row['submission_number'].upper()),
                reply['statuses'][0] if reply['statuses'] else None)
    if not mine or not mine['status']:
        return _one(submission_id), None
    code = mine['status']
    messages = {
        'ACCEPT': 'Accepted by Companies House.' + (' (Test service: not on the public register.)' if row['gateway_test'] else ''),
        'REJECT': 'Rejected by Companies House. Fix the reasons below and send again.',
        'PENDING': 'Still with Companies House examiners.',
        'PARKED': 'Companies House is waiting for more information: they will contact the presenter.',
    }
    _update(submission_id, code, messages.get(code, f'Companies House status: {code}'), mine['rejections'])
    if code == 'ACCEPT' and not row['gateway_test']:
        _mark_filed(row, user)
    return _one(submission_id), None


def _mark_filed(row, user=None):
    """An accepted live filing: the company's accounts for that period are filed, and the client is told once."""
    company = query_db("SELECT id, user_id FROM companies WHERE id = ?;", (row['company_id'],), one=True)
    if not company:
        return
    accounts_type = 'Dormant' if row.get('kind') == 'dormant' else 'Micro-entity'
    existing = query_db("SELECT id, status FROM company_accounts WHERE company_id = ? AND period_end = ?;",
                        (row['company_id'], row['period_end']), one=True)
    if row.get('transaction_id') == MANUAL:
        note = 'Filed by hand on the Companies House website.'
    else:
        note = f"Filed with Companies House software filing, submission {row['submission_number']}."
    if existing:
        execute_db("""UPDATE company_accounts SET status = 'Filed', accounts_type = ?, period_start = ?,
                      confirmation_number = ?, notes = ?, filed_at = datetime('now'), updated_at = datetime('now')
                      WHERE id = ?;""",
                   (accounts_type, row['period_start'], row['submission_number'], note, existing['id']))
    else:
        execute_db("""INSERT INTO company_accounts (company_id, user_id, period_start, period_end, accounts_type, status,
                      confirmation_number, notes, filed_at, created_at, updated_at)
                      VALUES (?, ?, ?, ?, ?, 'Filed', ?, ?, datetime('now'), datetime('now'), datetime('now'));""",
                   (row['company_id'], company['user_id'] or (user or {}).get('id'), row['period_start'],
                    row['period_end'], accounts_type, row['submission_number'], note))
    execute_db("UPDATE companies SET account_status = 'Filed' WHERE id = ?;", (row['company_id'],))
    if not existing or str(existing.get('status') or '').lower() != 'filed':
        try:
            from services.client_mail import notify_accounts_filed
            notify_accounts_filed(row['company_id'], period_end=row['period_end'],
                                  confirmation=row['submission_number'], triggered_by=(user or {}).get('id'))
        except Exception:
            pass
