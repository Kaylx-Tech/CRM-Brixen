import { useEffect, useState } from 'react'
import { IconAlertTriangle, IconCircleCheck, IconCopy, IconExternalLink, IconInfoCircle, IconLoader2, IconPlugConnected, IconRefresh } from '@tabler/icons-react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { PasswordInput } from '@/components/ui/password-input'
import { apiRequest } from '@/lib/api'
import { toastDone, toastFail } from '@/lib/toastActions'
import { Field } from './FilingFields'
import { COST_GROUPS } from './yearEndPlan'
import { REDIRECT } from './xeroLogin'

/**
 * Accountancy › Xero (read only; backend services/xero_connect.py).
 * - XeroSettingsDialog: the firm's Xero app, Connect / Disconnect, which organisation is which company.
 * - finishXeroLogin: Xero sends the admin back to /admin/accountancy?code=…&state=…; the page posts them here.
 * - XeroStep / XeroCheck: in the guided year-end filing, fill the answers from the books and compare before filing.
 */

const pounds = (v) => `${Number(v) < 0 ? '−' : ''}£${Math.abs(Math.round(Number(v) || 0)).toLocaleString('en-GB')}`

export function XeroSettingsDialog({ open, onClose, canEdit, companies = [] }) {
  const [s, setS] = useState(null)
  const [clientId, setClientId] = useState('')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState('')

  const load = () =>
    apiRequest('/admin/accountancy/xero-settings', { label: 'Xero', silent: true }).then((res) => {
      if (!res.ok) return
      setS(res.data.data.settings)
      setClientId(res.data.data.settings.client_id || '')
    })
  useEffect(() => {
    if (open) load()
  }, [open])

  const run = async (key, path, method, body, done) => {
    setBusy(key)
    const res = await apiRequest(path, { method, body, silent: true, label: 'Xero' })
    setBusy('')
    if (!res.ok) {
      toastFail(undefined, res.reason || 'Not done')
      return null
    }
    if (res.data.data.settings) setS(res.data.data.settings)
    if (done) toastDone(undefined, done)
    return res.data.data
  }
  const save = () => run('save', '/admin/accountancy/xero-settings', 'PUT', { client_id: clientId, client_secret: secret }, 'Xero app saved').then((d) => d && setSecret(''))
  const connect = async () => {
    if (clientId !== (s?.client_id || '') || secret) {
      const saved = await save()
      if (saved === null) return
    }
    const d = await run('connect', '/admin/accountancy/xero/connect', 'POST', { redirect: REDIRECT() })
    if (d?.url) window.location.assign(d.url)
  }
  const linkCompany = async (companyId, tenantId) => {
    const d = await run(`link-${companyId}`, `/admin/accountancy/${companyId}/xero`, 'PUT', { tenant_id: tenantId })
    if (d) setS((x) => ({ ...x, links: d.links }))
  }
  const byTenant = (t) => Object.entries(s?.links || {}).filter(([, v]) => v === t).map(([k]) => k)

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Xero</DialogTitle>
          <DialogDescription>
            Read clients’ books in Xero to fill in and check the year-end filing. We only read: nothing in Xero can be changed from here anything in Xero, and nobody types a Xero
            password here.
          </DialogDescription>
        </DialogHeader>
        {!s ? (
          <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <IconLoader2 className="size-4 animate-spin" /> Loading…
          </p>
        ) : (
          <div className="grid gap-4">
            {!s.connected && (
              <ol className="list-decimal space-y-1.5 rounded-xl border bg-muted/20 p-3 pl-7 text-sm">
                <li>
                  Sign in at{' '}
                  <a className="underline" href="https://developer.xero.com/app/manage" target="_blank" rel="noreferrer">
                    developer.xero.com <IconExternalLink className="inline size-3.5" />
                  </a>{' '}
                  with the firm’s Xero login and press <strong>New app</strong>: a “Web app”, any name (e.g. your firm’s name).
                </li>
                <li>
                  As the <strong>Redirect URI</strong>, paste exactly:
                  <span className="mt-1 flex items-center gap-2">
                    <code className="rounded bg-background px-1.5 py-0.5 text-xs">{REDIRECT()}</code>
                    <button
                      type="button"
                      className="text-muted-foreground hover:text-foreground"
                      aria-label="Copy the redirect URI"
                      onClick={() => navigator.clipboard?.writeText(REDIRECT()).then(() => toastDone(undefined, 'Copied'))}
                    >
                      <IconCopy className="size-4" />
                    </button>
                  </span>
                </li>
                <li>
                  Open the app’s <strong>Configuration</strong>, press <strong>Generate a secret</strong>, and copy the client ID and secret below.
                </li>
                <li>
                  Press <strong>Connect Xero</strong> and, on Xero’s page, tick every client organisation we may read.
                </li>
              </ol>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Client ID">
                <Input value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" disabled={!canEdit} />
              </Field>
              <Field label="Client secret" hint={s.has_secret ? 'Saved. Leave empty to keep it.' : 'Not saved yet.'}>
                <PasswordInput value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="new-password" disabled={!canEdit} />
              </Field>
            </div>
            <p className="text-xs text-muted-foreground">
              Xero’s free Starter plan reads up to 5 organisations; more need a paid Xero developer plan (Core: 50).
            </p>

            {s.connected && (
              <div className="space-y-2 rounded-xl border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    <IconCircleCheck className="size-4 text-emerald-600" /> Connected{s.connected_by ? ` by ${s.connected_by}` : ''}
                    {s.connected_at ? ` · ${s.connected_at.replace('T', ' ')}` : ''}
                  </p>
                  {canEdit && (
                    <Button size="sm" variant="ghost" onClick={() => run('orgs', '/admin/accountancy/xero/organisations', 'POST', {}, 'Organisations read again')} disabled={!!busy}>
                      {busy === 'orgs' ? <IconLoader2 className="size-4 animate-spin" /> : <IconRefresh className="size-4" />} Read again
                    </Button>
                  )}
                </div>
                <div className="divide-y rounded-lg border">
                  {s.organisations.map((o) => {
                    const linked = byTenant(o.tenant_id)
                    return (
                      <div key={o.tenant_id} className="grid items-center gap-2 p-2 text-sm sm:grid-cols-[1fr_14rem]">
                        <div className="min-w-0">
                          <p className="truncate font-medium">{o.name}</p>
                          <p className="text-xs text-muted-foreground">{o.number ? `Company number ${o.number}` : 'No company number in Xero'}</p>
                        </div>
                        <select
                          className="h-9 rounded-[10px] border bg-background px-2 text-sm"
                          value={linked[0] || ''}
                          onChange={(e) => {
                            if (e.target.value) linkCompany(e.target.value, o.tenant_id)
                            else if (linked[0]) linkCompany(linked[0], '')
                          }}
                          aria-label={`Company for ${o.name}`}
                        >
                          <option value="">Not linked</option>
                          {companies.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    )
                  })}
                  {!s.organisations.length && <p className="p-3 text-sm text-muted-foreground">No organisations allowed yet. Connect again and tick them on Xero’s page.</p>}
                </div>
              </div>
            )}
          </div>
        )}
        {s && canEdit && (
          <DialogFooter className="gap-2">
            {s.connected && (
              <Button variant="ghost" onClick={() => run('disconnect', '/admin/accountancy/xero/disconnect', 'POST', {}, 'Xero disconnected')} disabled={!!busy}>
                Disconnect
              </Button>
            )}
            <Button variant="outline" onClick={save} disabled={!!busy || !clientId}>
              Save
            </Button>
            <Button onClick={connect} disabled={!!busy || !clientId || (!s.has_secret && !secret)}>
              {busy === 'connect' ? <IconLoader2 className="size-4 animate-spin" /> : <IconPlugConnected className="size-4" />} {s.connected ? 'Connect again' : 'Connect Xero'}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}

const TONE = {
  stop: 'border-red-200 bg-red-50 text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200',
  warn: 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200',
  info: 'border-border bg-muted/30 text-foreground',
}
function Checks({ checks }) {
  if (!checks?.length) return null
  return (
    <div className="space-y-2">
      {checks.map((c, i) => (
        <p key={i} className={`flex gap-2 rounded-lg border p-2.5 text-sm ${TONE[c.level] || TONE.info}`}>
          {c.level === 'info' ? <IconInfoCircle className="mt-0.5 size-4 shrink-0" /> : <IconAlertTriangle className="mt-0.5 size-4 shrink-0" />}
          <span>{c.text}</span>
        </p>
      ))}
    </div>
  )
}

/** The guide's "Use the books in Xero" step. xero: {settings, figures} kept by the guide. */
export function XeroStep({ companyId, periodStart, periodEnd, xero, setXero, onApply, onSkip }) {
  const [busy, setBusy] = useState(false)
  const s = xero.settings
  const tenant = s?.links?.[String(companyId)] || ''
  const f = xero.figures

  const read = async () => {
    setBusy(true)
    const res = await apiRequest(`/admin/accountancy/${companyId}/xero?start=${periodStart}&end=${periodEnd}`, { silent: true, label: 'Xero' })
    setBusy(false)
    if (!res.ok) return toastFail(undefined, res.reason || 'Could not read Xero')
    setXero((x) => ({ ...x, figures: res.data.data.figures }))
  }
  const choose = async (t) => {
    const res = await apiRequest(`/admin/accountancy/${companyId}/xero`, { method: 'PUT', body: { tenant_id: t }, silent: true, label: 'Xero' })
    if (!res.ok) return toastFail(undefined, res.reason || 'Not linked')
    setXero((x) => ({ ...x, settings: { ...x.settings, links: res.data.data.links }, figures: null }))
  }
  const costs = f ? COST_GROUPS.reduce((sum, g) => sum + (Number(f.answers[`cost_${g.key}`]) || 0), 0) : 0

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-lg font-semibold tracking-tight">Use the books in Xero</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          If this company’s bookkeeping is in Xero, we read its profit and loss and balance sheet for the year and fill in the next questions. You can still change
          anything. Nothing in Xero is changed.
        </p>
      </div>
      <div className="grid gap-1.5">
        <label className="text-sm font-medium" htmlFor="xero-org">
          Xero organisation
        </label>
        <select id="xero-org" className="h-9 rounded-[10px] border bg-background px-2 text-sm" value={tenant} onChange={(e) => choose(e.target.value)}>
          <option value="">Choose…</option>
          {(s?.organisations || []).map((o) => (
            <option key={o.tenant_id} value={o.tenant_id}>
              {o.name}
              {o.number ? ` (${o.number})` : ''}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={read} disabled={!tenant || busy}>
          {busy ? <IconLoader2 className="size-4 animate-spin" /> : <IconRefresh className="size-4" />} {f ? 'Read again' : 'Read from Xero'}
        </Button>
        {!f && (
          <Button type="button" variant="ghost" onClick={onSkip}>
            Skip, the books are not in Xero
          </Button>
        )}
      </div>
      {f && (
        <>
          <div className="grid gap-1 rounded-xl border bg-muted/20 p-3 text-sm sm:grid-cols-2">
            <span>
              Sales <strong>{pounds(f.answers.sales)}</strong>
            </span>
            <span>
              Business costs <strong>{pounds(costs)}</strong>
            </span>
            <span>
              Profit in Xero before tax <strong>{pounds(f.xero.profit_before_tax)}</strong>
            </span>
            <span>
              Bank at the year end <strong>{pounds(f.answers.bank)}</strong>
            </span>
            {f.answers.equipment_cost && <span>Equipment bought {pounds(f.answers.equipment_cost)}</span>}
            {f.answers.dividends && <span>Dividends {pounds(f.answers.dividends)}</span>}
            {f.answers.director_owed && <span>Owed to the director {pounds(f.answers.director_owed)}</span>}
            {f.answers.director_owes && <span>Director owes the company {pounds(f.answers.director_owes)}</span>}
          </div>
          <Checks checks={f.checks} />
          <details className="rounded-xl border p-3 text-sm">
            <summary className="cursor-pointer font-medium">Every Xero account used ({f.accounts.length})</summary>
            <div className="mt-2 max-h-64 divide-y overflow-y-auto">
              {f.accounts.map((acc, i) => (
                <div key={i} className="grid grid-cols-[1fr_auto] gap-x-3 py-1.5 sm:grid-cols-[1fr_7rem_12rem]">
                  <span className="truncate">
                    {acc.code ? `${acc.code} · ` : ''}
                    {acc.name}
                  </span>
                  <span className="text-right tabular-nums">{pounds(acc.amount)}</span>
                  <span className="col-span-2 truncate text-xs text-muted-foreground sm:col-span-1">{acc.to.replace(/^cost_/, 'cost: ').replace(/_/g, ' ')}</span>
                </div>
              ))}
            </div>
          </details>
          <div className="flex justify-end">
            <Button type="button" onClick={() => onApply(f)}>
              Use these figures
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

const COMPARE = [
  ['sales', 'Sales'],
  ['other_income', 'Other income'],
  ...COST_GROUPS.map((g) => [`cost_${g.key}`, g.label]),
  ['equipment_cost', 'Equipment bought'],
  ['bank', 'Bank at the year end'],
  ['customers_owe', 'Owed to the company'],
  ['bills_unpaid', 'Bills and loans owed'],
  ['director_owed', 'Owed to the director'],
  ['director_owes', 'Director owes the company'],
  ['dividends', 'Dividends'],
]

/** Review step: the answers against the books in Xero (and the bank statements, if uploaded). */
export function XeroCheck({ answers, figures, bankInfo, profitBeforeTax }) {
  if (!figures) return null
  const val = (o, k) => Number(o?.[k]) || 0
  const rows = COMPARE.map(([k, label]) => ({ k, label, mine: val(answers, k), xero: val(figures.answers, k) })).filter((r) => r.mine || r.xero)
  const diffs = rows.filter((r) => Math.abs(r.mine - r.xero) > 1)
  const extra = []
  if (bankInfo?.bank !== undefined && Math.abs(Number(bankInfo.bank) - val(figures.answers, 'bank')) > 1) {
    extra.push({
      level: 'warn',
      text: `The bank statements end the year with ${pounds(bankInfo.bank)} but Xero has ${pounds(figures.answers.bank)}: some bank lines are not in Xero or not reconciled. Reconcile the bank in Xero first.`,
    })
  }
  const pbtGap = profitBeforeTax - figures.xero.profit_before_tax
  if (Math.abs(pbtGap) > 1) {
    extra.push({
      level: 'info',
      text: `Profit before tax here is ${pounds(profitBeforeTax)}; in Xero it is ${pounds(figures.xero.profit_before_tax)} (difference ${pounds(pbtGap)}). Depreciation is worked out differently${diffs.length ? ' and some answers differ from Xero (listed above)' : ''}.`,
    })
  }
  return (
    <div className="space-y-2 rounded-xl border p-3">
      <p className="flex items-center gap-2 text-sm font-medium">
        {diffs.length ? <IconAlertTriangle className="size-4 text-amber-600" /> : <IconCircleCheck className="size-4 text-emerald-600" />}
        Checked against Xero{figures.organisation ? ` (${figures.organisation})` : ''}: {diffs.length ? `${diffs.length} different` : 'the answers match the books'}
      </p>
      {diffs.length > 0 && (
        <div className="divide-y rounded-lg border text-sm">
          <div className="grid grid-cols-[1fr_6rem_6rem] gap-2 p-2 text-xs text-muted-foreground">
            <span />
            <span className="text-right">Here</span>
            <span className="text-right">Xero</span>
          </div>
          {diffs.map((r) => (
            <div key={r.k} className="grid grid-cols-[1fr_6rem_6rem] gap-2 p-2">
              <span>{r.label}</span>
              <span className="text-right tabular-nums">{pounds(r.mine)}</span>
              <span className="text-right tabular-nums">{pounds(r.xero)}</span>
            </div>
          ))}
        </div>
      )}
      <Checks checks={[...figures.checks.filter((c) => c.level !== 'info'), ...extra]} />
    </div>
  )
}
