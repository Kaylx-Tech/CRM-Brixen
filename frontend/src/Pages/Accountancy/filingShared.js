import { IconAlertTriangle, IconCircleCheck, IconClockHour4, IconLoader2 } from '@tabler/icons-react'

/** Constants and helpers shared by the Companies House and HMRC filing screens (ChFiling.jsx, Ct600Filing.jsx). */

/**
 * Software filing (sending to Companies House and HMRC from here) is launching soon: until then its menu options are
 * hidden and File accounts offers only manual filing. Turn this on to bring the options back.
 */
export const SOFTWARE_FILING = false

export const BS_ROWS = [
  { key: 'called_up_not_paid', label: 'Called up share capital not paid' },
  { key: 'fixed_assets', label: 'Fixed assets' },
  { key: 'current_assets', label: 'Current assets' },
  { key: 'prepayments', label: 'Prepayments and accrued income' },
  { key: 'creditors_within', label: 'Creditors: due within one year', minus: true },
  { key: 'net_current', label: 'Net current assets (liabilities)', total: true },
  { key: 'total_less_current', label: 'Total assets less current liabilities', total: true },
  { key: 'creditors_after', label: 'Creditors: due after more than one year', minus: true },
  { key: 'provisions', label: 'Provisions for liabilities', minus: true },
  { key: 'accruals', label: 'Accruals and deferred income', minus: true },
  { key: 'net_assets', label: 'Net assets (liabilities)', total: true },
  { key: 'equity', label: 'Capital and reserves' },
]
export const PL_ROWS = [
  { key: 'turnover', label: 'Turnover' },
  { key: 'other_income', label: 'Other income' },
  { key: 'raw_materials', label: 'Cost of raw materials and consumables', minus: true },
  { key: 'staff_costs', label: 'Staff costs', minus: true },
  { key: 'depreciation', label: 'Depreciation and amounts written off', minus: true },
  { key: 'other_charges', label: 'Other charges', minus: true },
  { key: 'tax', label: 'Tax', minus: true },
]

export const num = (v) => {
  const t = String(v ?? '').replace(/[£,\s]/g, '')
  if (!t) return 0
  const neg = /^\(.*\)$/.test(t)
  const n = Math.round(Number(t.replace(/[()]/g, '')))
  return Number.isFinite(n) ? (neg ? -n : n) : NaN
}
export const gbp = (n) => (Number.isNaN(n) ? '—' : n < 0 ? `(${Math.abs(n).toLocaleString('en-GB')})` : n.toLocaleString('en-GB'))

export function totals(v = {}) {
  const g = (k) => num(v[k])
  const net_current = g('current_assets') + g('prepayments') - g('creditors_within')
  const total_less_current = g('called_up_not_paid') + g('fixed_assets') + net_current
  const net_assets = total_less_current - g('creditors_after') - g('provisions') - g('accruals')
  return { net_current, total_less_current, net_assets }
}

/** Companies that ordered their accounts first (the oldest order on top), then everyone else as before. */
export function orderedFirst(all) {
  const ordered = all.filter((c) => c.accounts_order).sort((a, b) => a.accounts_order.id - b.accounts_order.id)
  return { ordered, others: all.filter((c) => !c.accounts_order) }
}

export const STATUS = {
  PENDING: { label: 'With Companies House', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300', icon: IconClockHour4 },
  PARKED: { label: 'Parked', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300', icon: IconClockHour4 },
  ACCEPT: { label: 'Accepted', cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300', icon: IconCircleCheck },
  REJECT: { label: 'Rejected', cls: 'bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300', icon: IconAlertTriangle },
  ERROR: { label: 'Not sent', cls: 'bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300', icon: IconAlertTriangle },
  SENDING: { label: 'Sending', cls: 'bg-muted text-muted-foreground', icon: IconLoader2 },
}

export const when = (v) =>
  v ? new Date(String(v).replace(' ', 'T') + 'Z').toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''
