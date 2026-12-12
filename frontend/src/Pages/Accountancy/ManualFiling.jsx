import { useState } from 'react'
import { IconCheck, IconCopy, IconExternalLink, IconLoader2 } from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { apiRequest } from '@/lib/api'
import { toastFail } from '@/lib/toastActions'
import { Field } from './FilingFields'
import { BS_ROWS, gbp, num, totals } from './filingShared'

/**
 * Year-end filing (guided) › "I will file it myself": the finished figures in the order of the balance sheet, to copy
 * into Companies House's own website (WebFiling), then a button that records the accounts as filed
 * (backend record_manual in services/ch_accounts_filing.py). Nothing is sent from here.
 */

const WEBFILING = 'https://www.gov.uk/file-your-company-annual-accounts'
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
export default function ManualFiling({ companyId, ch, onCancel, onFiled }) {
  const [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')

  const neverTraded = ch.kind === 'dormant' && ch.never_traded
  const prior = !!(ch.prior_start && ch.prior_end)
  const sides = [ch.current || {}, ...(prior ? [ch.prior || {}] : [])]
  const worked = sides.map((v) => totals(v))
  const amount = (i, r) => (r.total ? worked[i][r.key] : num(sides[i][r.key]))
  // a company that never traded has a very short form: only the lines that hold something
  const rows = BS_ROWS.filter((r) => !neverTraded || ['net_assets', 'equity'].includes(r.key) || (!r.total && sides.some((_, i) => amount(i, r))))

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
        <p className="text-base font-semibold">File it yourself at Companies House</p>
        <p className="text-muted-foreground">Nothing is sent from here. You type these figures on the Companies House website, which is free.</p>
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
        </Step>
        <Step no={3} title="Copy the balance sheet (whole pounds)">
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full">
              <thead className="border-b bg-muted/30 text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-1.5" />
                  <th className="px-3 py-1.5 text-right font-medium">This year £</th>
                  {prior && <th className="px-3 py-1.5 text-right font-medium">Last year £</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key} className={`border-b last:border-0 ${r.total ? 'bg-muted/20 font-semibold' : ''}`}>
                    <td className="px-3 py-1.5">{neverTraded && r.key === 'current_assets' ? 'Cash at bank and in hand' : r.label}</td>
                    {sides.map((_, i) => (
                      <td key={i} className="px-1.5 py-1.5 text-right">
                        <Copy value={amount(i, r)} shown={gbp(amount(i, r))} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">The website may word a line a little differently. Amounts in brackets are negative; it works out most totals itself, and they should match these.</p>
        </Step>
        <Step no={4} title="Submit there, then tell us here">
          <Field label="Confirmation or submission number (from the Companies House screen or email)">
            <Input value={confirmation} onChange={(e) => setConfirmation(e.target.value)} maxLength={60} autoComplete="off" />
          </Field>
          <p className="text-muted-foreground">The company is then marked as filed and the client is told. If Companies House rejects them later, open “File at Companies House” for this company and press “It was rejected”.</p>
        </Step>
      </ol>
      {problem && <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive">{problem}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" onClick={onCancel} disabled={busy}>
          Not now
        </Button>
        <Button onClick={record} disabled={busy}>
          {busy ? <IconLoader2 className="size-4 animate-spin" /> : <IconCheck className="size-4" />} I have filed it
        </Button>
      </div>
    </div>
  )
}
