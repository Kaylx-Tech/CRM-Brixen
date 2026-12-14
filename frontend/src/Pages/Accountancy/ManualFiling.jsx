import { useState } from 'react'
import { IconCheck, IconCopy, IconExternalLink, IconLoader2, IconPrinter } from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { apiRequest } from '@/lib/api'
import { toastFail } from '@/lib/toastActions'
import { Field } from './FilingFields'
import { BS_ROWS, gbp, num, totals } from './filingShared'

/**
 * File accounts › Manual filing, and "I will file it myself" in the guided filing: the finished figures laid out and
 * worded like the Companies House website (WebFiling) to copy into it, then a button that records the accounts as filed
 * (backend record_manual in services/ch_accounts_filing.py). Nothing is sent from here.
 */

const WEBFILING = 'https://www.gov.uk/file-your-company-annual-accounts'
// the lines as the website words them (its micro-entity balance sheet)
const WORDING = {
  current_assets: 'Current assets',
  creditors_within: 'Creditors: amounts falling due within one year',
  creditors_after: 'Creditors: amounts falling due after more than one year',
  net_assets: 'Total net assets (liabilities)',
}
const longDate = (v) => (v ? new Date(`${v}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '')
const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

/** The same page on paper (or as a PDF), to keep or to send to the client. */
function printAccounts({ ch, title, years, lines, employees }) {
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)} · ${esc(ch.company_name)}</title><style>
    body{font:14px/1.5 system-ui,sans-serif;max-width:700px;margin:32px auto;padding:0 16px;color:#111}h1{font-size:20px;margin:0}h2{font-size:16px;margin:24px 0 8px}
    table{width:100%;border-collapse:collapse}td,th{padding:6px 4px;border-bottom:1px solid #e5e5e5;text-align:left}.n{text-align:right;white-space:nowrap}tr.total td{font-weight:600}</style></head><body>
    <p>Registered number ${esc(ch.company_number)}</p><h1>${esc(ch.company_name)}</h1><h2>${esc(title)} as at ${esc(longDate(ch.period_end))}</h2>
    <table><tr><th></th>${years.map((y) => `<th class="n">${esc(y)} £</th>`).join('')}</tr>${lines
      .map((l) => `<tr class="${l.total ? 'total' : ''}"><td>${esc(l.label)}</td>${l.shown.map((v) => `<td class="n">${esc(v)}</td>`).join('')}</tr>`)
      .join('')}</table>
    ${employees ? `<p>Average number of employees: ${esc(employees)}</p>` : ''}
    <p>Approved by the board on ${esc(longDate(ch.approval_date))}<br>${esc(ch.director)}, Director</p>
    <script>window.onload=()=>window.print()</script></body></html>`
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
  window.open(url, '_blank', 'noopener')
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}

const ukDate = (v) => (v ? String(v).split('-').reverse().join('/') : '')

/** A value that copies itself when pressed. */
function Copy({ value, shown }) {
  const [done, setDone] = useState(false)
  if (value === '' || value == null) return <span className="text-muted-foreground">—</span>
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(String(value))
      setDone(true)
      setTimeout(() => setDone(false), 1200)
    } catch {
      toastFail(undefined, 'Could not copy: select the number and copy it by hand.')
    }
  }
  return (
    <button type="button" onClick={copy} title="Copy" className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 font-medium tabular-nums hover:bg-muted">
      {shown ?? value}
      {done ? <IconCheck className="size-3.5 text-emerald-600" /> : <IconCopy className="size-3.5 text-muted-foreground" />}
    </button>
  )
}

function Step({ no, title, children }) {
  return (
    <li className="flex gap-3">
      <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">{no}</span>
      <div className="min-w-0 flex-1 space-y-2">
        <p className="font-medium">{title}</p>
        {children}
      </div>
    </li>
  )
}

/** ch: the accounts as the software would send them (yearEndPlan). */
export default function ManualFiling({ companyId, ch, canRecord, onCancel, onFiled }) {
  const [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')

  const neverTraded = ch.kind === 'dormant' && ch.never_traded
  const prior = !!(ch.prior_start && ch.prior_end)
  const sides = [ch.current || {}, ...(prior ? [ch.prior || {}] : [])]
  const worked = sides.map((v) => totals(v))
  const amount = (i, r) => (r.total ? worked[i][r.key] : num(sides[i][r.key]))
  // only the lines that hold something, and the totals (a company that never traded has a very short form)
  const rows = BS_ROWS.filter((r) => ['net_assets', 'equity'].includes(r.key) || (r.total && !neverTraded) || (!r.total && sides.some((_, i) => amount(i, r))))
  const label = (r) => (neverTraded && r.key === 'current_assets' ? 'Cash at bank and in hand' : WORDING[r.key] || r.label)
  // what is owed is printed in brackets, as on the website
  const shown = (i, r) => gbp(r.minus && amount(i, r) ? -amount(i, r) : amount(i, r))
  const title = neverTraded ? 'Dormant Balance Sheet' : 'Micro-entity Balance Sheet'
  // two year ends in one calendar year (a short period) need the full date to tell them apart
  const ends = [ch.period_end, ...(prior ? [ch.prior_end] : [])]
  const years = new Set(ends.map((d) => d.slice(0, 4))).size === ends.length ? ends.map((d) => d.slice(0, 4)) : ends.map(ukDate)

  const details = [
    ['Company number', ch.company_number],
    ['Company authentication code', ch.auth_code],
    ['Accounts start', ukDate(ch.period_start)],
    ['Accounts end (year end)', ukDate(ch.period_end)],
    ['Date the director approved them', ukDate(ch.approval_date)],
    ['Director signing', ch.director],
    ...(neverTraded ? [] : [['Average number of employees', String(ch.employees ?? 0)], ...(prior ? [['Employees last year', String(ch.prior_employees ?? 0)]] : [])]),
  ]

  const record = async () => {
    setBusy(true)
    setProblem('')
    const res = await apiRequest(`/admin/accountancy/${companyId}/ch-filing/manual`, {
      method: 'POST',
      body: { ...ch, confirmation_number: confirmation },
      label: 'Filed by hand',
      silent: true,
    })
    setBusy(false)
    if (!res.ok) {
      setProblem(res.reason || 'Not saved')
      return
    }
    onFiled(res.data.data.submission)
  }

  return (
    <div className="space-y-4 rounded-xl border p-4 text-sm">
      <div>
        <p className="text-base font-semibold">Now file it on the Companies House website</p>
        <p className="text-muted-foreground">Keep this page open next to it. Press a number here to copy it, then paste it there. The website is free.</p>
      </div>
      <ol className="space-y-4">
        <Step no={1} title="Open the Companies House website and sign in">
          <Button variant="outline" size="sm" render={<a href={WEBFILING} target="_blank" rel="noopener noreferrer" />} nativeButton={false}>
            <IconExternalLink className="size-4" /> Open Companies House
          </Button>
          <p className="text-muted-foreground">
            Choose <strong className="text-foreground">{neverTraded ? 'Dormant company accounts' : 'Micro-entity accounts'}</strong>.
            {ch.kind === 'dormant' && !neverTraded && ' Their dormant form is only for a company that has never traded, so this one uses the micro-entity form.'}
          </p>
        </Step>
        <Step no={2} title="Copy these details">
          <div className="divide-y rounded-lg border">
            {details.map(([label, value]) => (
              <div key={label} className="flex flex-wrap items-center justify-between gap-x-4 px-3 py-1.5">
                <span className="text-muted-foreground">{label}</span>
                <Copy value={value} />
              </div>
            ))}
          </div>
          {!ch.auth_code && <p className="text-xs text-muted-foreground">The authentication code is not saved here. It is in the letter Companies House posted to the company: ask the client.</p>}
        </Step>
        <Step no={3} title={`${title} as at ${longDate(ch.period_end)}`}>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full">
              <thead className="border-b bg-muted/30 text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-1.5" />
                  {years.map((y) => (
                    <th key={y} className="px-3 py-1.5 text-right font-medium">
                      {y} £
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key} className={`border-b last:border-0 ${r.total ? 'bg-muted/20 font-semibold' : ''}`}>
                    <td className="px-3 py-1.5">{label(r)}</td>
                    {sides.map((_, i) => (
                      <td key={i} className="px-1.5 py-1.5 text-right">
                        <Copy value={amount(i, r)} shown={shown(i, r)} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            Leave every other box empty.{rows.some((r) => r.minus) && ' Creditors are shown in brackets but copied without a minus.'} The totals on the website should match these.
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              printAccounts({
                ch,
                title,
                years,
                lines: rows.map((r) => ({ label: label(r), total: r.total, shown: sides.map((_, i) => shown(i, r)) })),
                employees: neverTraded ? '' : `${ch.employees ?? 0}${prior ? ` (last year ${ch.prior_employees ?? 0})` : ''}`,
              })
            }
          >
            <IconPrinter className="size-4" /> Print or save as PDF
          </Button>
        </Step>
        <Step no={4} title="Submit there, then tell us here">
          <Field label="Confirmation or submission number (from the Companies House screen or email)">
            <Input value={confirmation} onChange={(e) => setConfirmation(e.target.value)} maxLength={60} autoComplete="off" placeholder="e.g. 120-123456" />
          </Field>
          <p className="text-muted-foreground">The company is then marked as filed and the client is told. If Companies House rejects them later, open “File Accounts” for this company and press “It was rejected”.</p>
        </Step>
      </ol>
      {problem && <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive">{problem}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {onCancel && (
          <Button variant="outline" onClick={onCancel} disabled={busy}>
            Not now
          </Button>
        )}
        <Button onClick={record} disabled={busy || !canRecord}>
          {busy ? <IconLoader2 className="size-4 animate-spin" /> : <IconCheck className="size-4" />} I have filed it
        </Button>
      </div>
    </div>
  )
}
