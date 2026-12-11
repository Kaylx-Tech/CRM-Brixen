import { useCallback, useEffect, useRef, useState } from 'react'
import { IconCopy, IconEye, IconLoader2, IconRefresh, IconSend, IconSettings } from '@tabler/icons-react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { PasswordInput } from '@/components/ui/password-input'
import { apiRequest } from '@/lib/api'
import { toastDone, toastFail } from '@/lib/toastActions'
import { BS_ROWS, PL_ROWS, STATUS, gbp, num, totals, when } from './filingShared'
import { Field, MoneyTable } from './FilingFields'

/**
 * Accountancy › Company Tax Return (CT600) to HMRC (backend services/hmrc_ct600_filing.py): the accounts (typed, or
 * copied from the Companies House filing), a short tax computation worked out on the server as you type, the
 * declaration, then the return with the accounts and computation iXBRL sent through Corporation Tax online.
 */

const COMP_ROWS = [
  { key: 'profit_before_tax', label: 'Profit before tax per the accounts', hint: 'From the profit and loss account; change it if needed.' },
  { key: 'depreciation', label: 'Add back: depreciation' },
  { key: 'entertaining', label: 'Add back: client entertaining' },
  { key: 'other_additions', label: 'Add back: other disallowable expenses' },
  { key: 'income_not_taxable', label: 'Deduct: income that is not trading income' },
  { key: 'other_deductions', label: 'Deduct: other allowable deductions' },
  { key: 'capital_allowances', label: 'Capital allowances (AIA and writing down allowances)' },
  { key: 'losses_brought_forward', label: 'Trading losses brought forward' },
]

const EXPORTS = [
  ['services', 'Services'],
  ['goods', 'Goods'],
  ['both', 'Goods and services'],
  ['neither', 'Neither'],
  ['', 'Not answered'],
]

const pounds = (v) => {
  const n = Number(v)
  return Number.isFinite(n) ? `£${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—'
}
const whole = (v) => `£${Number(v || 0).toLocaleString('en-GB')}`

/** Corporation Tax online login: Government Gateway user, vendor ID and product HMRC recognised. Admins only. */
export function Ct600SettingsDialog({ open, onClose, onSaved }) {
  const [s, setS] = useState(null)
  const [password, setPassword] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    apiRequest('/admin/accountancy/hmrc-settings', { label: 'HMRC filing account', silent: true }).then((res) =>
      setS(res.ok ? res.data.data.settings : { user_id: '', vendor_id: '', product: '', version: '1.0', sender: 'Agent', email: '', live: false }),
    )
  }, [open])

  const save = async () => {
    setSaving(true)
    const res = await apiRequest('/admin/accountancy/hmrc-settings', {
      method: 'PUT',
      silent: true,
      label: 'HMRC filing account',
      body: { ...s, password },
    })
    setSaving(false)
    if (!res.ok) return toastFail(undefined, res.reason || 'Not saved')
    toastDone(undefined, 'HMRC filing account saved')
    onSaved?.(res.data.data.settings)
    onClose()
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>HMRC Corporation Tax filing account</DialogTitle>
          <DialogDescription>
            The Government Gateway login your firm files Company Tax Returns with, and the vendor ID HMRC gives software it
            recognises. Use the test service until HMRC has approved your test returns.
          </DialogDescription>
        </DialogHeader>
        {!s ? (
          <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <IconLoader2 className="size-4 animate-spin" /> Loading…
          </p>
        ) : (
          <div className="grid gap-4">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Government Gateway user ID">
                <Input value={s.user_id} onChange={(e) => setS({ ...s, user_id: e.target.value })} autoComplete="off" />
              </Field>
              <Field label="Filing as">
                <div className="flex gap-2">
                  {['Agent', 'Company'].map((k) => (
                    <Button key={k} type="button" size="sm" variant={s.sender === k ? 'default' : 'outline'} onClick={() => setS({ ...s, sender: k })}>
                      {k}
                    </Button>
                  ))}
                </div>
              </Field>
            </div>
            <Field label="Government Gateway password" hint={s.has_password ? 'Saved. Leave empty to keep it, or type a new one to replace it.' : 'Not saved yet.'}>
              <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
            </Field>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Vendor ID" hint="4 digits, from HMRC">
                <Input inputMode="numeric" value={s.vendor_id} onChange={(e) => setS({ ...s, vendor_id: e.target.value })} />
              </Field>
              <Field label="Product name">
                <Input value={s.product} onChange={(e) => setS({ ...s, product: e.target.value })} />
              </Field>
              <Field label="Version">
                <Input value={s.version} onChange={(e) => setS({ ...s, version: e.target.value })} />
              </Field>
            </div>
            <Field label="Email for HMRC's confirmation (optional)">
              <Input type="email" value={s.email} onChange={(e) => setS({ ...s, email: e.target.value })} />
            </Field>
            <label className="flex items-start gap-2.5 rounded-xl border p-3 text-sm">
              <Checkbox checked={!!s.live} onCheckedChange={(v) => setS({ ...s, live: !!v })} className="mt-0.5" />
              <span>
                <span className="font-medium">Live filing</span>
                <span className="block text-xs text-muted-foreground">Off: returns go to HMRC's test service and nothing is filed.</span>
              </span>
            </label>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={!s || saving}>
            {saving && <IconLoader2 className="size-4 animate-spin" />} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Summary({ sum, dormant }) {
  if (!sum) return null
  const line = (label, value, strong) => (
    <div className={`flex justify-between gap-4 py-1 ${strong ? 'border-t font-semibold' : ''}`}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  )
  if (dormant) {
    return <div className="rounded-xl border bg-muted/20 p-3 text-sm">Dormant company: no profits, no tax. The return goes with the dormant accounts.</div>
  }
  return (
    <div className="rounded-xl border bg-muted/20 p-3 text-sm">
      {line('Adjusted trading profit (after capital allowances)', whole(sum.after_ca))}
      {sum.losses_used > 0 && line('Less losses brought forward', `(${whole(sum.losses_used)})`)}
      {line('Profits chargeable to Corporation Tax', whole(sum.chargeable), true)}
      {(sum.years || []).map((y) => (
        <div key={y.fy}>
          {line(`FY${y.fy} (${y.days} days): ${whole(y.profit)} at ${Number(y.rate)}%`, pounds(y.tax))}
          {Number(y.marginal_relief) > 0 && line(`Marginal relief (limits £${Number(y.upper_limit).toLocaleString('en-GB')})`, `(${pounds(y.marginal_relief)})`)}
        </div>
      ))}
      {line('Corporation Tax payable', pounds(sum.tax_payable), true)}
      {Number(sum.tax_already_paid) > 0 && line('Already paid', `(${pounds(sum.tax_already_paid)})`)}
      {Number(sum.overpaid) > 0 ? line('Overpaid (repayment due)', pounds(sum.overpaid), true) : Number(sum.tax_already_paid) > 0 && line('Still to pay', pounds(sum.outstanding), true)}
      {sum.loss_arising > 0 && <p className="mt-1 text-xs text-muted-foreground">Trading loss this period: {whole(sum.loss_arising)}, carried forward.</p>}
    </div>
  )
}

/** One company's Company Tax Return: fill in, check, preview, send, and follow HMRC's answer. */
export default function Ct600FilingDialog({ open, onClose, company, canSubmit, canEditSettings }) {
  const companyId = company?.id
  const [form, setForm] = useState(null)
  const [settings, setSettings] = useState(null)
  const [subs, setSubs] = useState([])
  const [hasCh, setHasCh] = useState(false)
  const [showPrior, setShowPrior] = useState(false)
  const [sum, setSum] = useState(null)
  const [problems, setProblems] = useState([])
  const [busy, setBusy] = useState('')
  const [confirmLive, setConfirmLive] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const calcTimer = useRef(null)

  const load = useCallback(() => {
    apiRequest(`/admin/accountancy/${companyId}/ct600`, { label: 'Company Tax Return' }).then((res) => {
      if (!res.ok) return
      const d = res.data.data
      const p = d.prefill || {}
      const accounts = { current: {}, prior: {}, pl: {}, pl_prior: {}, ...(p.accounts || {}) }
      setForm({ comp: {}, ...p, accounts })
      setShowPrior(!!(accounts.prior_start && accounts.prior_end))
      setSettings(d.settings)
      setSubs(d.submissions || [])
      setHasCh(!!d.has_companies_house_accounts)
    })
  }, [companyId])

  useEffect(() => {
    if (open && companyId) load()
  }, [open, companyId, load])

  const payload = useCallback(() => {
    if (!form) return null
    const accounts = { ...form.accounts }
    if (!showPrior) {
      accounts.prior_start = ''
      accounts.prior_end = ''
    }
    return { ...form, accounts }
  }, [form, showPrior])

  // the server works the tax out as the team types
  useEffect(() => {
    const body = payload()
    if (!body || !companyId) return undefined
    clearTimeout(calcTimer.current)
    calcTimer.current = setTimeout(() => {
      apiRequest(`/admin/accountancy/${companyId}/ct600/calculate`, { method: 'POST', body, silent: true, label: 'Tax computation' }).then((res) => {
        if (!res.ok) return
        setSum(res.data.data.summary)
        setProblems(res.data.data.problems || [])
      })
    }, 450)
    return () => clearTimeout(calcTimer.current)
  }, [payload, companyId])

  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }))
  const setAcc = (key, value) => setForm((f) => ({ ...f, accounts: { ...f.accounts, [key]: value } }))
  const setComp = (key, value) => setForm((f) => ({ ...f, comp: { ...f.comp, [key]: value } }))
  const setMoney = (group) => (side, key, value) => {
    const name = group === 'bs' ? side : side === 'current' ? 'pl' : 'pl_prior'
    setForm((f) => ({ ...f, accounts: { ...f.accounts, [name]: { ...(f.accounts[name] || {}), [key]: value } } }))
  }

  const copyFromCompaniesHouse = async () => {
    const res = await apiRequest(`/admin/accountancy/${companyId}/ct600/companies-house`, { label: 'Companies House accounts' })
    if (!res.ok) return
    const a = res.data.data.accounts
    setForm((f) => ({
      ...f,
      kind: a.kind,
      never_traded: a.never_traded,
      period_start: a.period_start || f.period_start,
      period_end: a.period_end || f.period_end,
      accounts: { current: {}, prior: {}, pl: {}, pl_prior: {}, ...a.accounts },
    }))
    setShowPrior(!!(a.accounts?.prior_start && a.accounts?.prior_end))
    toastDone(undefined, 'Accounts copied from the Companies House filing')
  }

  const preview = async (doc) => {
    setBusy(`preview-${doc}`)
    const res = await apiRequest(`/admin/accountancy/${companyId}/ct600/preview`, { method: 'POST', body: { ...payload(), doc }, label: 'Preview' })
    setBusy('')
    if (!res.ok) return
    const url = URL.createObjectURL(new Blob([res.data.data.html], { type: 'text/html' }))
    window.open(url, '_blank', 'noopener')
    setTimeout(() => URL.revokeObjectURL(url), 60000)
  }

  const submit = async () => {
    setConfirmLive(false)
    setBusy('submit')
    const res = await apiRequest(`/admin/accountancy/${companyId}/ct600/submit`, { method: 'POST', body: payload(), label: 'Company Tax Return', silent: true })
    setBusy('')
    if (!res.ok) {
      if (res.data?.problems) setProblems(res.data.problems)
      return toastFail(undefined, res.reason || 'Not sent')
    }
    const sub = res.data.data.submission
    if (sub?.status === 'ERROR' || sub?.status === 'REJECT') toastFail(undefined, sub.message)
    else toastDone(undefined, 'Sent to HMRC')
    load()
  }

  const checkStatus = async (sub) => {
    setBusy(`status-${sub.id}`)
    const res = await apiRequest(`/admin/accountancy/ct600/${sub.id}/status`, { method: 'POST', label: 'Status', silent: true })
    setBusy('')
    if (!res.ok) return toastFail(undefined, res.reason || 'Could not check')
    const s = res.data.data.submission
    toastDone(undefined, s.status === 'PENDING' ? 'HMRC has not answered yet' : STATUS[s.status]?.label || s.status)
    load()
  }

  const dormant = form?.kind === 'dormant'
  const acc = form?.accounts || {}
  const cur = totals(acc.current)
  const pri = totals(acc.prior)
  const plTotal = (v = {}) =>
    num(v.turnover) + num(v.other_income) - num(v.raw_materials) - num(v.staff_costs) - num(v.depreciation) - num(v.other_charges) - num(v.tax)
  const statusLabel = { ACCEPT: 'Accepted by HMRC', REJECT: 'Rejected by HMRC', PENDING: 'With HMRC' }

  return (
    <>
      <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
        <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center gap-2">
              Company Tax Return (CT600)
              {settings && (
                <Badge variant="outline" className={settings.live ? 'border-emerald-500/40 text-emerald-700 dark:text-emerald-300' : ''}>
                  {settings.live ? 'Live filing' : 'HMRC test service'}
                </Badge>
              )}
            </DialogTitle>
            <DialogDescription>
              For a small UK company with one trade, or a dormant company. Sent to HMRC with the accounts and tax computation in iXBRL.
            </DialogDescription>
          </DialogHeader>

          {!form ? (
            <p className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
              <IconLoader2 className="size-4 animate-spin" /> Loading…
            </p>
          ) : (
            <div className="grid gap-6">
              {settings && !settings.ready && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300/60 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                  <span>Add your firm's HMRC filing account (Government Gateway login and vendor ID) before sending. You can still prepare and preview the return.</span>
                  {canEditSettings && (
                    <Button size="sm" variant="outline" onClick={() => setSettingsOpen(true)}>
                      <IconSettings className="size-4" /> HMRC account
                    </Button>
                  )}
                </div>
              )}

              <section className="grid gap-4 sm:grid-cols-3">
                <Field label="Company name">
                  <Input value={form.company_name || ''} onChange={(e) => set('company_name', e.target.value)} />
                </Field>
                <Field label="Company number">
                  <Input value={form.company_number || ''} onChange={(e) => set('company_number', e.target.value)} />
                </Field>
                <Field label="UTR (10 digits)">
                  <Input inputMode="numeric" value={form.utr || ''} onChange={(e) => set('utr', e.target.value)} />
                </Field>
                <Field label="Company">
                  <div className="flex gap-2">
                    {[
                      ['trading', 'Trading'],
                      ['dormant', 'Dormant'],
                    ].map(([k, l]) => (
                      <Button key={k} type="button" size="sm" variant={form.kind === k ? 'default' : 'outline'} onClick={() => set('kind', k)}>
                        {l}
                      </Button>
                    ))}
                  </div>
                </Field>
                <Field label="Accounting period start">
                  <Input type="date" value={form.period_start || ''} onChange={(e) => set('period_start', e.target.value)} />
                </Field>
                <Field label="Accounting period end">
                  <Input type="date" value={form.period_end || ''} onChange={(e) => set('period_end', e.target.value)} />
                </Field>
                {dormant ? (
                  <label className="flex items-center gap-2 text-sm sm:col-span-3">
                    <Checkbox checked={!!form.never_traded} onCheckedChange={(v) => set('never_traded', !!v)} />
                    The company has never traded
                  </label>
                ) : (
                  <>
                    <div className="sm:col-span-3">
                      <Field label="Principal activity">
                        <Input value={form.principal_activity || ''} onChange={(e) => set('principal_activity', e.target.value)} placeholder="e.g. Software consultancy" />
                      </Field>
                    </div>
                    <div className="sm:col-span-3">
                      <Field label="Sold to customers outside the UK in this period? (boxes 616-618)">
                        <div className="flex flex-wrap gap-2">
                          {EXPORTS.map(([k, l]) => (
                            <Button key={k} type="button" size="sm" variant={(form.exports || '') === k ? 'default' : 'outline'} onClick={() => set('exports', k)}>
                              {l}
                            </Button>
                          ))}
                        </div>
                      </Field>
                    </div>
                  </>
                )}
              </section>

              <section className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">Accounts</h3>
                  <div className="flex items-center gap-3">
                    <label className="flex items-center gap-2 text-sm">
                      <Checkbox checked={showPrior} onCheckedChange={(v) => setShowPrior(!!v)} />
                      Last year's figures
                    </label>
                    {hasCh && (
                      <Button size="sm" variant="outline" onClick={copyFromCompaniesHouse}>
                        <IconCopy className="size-4" /> Copy from Companies House filing
                      </Button>
                    )}
                  </div>
                </div>
                {showPrior && (
                  <div className="grid grid-cols-2 gap-3 sm:w-2/3">
                    <Field label="Last year start">
                      <Input type="date" value={acc.prior_start || ''} onChange={(e) => setAcc('prior_start', e.target.value)} />
                    </Field>
                    <Field label="Last year end">
                      <Input type="date" value={acc.prior_end || ''} onChange={(e) => setAcc('prior_end', e.target.value)} />
                    </Field>
                  </div>
                )}
                {!dormant && (
                  <MoneyTable
                    rows={[...PL_ROWS, { key: 'profit', label: 'Profit or loss for the year', total: true }]}
                    values={acc.pl}
                    prior={acc.pl_prior}
                    setValue={setMoney('pl')}
                    showPrior={showPrior}
                    computed={{ profit: plTotal(acc.pl) }}
                    computedPrior={{ profit: plTotal(acc.pl_prior) }}
                  />
                )}
                <MoneyTable rows={BS_ROWS} values={acc.current} prior={acc.prior} setValue={setMoney('bs')} showPrior={showPrior} computed={cur} computedPrior={pri} />
                {cur.net_assets !== num(acc.current?.equity) && (
                  <p className="text-xs text-red-600 dark:text-red-400">
                    The balance sheet does not balance: net assets {gbp(cur.net_assets)} vs capital and reserves {gbp(num(acc.current?.equity))}.
                  </p>
                )}
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label="Director signing the accounts">
                    <Input value={acc.director || ''} onChange={(e) => setAcc('director', e.target.value)} />
                  </Field>
                  <Field label="Date approved by the board">
                    <Input type="date" value={acc.approval_date || ''} onChange={(e) => setAcc('approval_date', e.target.value)} />
                  </Field>
                  <Field label="Employees">
                    <Input inputMode="numeric" value={acc.employees ?? ''} onChange={(e) => setAcc('employees', e.target.value)} placeholder="0" />
                  </Field>
                </div>
              </section>

              {!dormant && (
                <section className="space-y-2">
                  <h3 className="text-sm font-semibold">Tax computation</h3>
                  <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2">
                    {COMP_ROWS.map((r) => (
                      <Field key={r.key} label={r.label} hint={r.hint}>
                        <Input
                          inputMode="decimal"
                          className="text-right tabular-nums"
                          value={form.comp?.[r.key] ?? ''}
                          placeholder={r.key === 'profit_before_tax' ? String(num(acc.pl?.turnover) ? plTotal(acc.pl) + num(acc.pl?.tax) : 0) : r.key === 'depreciation' ? String(num(acc.pl?.depreciation)) : '0'}
                          onChange={(e) => setComp(r.key, e.target.value)}
                        />
                      </Field>
                    ))}
                    <Field label="Associated companies" hint="Other companies under the same control.">
                      <Input inputMode="numeric" className="text-right" value={form.comp?.associated_companies ?? ''} placeholder="0" onChange={(e) => setComp('associated_companies', e.target.value)} />
                    </Field>
                    <Field label="Corporation Tax already paid for this period">
                      <Input inputMode="decimal" className="text-right" value={form.comp?.tax_already_paid ?? ''} placeholder="0" onChange={(e) => setComp('tax_already_paid', e.target.value)} />
                    </Field>
                  </div>
                </section>
              )}

              <Summary sum={sum} dormant={dormant} />

              <label className="flex items-start gap-2.5 rounded-xl border p-3 text-sm">
                <Checkbox checked={!!form.loan_to_participators} onCheckedChange={(v) => set('loan_to_participators', !!v)} className="mt-0.5" />
                <span>
                  <span className="font-medium">A director or shareholder owed the company money at the period end</span>
                  <span className="block text-xs text-muted-foreground">
                    For example an overdrawn director's loan account. Check the loan account balance at the year end before filing: this needs the CT600A
                    pages (and may mean s455 tax), which this screen does not file yet.
                  </span>
                </span>
              </label>

              <section className="space-y-2">
                <h3 className="text-sm font-semibold">Declaration</h3>
                <p className="text-xs text-muted-foreground">
                  "The information I have given on this form and the accompanying Supplementary pages is correct and complete to the best of my knowledge and belief."
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Name">
                    <Input value={form.declarant_name || ''} onChange={(e) => set('declarant_name', e.target.value)} />
                  </Field>
                  <Field label="Status">
                    <Input value={form.declarant_status || ''} onChange={(e) => set('declarant_status', e.target.value)} placeholder="Director" />
                  </Field>
                </div>
              </section>

              {problems.length > 0 && (
                <div className="rounded-xl border border-red-300/60 bg-red-50 p-3 text-sm text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200">
                  <p className="mb-1 font-medium">Fix these before sending:</p>
                  <ul className="list-disc space-y-0.5 pl-5">
                    {problems.map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </ul>
                </div>
              )}

              {subs.length > 0 && (
                <section className="space-y-2">
                  <h3 className="text-sm font-semibold">Sent to HMRC</h3>
                  <div className="divide-y rounded-xl border">
                    {subs.map((s) => {
                      const st = STATUS[s.status] || STATUS.SENDING
                      const Icon = st.icon
                      return (
                        <div key={s.id} className="flex flex-col gap-1.5 p-3 text-sm">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${st.cls}`}>
                              <Icon className="size-3.5" /> {statusLabel[s.status] || st.label}
                            </span>
                            <span className="font-medium">Period to {s.period_end}</span>
                            {s.tax_payable && <span className="text-xs text-muted-foreground">Tax {pounds(s.tax_payable)}</span>}
                            {s.test && <Badge variant="outline">Test</Badge>}
                            <span className="ml-auto text-xs text-muted-foreground">
                              {when(s.created_at)}
                              {s.created_by_name ? ` · ${s.created_by_name}` : ''}
                            </span>
                          </div>
                          {s.message && <p className="text-xs text-muted-foreground">{s.message}</p>}
                          {s.irmark && <p className="font-mono text-[11px] text-muted-foreground">IRmark {s.irmark}</p>}
                          {s.errors?.length > 0 && (
                            <ul className="list-disc pl-5 text-xs text-red-700 dark:text-red-300">
                              {s.errors.map((r, i) => (
                                <li key={i}>
                                  {r.text}
                                  {r.code ? ` (${r.code})` : ''}
                                </li>
                              ))}
                            </ul>
                          )}
                          {s.status === 'PENDING' && (
                            <div>
                              <Button size="sm" variant="outline" onClick={() => checkStatus(s)} disabled={busy === `status-${s.id}`}>
                                {busy === `status-${s.id}` ? <IconLoader2 className="size-4 animate-spin" /> : <IconRefresh className="size-4" />} Check status
                              </Button>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </section>
              )}
            </div>
          )}

          <DialogFooter className="flex-wrap gap-2">
            {canEditSettings && settings?.ready && (
              <Button variant="ghost" className="mr-auto" onClick={() => setSettingsOpen(true)}>
                <IconSettings className="size-4" /> HMRC account
              </Button>
            )}
            <Button variant="outline" onClick={() => preview('accounts')} disabled={!form || busy === 'preview-accounts'}>
              {busy === 'preview-accounts' ? <IconLoader2 className="size-4 animate-spin" /> : <IconEye className="size-4" />} Accounts
            </Button>
            {!dormant && (
              <Button variant="outline" onClick={() => preview('computations')} disabled={!form || busy === 'preview-computations'}>
                {busy === 'preview-computations' ? <IconLoader2 className="size-4 animate-spin" /> : <IconEye className="size-4" />} Computation
              </Button>
            )}
            {canSubmit && (
              <Button onClick={() => (settings?.live ? setConfirmLive(true) : submit())} disabled={!form || !settings?.ready || busy === 'submit'}>
                {busy === 'submit' ? <IconLoader2 className="size-4 animate-spin" /> : <IconSend className="size-4" />}
                {settings?.live ? 'File with HMRC' : 'Send test return'}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmLive} onOpenChange={setConfirmLive}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>File this return with HMRC?</DialogTitle>
            <DialogDescription>
              {form?.company_name}'s Company Tax Return to {form?.period_end}
              {sum && !dormant ? `, Corporation Tax ${pounds(sum.tax_payable)}` : ''}, goes to HMRC as the company's self-assessment. A mistake
              needs an amended return.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmLive(false)}>
              Cancel
            </Button>
            <Button onClick={submit}>
              <IconSend className="size-4" /> File now
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {settingsOpen && <Ct600SettingsDialog open onClose={() => setSettingsOpen(false)} onSaved={(s) => setSettings(s)} />}
    </>
  )
}
