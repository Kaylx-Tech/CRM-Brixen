import { useMemo, useState } from 'react'
import { IconDownload, IconPrinter } from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { COST_GROUPS } from './yearEndPlan'
import { analyse } from './bankImport'
import { downloadQuerySheet, querySheetRows } from './querySheet'

/**
 * Year-end filing › the bookkeeping report: what the answers (and the bank statements) add up to, in plain words,
 * before anything is filed: profit and loss, what the company owns and owes on the last day, the director's account and
 * every bank payment by category. The director's OK here is what lets the filing go out.
 */

const money = (v) => `${Number(v) < 0 ? '−' : ''}£${Math.abs(Math.round(Number(v) || 0)).toLocaleString('en-GB')}`
const longDate = (v) => (v ? new Date(`${v}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '')
const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

function sections(p, bankInfo, dormant) {
  const pl = dormant
    ? []
    : [
        ['Sales', p.sales],
        ...(p.otherIncome ? [['Other income', p.otherIncome]] : []),
        ...COST_GROUPS.filter((g) => p.costs[g.key]).map((g) => [g.label, -p.costs[g.key]]),
        ...(p.depreciation ? [['Equipment cost for this year (wear and tear)', -p.depreciation]] : []),
        ['Profit before tax', p.profitBeforeTax, 'total'],
        ['Corporation Tax', -p.taxForYear],
        ['Profit after tax', p.profitAfterTax, 'total'],
        ...(p.dividends ? [['Dividends paid to shareholders', -p.dividends]] : []),
      ]
  const taxOwed = p.oldTaxOwed + p.taxOwedAtEnd
  const bs = [
    ...(p.fixedAssets ? [['Equipment (after wear and tear)', p.fixedAssets]] : []),
    ['Money in the bank', p.cash],
    ...(p.customersOwe ? [['Owed to the company by customers and others', p.customersOwe]] : []),
    ...(p.directorOwes ? [['Owed to the company by the director', p.directorOwes]] : []),
    ...(p.taxRefundDue ? [['Corporation Tax to get back from HMRC', p.taxRefundDue]] : []),
    ...(p.unpaidShares ? [['Shares not yet paid for', p.unpaidShares]] : []),
    ...(p.billsUnpaid ? [['Bills and loans the company still owes', -p.billsUnpaid]] : []),
    ...(p.directorOwed ? [['Owed by the company to the director', -p.directorOwed]] : []),
    ...(taxOwed ? [['Corporation Tax still to pay', -taxOwed]] : []),
    ['What the company is worth', p.netAssets, 'total'],
    ['Made up of: shares', p.shareCapital],
    ['and profits kept in the company', p.netAssets - p.shareCapital],
  ]
  const director = [
    ...(bankInfo?.directorOut ? [['Taken out by the director this year (bank)', -bankInfo.directorOut]] : []),
    ...(bankInfo?.directorIn ? [['Put in by the director this year (bank)', bankInfo.directorIn]] : []),
    [p.directorOwes ? 'Director owes the company at the year end' : 'Company owes the director at the year end', p.directorOwes ? -p.directorOwes : p.directorOwed, 'total'],
  ]
  return { pl, bs, director }
}

function Table({ rows }) {
  return (
    <div className="divide-y rounded-xl border text-sm">
      {rows.map(([label, v, kind], i) => (
        <div key={i} className={`flex justify-between gap-3 px-3 py-2 ${kind === 'total' ? 'bg-muted/30 font-semibold' : ''}`}>
          <span>{label}</span>
          <span className="tabular-nums">{money(v)}</span>
        </div>
      ))}
    </div>
  )
}

function printReport({ company, pre, a, s, sheet, dormant }) {
  const table = (rows) =>
    `<table>${rows.map(([l, v, k]) => `<tr class="${k || ''}"><td>${esc(l)}</td><td class="n">${esc(money(v))}</td></tr>`).join('')}</table>`
  const side = (title, list) =>
    `<h3>${esc(title)}</h3><table><tr class="total"><td>Description</td><td class="n">Amount</td><td>Analysis</td><td>Bank</td></tr>${list
      .map((r) => `<tr><td>${esc(r.description)}</td><td class="n">${esc(r.amount.toFixed(2))}</td><td>${esc(r.analysis)}</td><td>${esc(r.currency)}</td></tr>`)
      .join('')}</table>`
  const bank = sheet ? `<h2>Query sheet</h2>${side('Payments', sheet.payments)}${side('Receipts', sheet.receipts)}` : ''
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Bookkeeping report · ${esc(company)}</title><style>
    body{font:14px/1.45 system-ui,sans-serif;max-width:760px;margin:32px auto;padding:0 16px;color:#111}h1{font-size:22px;margin:0}
    h2{font-size:16px;margin:28px 0 8px}h3{font-size:14px;margin:16px 0 4px;display:flex;justify-content:space-between}
    table{width:100%;border-collapse:collapse}td{padding:6px 4px;border-bottom:1px solid #e5e5e5}.n{text-align:right;white-space:nowrap}
    tr.total td{font-weight:600;background:#f6f6f6}.muted{color:#666}@media print{body{margin:0}}</style></head><body>
    <h1>${esc(company)}</h1><p class="muted">Bookkeeping report for ${esc(longDate(pre.period_start))} to ${esc(longDate(pre.period_end))}${
      a.director ? ` · prepared for ${esc(a.director)}` : ''
    }</p>
    ${dormant ? '<p>The company did no business this year (dormant).</p>' : `<h2>Profit and loss</h2>${table(s.pl)}`}
    <h2>On ${esc(longDate(pre.period_end))}, the last day of the year</h2>${table(s.bs)}
    <h2>The director’s account</h2>${table(s.director)}${bank}
    <script>window.onload=()=>window.print()</script></body></html>`
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
  window.open(url, '_blank', 'noopener')
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}

export default function BookkeepingReport({ company, pre, a, p, dormant, bankState, bankInfo, stops, approved, onApprove, noTaxReturn, short }) {
  const s = sections(p, bankInfo, dormant)
  const [all, setAll] = useState(!short)
  const sheet = useMemo(() => {
    // a filing carried on another day has the totals per payee, not the statement files
    const saved = bankState?.summary
    const same = saved?.periodStart === pre.period_start && saved?.periodEnd === pre.period_end
    const r = same ? saved : bankState?.files?.length ? analyse(bankState.files, pre.period_start, pre.period_end, bankState.rules) : bankState?.summary
    return r ? querySheetRows(r.groups, bankState.choices || {}, bankState.comments || {}) : null
  }, [bankState, pre.period_start, pre.period_end])
  const period = `${longDate(pre.period_start)} to ${longDate(pre.period_end)}`

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-lg font-semibold tracking-tight">{short ? 'Check the figures' : 'Your bookkeeping report'}</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {longDate(pre.period_start)} to {longDate(pre.period_end)}. {short ? 'Show these to the director. If something looks wrong, go Back.' : 'Read it through: if anything looks wrong, go Back and change the answer.'}
          </p>
        </div>
        <Button type="button" variant="outline" onClick={() => printReport({ company, pre, a, s, sheet, dormant })}>
          <IconPrinter className="size-4" /> Print or save as PDF
        </Button>
      </div>

      {short && (
        <div className="space-y-2">
          <Table
            rows={[
              ['Money earned', p.sales + p.otherIncome],
              ['Money spent', -(p.costTotal + p.depreciation)],
              ['Profit', p.profitBeforeTax, 'total'],
              [`Corporation Tax on it${p.taxStillOwed && p.due?.payTax ? ` (pay HMRC by ${longDate(p.due.payTax)})` : ''}`, p.taxForYear],
              ['In the bank on the last day', p.cash],
              ['What the company is worth', p.netAssets, 'total'],
            ]}
          />
          <Button type="button" size="sm" variant="ghost" onClick={() => setAll((x) => !x)} aria-expanded={all}>
            {all ? 'Hide the details' : 'Show every detail'}
          </Button>
        </div>
      )}

      {all && <>
      {dormant ? (
        <p className="rounded-xl border p-3 text-sm">The company did no business this year (dormant).</p>
      ) : (
        <div className="space-y-2">
          <p className="text-sm font-medium">Profit and loss</p>
          <Table rows={s.pl} />
        </div>
      )}
      <div className="space-y-2">
        <p className="text-sm font-medium">On {longDate(pre.period_end)}, the last day of the year</p>
        <Table rows={s.bs} />
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium">The director’s account</p>
        <Table rows={s.director} />
      </div>

      {sheet && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium">Query sheet: bank payments and receipts</p>
            <Button type="button" size="sm" variant="outline" onClick={() => downloadQuerySheet(company, period, sheet)}>
              <IconDownload className="size-4" /> Download (Excel)
            </Button>
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            {[
              ['Payments', sheet.payments],
              ['Receipts', sheet.receipts],
            ].map(([title, list]) => (
              <div key={title} className="overflow-hidden rounded-xl border text-sm">
                <div className="grid grid-cols-[1fr_6.5rem_9rem] gap-2 bg-muted/50 px-3 py-2 text-xs font-medium">
                  <span>{title}</span>
                  <span className="text-right">Amount</span>
                  <span>Analysis</span>
                </div>
                <div className="max-h-72 divide-y overflow-y-auto">
                  {list.map((r) => (
                    <div key={r.key} className="grid grid-cols-[1fr_6.5rem_9rem] gap-2 px-3 py-1.5">
                      <span className="truncate" title={r.description}>
                        {r.description}
                      </span>
                      <span className="text-right tabular-nums">
                        {r.amount < 0 ? '−' : ''}
                        {r.currency === 'GBP' ? '£' : `${r.currency} `}
                        {Math.abs(r.amount).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                      <span className="truncate text-muted-foreground">{r.analysis || '—'}</span>
                    </div>
                  ))}
                  {!list.length && <p className="px-3 py-2 text-muted-foreground">None</p>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      </>}

      {short ? stops.map((t) => (
        <p key={t} className="rounded-xl border border-red-300/60 bg-red-50 p-3 text-sm text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200">
          {t}
        </p>
      )) : stops.length > 0 ? (
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          {stops.length} {stops.length === 1 ? 'thing needs' : 'things need'} sorting out before filing: they are listed on the next screen.
        </p>
      ) : null}

      <label className="flex items-start gap-2.5 rounded-xl border p-3 text-sm">
        <Checkbox checked={approved} onCheckedChange={(v) => onApprove(!!v)} className="mt-0.5" />
        <span>
          {short ? (
            <>The director{a.director ? ` (${a.director})` : ''} has seen these figures and says they are right.</>
          ) : (
            <>
              I have checked this report and the figures are right. As director{a.director ? ` (${a.director})` : ''}, I approve these accounts{noTaxReturn ? '' : ' and the tax return'} to be filed.
            </>
          )}{' '}
          <span className="text-muted-foreground">The director is responsible for them, not the software.</span>
        </span>
      </label>
    </div>
  )
}
