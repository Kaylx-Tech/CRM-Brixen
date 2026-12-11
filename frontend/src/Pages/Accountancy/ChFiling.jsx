import { useCallback, useEffect, useState } from 'react'
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconClockHour4,
  IconEye,
  IconLoader2,
  IconRefresh,
  IconSend,
  IconSettings,
} from '@tabler/icons-react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { PasswordInput } from '@/components/ui/password-input'
import { apiRequest } from '@/lib/api'
import { toastDone, toastFail } from '@/lib/toastActions'

/**
 * Accountancy › File at Companies House: micro-entity and dormant accounts sent by software filing
 * (backend services/ch_accounts_filing.py). The team enters the balance sheet; totals are worked out here and
 * again on the server. Preview opens the exact iXBRL document Companies House will receive.
 */

const BS_ROWS = [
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
const PL_ROWS = [
  { key: 'turnover', label: 'Turnover' },
  { key: 'other_income', label: 'Other income' },
  { key: 'raw_materials', label: 'Cost of raw materials and consumables', minus: true },
  { key: 'staff_costs', label: 'Staff costs', minus: true },
  { key: 'depreciation', label: 'Depreciation and amounts written off', minus: true },
  { key: 'other_charges', label: 'Other charges', minus: true },
  { key: 'tax', label: 'Tax', minus: true },
]

const num = (v) => {
  const t = String(v ?? '').replace(/[£,\s]/g, '')
  if (!t) return 0
  const neg = /^\(.*\)$/.test(t)
  const n = Math.round(Number(t.replace(/[()]/g, '')))
  return Number.isFinite(n) ? (neg ? -n : n) : NaN
}
const gbp = (n) => (Number.isNaN(n) ? '—' : n < 0 ? `(${Math.abs(n).toLocaleString('en-GB')})` : n.toLocaleString('en-GB'))

function totals(v = {}) {
  const g = (k) => num(v[k])
  const net_current = g('current_assets') + g('prepayments') - g('creditors_within')
  const total_less_current = g('called_up_not_paid') + g('fixed_assets') + net_current
  const net_assets = total_less_current - g('creditors_after') - g('provisions') - g('accruals')
  return { net_current, total_less_current, net_assets }
}

const STATUS = {
  PENDING: { label: 'With Companies House', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300', icon: IconClockHour4 },
  PARKED: { label: 'Parked', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300', icon: IconClockHour4 },
  ACCEPT: { label: 'Accepted', cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300', icon: IconCircleCheck },
  REJECT: { label: 'Rejected', cls: 'bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300', icon: IconAlertTriangle },
  ERROR: { label: 'Not sent', cls: 'bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300', icon: IconAlertTriangle },
  SENDING: { label: 'Sending', cls: 'bg-muted text-muted-foreground', icon: IconLoader2 },
}

const when = (v) =>
  v ? new Date(String(v).replace(' ', 'T') + 'Z').toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''

function Field({ label, children, hint }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs font-medium text-muted-foreground">{label}</Label>
      {children}
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  )
}

function MoneyTable({ rows, values, prior, setValue, showPrior, computed, computedPrior }) {
  return (
    <div className="overflow-x-auto rounded-xl border">
      <table className="w-full min-w-[520px] text-sm">
        <thead className="border-b bg-muted/30 text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-2 text-left font-medium" />
            <th className="w-36 px-3 py-2 text-right font-medium">This year £</th>
            {showPrior && <th className="w-36 px-3 py-2 text-right font-medium">Last year £</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className={`border-b last:border-0 ${r.total ? 'bg-muted/20 font-semibold' : ''}`}>
              <td className="px-3 py-1.5">
                {r.label}
                {r.minus && <span className="ml-1 text-xs text-muted-foreground">(enter as a positive amount)</span>}
              </td>
              {[['current', values, computed], ['prior', prior, computedPrior]]
                .filter(([side]) => side === 'current' || showPrior)
                .map(([side, vals, comp]) => (
                  <td key={side} className="px-3 py-1.5 text-right">
                    {r.total ? (
                      <span className="tabular-nums">{gbp(comp?.[r.key] ?? 0)}</span>
                    ) : (
                      <Input
                        inputMode="decimal"
                        className="h-8 text-right tabular-nums"
                        value={vals?.[r.key] ?? ''}
                        placeholder="0"
                        onChange={(e) => setValue(side, r.key, e.target.value)}
                      />
                    )}
                  </td>
                ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Presenter account: the Companies House software-filing login, test or live. Admins only. */
export function ChSettingsDialog({ open, onClose, onSaved }) {
  const [s, setS] = useState(null)
  const [auth, setAuth] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    apiRequest('/admin/accountancy/ch-settings', { label: 'Filing account', silent: true }).then((res) =>
      setS(res.ok ? res.data.data.settings : { presenter_id: '', email: '', package_reference: '', live: false }),
    )
  }, [open])

  const save = async () => {
    setSaving(true)
    const res = await apiRequest('/admin/accountancy/ch-settings', {
      method: 'PUT',
      silent: true,
      label: 'Filing account',
      body: { presenter_id: s.presenter_id, presenter_auth: auth, email: s.email, package_reference: s.package_reference, live: s.live },
    })
    setSaving(false)
    if (!res.ok) return toastFail(undefined, res.reason || 'Not saved')
    toastDone(undefined, 'Filing account saved')
    onSaved?.(res.data.data.settings)
    onClose()
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Companies House filing account</DialogTitle>
          <DialogDescription>
            The presenter account Companies House gave your firm for software filing. Start with the test account; switch to
            live once Companies House has approved your test filings.
          </DialogDescription>
        </DialogHeader>
        {!s ? (
          <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <IconLoader2 className="size-4 animate-spin" /> Loading…
          </p>
        ) : (
          <div className="grid gap-4">
            <Field label="Presenter ID">
              <Input value={s.presenter_id} onChange={(e) => setS({ ...s, presenter_id: e.target.value })} autoComplete="off" />
            </Field>
            <Field
              label="Presenter authentication code"
              hint={s.has_presenter_auth ? 'Saved. Leave empty to keep it, or type a new one to replace it.' : 'Not saved yet.'}
            >
              <PasswordInput value={auth} onChange={(e) => setAuth(e.target.value)} autoComplete="new-password" />
            </Field>
            <Field label="Contact email for Companies House" hint="They write here about your filings and gateway changes.">
              <Input type="email" value={s.email} onChange={(e) => setS({ ...s, email: e.target.value })} />
            </Field>
            <Field label="Package reference" hint="Given by Companies House when your software is approved for live filing. Test filings use 0012.">
              <Input value={s.package_reference} onChange={(e) => setS({ ...s, package_reference: e.target.value })} />
            </Field>
            <label className="flex items-start gap-2.5 rounded-xl border p-3 text-sm">
              <Checkbox checked={!!s.live} onCheckedChange={(v) => setS({ ...s, live: !!v })} className="mt-0.5" />
              <span>
                <span className="font-medium">Live filing</span>
                <span className="block text-xs text-muted-foreground">
                  Off: filings go to the Companies House test service and nothing reaches the public register.
                </span>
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

/** File one company's micro-entity or dormant accounts at Companies House, and follow the result. */
export default function ChFilingDialog({ open, onClose, company, canSubmit, canEditSettings, onFiled }) {
  const companyId = company?.id
  const [form, setForm] = useState(null)
  const [settings, setSettings] = useState(null)
  const [subs, setSubs] = useState([])
  const [showPrior, setShowPrior] = useState(false)
  const [problems, setProblems] = useState([])
  const [busy, setBusy] = useState('')
  const [confirmLive, setConfirmLive] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)

  const load = useCallback(() => {
    apiRequest(`/admin/accountancy/${companyId}/ch-filing`, { label: 'Companies House filing' }).then((res) => {
      if (!res.ok) return
      const d = res.data.data
      const p = d.prefill || {}
      setForm({ current: {}, prior: {}, pl: {}, pl_prior: {}, employees: '', ...p })
      setShowPrior(!!(p.prior_start && p.prior_end))
      setSettings(d.settings)
      setSubs(d.submissions || [])
    })
  }, [companyId])

  useEffect(() => {
    if (open && companyId) load()
  }, [open, companyId, load])

  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }))
  const setMoney = (group) => (side, key, value) => {
    const name = group === 'bs' ? side : side === 'current' ? 'pl' : 'pl_prior'
    setForm((f) => ({ ...f, [name]: { ...(f[name] || {}), [key]: value } }))
  }

  const cur = totals(form?.current)
  const pri = totals(form?.prior)
  const plTotal = (v = {}) =>
    num(v.turnover) + num(v.other_income) - num(v.raw_materials) - num(v.staff_costs) - num(v.depreciation) - num(v.other_charges) - num(v.tax)
  const dormant = form?.kind === 'dormant'

  const payload = () => {
    const body = { ...form, include_pl: !dormant && !!form.include_pl }
    if (!showPrior) {
      body.prior_start = ''
      body.prior_end = ''
      body.prior_employees = ''
    }
    return body
  }

  const preview = async () => {
    setBusy('preview')
    const res = await apiRequest(`/admin/accountancy/${companyId}/ch-filing/preview`, { method: 'POST', body: payload(), label: 'Preview' })
    setBusy('')
    if (!res.ok) return
    setProblems(res.data.data.problems || [])
    const url = URL.createObjectURL(new Blob([res.data.data.html], { type: 'text/html' }))
    window.open(url, '_blank', 'noopener')
    setTimeout(() => URL.revokeObjectURL(url), 60000)
  }

  const submit = async () => {
    setConfirmLive(false)
    setBusy('submit')
    const res = await apiRequest(`/admin/accountancy/${companyId}/ch-filing/submit`, { method: 'POST', body: payload(), label: 'Filing', silent: true })
    setBusy('')
    if (!res.ok) {
      setProblems(res.data?.problems || [res.reason || 'Not sent'])
      return toastFail(undefined, res.reason || 'Not sent')
    }
    setProblems([])
    const sub = res.data.data.submission
    if (sub?.status === 'ERROR') toastFail(undefined, sub.message)
    else toastDone(undefined, 'Sent to Companies House')
    load()
    onFiled?.()
  }

  const checkStatus = async (sub) => {
    setBusy(`status-${sub.id}`)
    const res = await apiRequest(`/admin/accountancy/ch-filing/${sub.id}/status`, { method: 'POST', label: 'Status', silent: true })
    setBusy('')
    if (!res.ok) return toastFail(undefined, res.reason || 'Could not check')
    const s = res.data.data.submission
    toastDone(undefined, STATUS[s.status]?.label || s.status)
    load()
    if (s.status === 'ACCEPT') onFiled?.()
  }

  const balanced = (side) => (side === 'current' ? cur.net_assets === num(form?.current?.equity) : pri.net_assets === num(form?.prior?.equity))

  return (
    <>
      <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
        <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center gap-2">
              File accounts at Companies House
              {settings && (
                <Badge variant="outline" className={settings.live ? 'border-emerald-500/40 text-emerald-700 dark:text-emerald-300' : ''}>
                  {settings.live ? 'Live filing' : 'Test service'}
                </Badge>
              )}
            </DialogTitle>
            <DialogDescription>
              Micro-entity (FRS 105) or dormant accounts, sent as iXBRL through Companies House software filing.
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
                  <span>Add your firm's Companies House presenter account before sending. You can still fill in and preview the accounts.</span>
                  {canEditSettings && (
                    <Button size="sm" variant="outline" onClick={() => setSettingsOpen(true)}>
                      <IconSettings className="size-4" /> Filing account
                    </Button>
                  )}
                </div>
              )}

              <section className="grid gap-4 sm:grid-cols-2">
                <Field label="Company name (as at Companies House)">
                  <Input value={form.company_name || ''} onChange={(e) => set('company_name', e.target.value)} />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Company number">
                    <Input value={form.company_number || ''} onChange={(e) => set('company_number', e.target.value)} />
                  </Field>
                  <Field label="Authentication code">
                    <Input value={form.auth_code || ''} onChange={(e) => set('auth_code', e.target.value)} autoComplete="off" />
                  </Field>
                </div>
                <Field label="Type of accounts">
                  <div className="flex gap-2">
                    {[
                      ['micro', 'Micro-entity'],
                      ['dormant', 'Dormant'],
                    ].map(([k, l]) => (
                      <Button key={k} type="button" size="sm" variant={form.kind === k ? 'default' : 'outline'} onClick={() => set('kind', k)}>
                        {l}
                      </Button>
                    ))}
                  </div>
                </Field>
                {dormant ? (
                  <label className="flex items-center gap-2 self-end pb-2 text-sm">
                    <Checkbox checked={!!form.never_traded} onCheckedChange={(v) => set('never_traded', !!v)} />
                    The company has never traded
                  </label>
                ) : (
                  <label className="flex items-center gap-2 self-end pb-2 text-sm">
                    <Checkbox checked={!!form.include_pl} onCheckedChange={(v) => set('include_pl', !!v)} />
                    Deliver the profit and loss account
                  </label>
                )}
              </section>

              <section className="grid gap-4 sm:grid-cols-3">
                <Field label="Period start">
                  <Input type="date" value={form.period_start || ''} onChange={(e) => set('period_start', e.target.value)} />
                </Field>
                <Field label="Year end">
                  <Input type="date" value={form.period_end || ''} onChange={(e) => set('period_end', e.target.value)} />
                </Field>
                <label className="flex items-center gap-2 self-end pb-2 text-sm">
                  <Checkbox checked={showPrior} onCheckedChange={(v) => setShowPrior(!!v)} />
                  Show last year's figures
                </label>
                {showPrior && (
                  <>
                    <Field label="Last year start">
                      <Input type="date" value={form.prior_start || ''} onChange={(e) => set('prior_start', e.target.value)} />
                    </Field>
                    <Field label="Last year end">
                      <Input type="date" value={form.prior_end || ''} onChange={(e) => set('prior_end', e.target.value)} />
                    </Field>
                  </>
                )}
              </section>

              <section className="space-y-2">
                <h3 className="text-sm font-semibold">Balance sheet</h3>
                <MoneyTable
                  rows={BS_ROWS}
                  values={form.current}
                  prior={form.prior}
                  setValue={setMoney('bs')}
                  showPrior={showPrior}
                  computed={cur}
                  computedPrior={pri}
                />
                {['current', ...(showPrior ? ['prior'] : [])].map((side) =>
                  balanced(side) ? null : (
                    <p key={side} className="text-xs text-red-600 dark:text-red-400">
                      {side === 'current' ? 'This year' : 'Last year'} does not balance: net assets{' '}
                      {gbp(side === 'current' ? cur.net_assets : pri.net_assets)} vs capital and reserves{' '}
                      {gbp(num(form[side]?.equity))}.
                    </p>
                  ),
                )}
              </section>

              {!dormant && form.include_pl && (
                <section className="space-y-2">
                  <h3 className="text-sm font-semibold">Profit and loss account</h3>
                  <MoneyTable
                    rows={[...PL_ROWS, { key: 'profit', label: 'Profit or loss', total: true }]}
                    values={form.pl}
                    prior={form.pl_prior}
                    setValue={setMoney('pl')}
                    showPrior={showPrior}
                    computed={{ profit: plTotal(form.pl) }}
                    computedPrior={{ profit: plTotal(form.pl_prior) }}
                  />
                </section>
              )}

              <section className="grid gap-4 sm:grid-cols-3">
                <Field label="Director signing">
                  <Input value={form.director || ''} onChange={(e) => set('director', e.target.value)} />
                </Field>
                <Field label="Date approved by the board">
                  <Input type="date" value={form.approval_date || ''} onChange={(e) => set('approval_date', e.target.value)} />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Employees">
                    <Input inputMode="numeric" value={form.employees ?? ''} onChange={(e) => set('employees', e.target.value)} placeholder="0" />
                  </Field>
                  {showPrior && (
                    <Field label="Last year">
                      <Input inputMode="numeric" value={form.prior_employees ?? ''} onChange={(e) => set('prior_employees', e.target.value)} placeholder="0" />
                    </Field>
                  )}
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
                  <h3 className="text-sm font-semibold">Sent to Companies House</h3>
                  <div className="divide-y rounded-xl border">
                    {subs.map((s) => {
                      const st = STATUS[s.status] || { label: s.status, cls: 'bg-muted text-muted-foreground', icon: IconClockHour4 }
                      const Icon = st.icon
                      return (
                        <div key={s.id} className="flex flex-col gap-1.5 p-3 text-sm">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${st.cls}`}>
                              <Icon className="size-3.5" /> {st.label}
                            </span>
                            <span className="font-medium">Year end {s.period_end}</span>
                            {s.submission_number && <span className="text-xs text-muted-foreground">Submission {s.submission_number}</span>}
                            {s.test && <Badge variant="outline">Test</Badge>}
                            <span className="ml-auto text-xs text-muted-foreground">
                              {when(s.created_at)}
                              {s.created_by_name ? ` · ${s.created_by_name}` : ''}
                            </span>
                          </div>
                          {s.message && <p className="text-xs text-muted-foreground">{s.message}</p>}
                          {s.rejections?.length > 0 && (
                            <ul className="list-disc pl-5 text-xs text-red-700 dark:text-red-300">
                              {s.rejections.map((r, i) => (
                                <li key={i}>
                                  {r.text}
                                  {r.code ? ` (${r.code})` : ''}
                                </li>
                              ))}
                            </ul>
                          )}
                          {(s.status === 'PENDING' || s.status === 'PARKED') && (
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

          <DialogFooter className="gap-2">
            {canEditSettings && settings?.ready && (
              <Button variant="ghost" className="mr-auto" onClick={() => setSettingsOpen(true)}>
                <IconSettings className="size-4" /> Filing account
              </Button>
            )}
            <Button variant="outline" onClick={preview} disabled={!form || busy === 'preview'}>
              {busy === 'preview' ? <IconLoader2 className="size-4 animate-spin" /> : <IconEye className="size-4" />} Preview
            </Button>
            {canSubmit && (
              <Button
                onClick={() => (settings?.live ? setConfirmLive(true) : submit())}
                disabled={!form || !settings?.ready || busy === 'submit'}
              >
                {busy === 'submit' ? <IconLoader2 className="size-4 animate-spin" /> : <IconSend className="size-4" />}
                {settings?.live ? 'File at Companies House' : 'Send test filing'}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmLive} onOpenChange={setConfirmLive}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>File these accounts for real?</DialogTitle>
            <DialogDescription>
              {form?.company_name}'s accounts to {form?.period_end} go to Companies House and, once accepted, onto the public register. This
              cannot be withdrawn; a mistake needs amended accounts.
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

      {settingsOpen && <ChSettingsDialog open onClose={() => setSettingsOpen(false)} onSaved={(s) => setSettings(s)} />}
    </>
  )
}
