"""Accountancy: companies with an open order for their accounts ("Annual Accounts", "Dormant accounts filing" …).

They come first in Company Accounts and in the company list of File Accounts, until the order is completed or the
accounts are filed here after the order came in.
"""
import json
import re

from db import query_db

CLOSED = ('Completed', 'Cancelled', 'Refunded', 'Draft')
# As companies name these services. "Accounts" alone is not enough: bank, PayPal or Stripe accounts are other work.
_KINDS = (r'annual|yearly|year[\s-]*end|final|statutory|dormant|micro[\s-]*entity|abridged|unaudited|full|small\s+company'
          r'|limited\s+company|ltd(\s+company)?|companies\s+house')
ACCOUNTS_SERVICE = re.compile(
    rf'\b({_KINDS})\s+(company\s+)?accounts?\b'
    r'|\baccounts\s*(&|and|\+)\s*(corporation\s+|company\s+)?(tax|ct\s*600)'
    r'|\b(company\s+)?accounts\s+(filing|submission|preparation)\b'
    r'|\b(file|filing|submit|submission|prepare|preparation)\s+(of\s+)?(your\s+|the\s+)?(company\s+)?accounts\b'
    r'|\bdormant\s+(company\s+)?(filing|return|submission)', re.I)
_OTHER = re.compile(r'\b(bank\w*|paypal|stripe|wise|payoneer|ebay|amazon|merchant|seller|hmrc|gateway)\s+accounts?\b', re.I)


def is_accounts_service(name):
    return bool(ACCOUNTS_SERVICE.search(_OTHER.sub(' ', str(name or ''))))


def _companies_of(order):
    """Every company on the order: its own, then the others picked on the order form."""
    ids = [order.get('company_id')]
    try:
        values = json.loads(order.get('order_form_values_json') or '{}')
        linked = values.get('linked_companies') if isinstance(values, dict) else None
        ids += [c.get('company_id') for c in linked or [] if isinstance(c, dict)]
    except (TypeError, ValueError, AttributeError):
        pass
    return {int(i) for i in ids if str(i or '').isdigit()}


def open_orders():
    """{company id: {'id', 'number', 'service', 'status', 'ordered_at'}}: the oldest open accounts order of each."""
    marks = ','.join('?' * len(CLOSED))
    orders = query_db(f"""
        SELECT id, order_number, service_name, status, company_id, order_form_values_json, created_at
        FROM orders WHERE COALESCE(is_draft, 0) = 0 AND status NOT IN ({marks}) ORDER BY id;""", CLOSED) or []
    if not orders:
        return {}
    lines = {}
    for li in query_db(f"""
            SELECT li.order_id, li.product_name, li.fulfillment_status
            FROM order_line_items li JOIN orders o ON o.id = li.order_id
            WHERE COALESCE(o.is_draft, 0) = 0 AND o.status NOT IN ({marks}) ORDER BY li.id;""", CLOSED) or []:
        lines.setdefault(li['order_id'], []).append(li)
    filed = {}
    for f in query_db("""SELECT company_id, MAX(filed_at) AS at FROM company_accounts
                         WHERE status IN ('Filed', 'Submitted') GROUP BY company_id;""") or []:
        filed[f['company_id']] = str(f['at'] or '')

    out = {}
    for o in orders:
        ours = [li for li in lines.get(o['id'], []) if is_accounts_service(li['product_name'])]
        if ours:  # the order's own list says whether this part is done
            service = next((li['product_name'] for li in ours
                            if li['fulfillment_status'] not in ('Completed', 'Cancelled')), None)
        else:
            service = o['service_name'] if is_accounts_service(o['service_name']) else None
        if not service:
            continue
        for company_id in _companies_of(o):
            if company_id in out or filed.get(company_id, '') > str(o['created_at'] or ''):
                continue
            out[company_id] = {'id': o['id'], 'number': o['order_number'], 'service': service, 'status': o['status'],
                               'ordered_at': str(o['created_at'] or '')[:10]}
    return out
