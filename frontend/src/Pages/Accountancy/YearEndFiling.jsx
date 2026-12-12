import { useEffect, useMemo, useRef, useState } from 'react'
import { IconAlertTriangle, IconArrowLeft, IconArrowRight, IconCircleCheck, IconEye, IconLoader2, IconSend } from '@tabler/icons-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { apiRequest } from '@/lib/api'
import { toastFail } from '@/lib/toastActions'
import { COST_GROUPS, n, plan } from './yearEndPlan'
import BankStatements from './BankStatements'
import { XeroCheck, XeroStep } from './XeroPanel'
import BookkeepingReport from './BookkeepingReport'

/**
 * Accountancy › Year-end filing, guided: one simple question at a time, in plain words, for someone who knows nothing
 * about accounts. The answers become the Companies House accounts and the Company Tax Return (yearEndPlan.js), which
 * go out through the same filing services as the detailed screens (ChFiling.jsx, Ct600Filing.jsx).
 */

const today = () => new Date().toISOString().slice(0, 10)
const money = (v) => `£${Math.round(Number(v) || 0).toLocaleString('en-GB')}`
const longDate = (v) => (v ? new Date(`${v}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '')

function Question({ title, hint, children }) {
  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-lg font-semibold tracking-tight">{title}</h3>
        {hint && <p className="mt-1 text-sm text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </div>
  )
}

function YesNo({ value, onChange, yes = 'Yes', no = 'No' }) {
  return (
    <div className="flex gap-2">
      {[
        ['yes', yes],
        ['no', no],
      ].map(([k, l]) => (
        <Button key={k} type="button" variant={value === k ? 'default' : 'outline'} onClick={() => onChange(k)} className="min-w-24">
          {l}
        </Button>
      ))}
    </div>
  )
}

function Amount({ label, hint, value, onChange, autoFocus }) {
  return (
    <div className="grid gap-1 sm:grid-cols-[1fr_11rem] sm:items-center sm:gap-4">
      <div>
        <Label className="text-sm">{label}</Label>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      <div className="relative">
        <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground">£</span>
        <Input inputMode="numeric" className="pl-7 text-right tabular-nums" value={value ?? ''} placeholder="0" onChange={(e) => onChange(e.target.value)} autoFocus={autoFocus} />
      </div>
    </div>
  )
}

function TextField({ label, hint, value, onChange, type = 'text', placeholder }) {
  return (
    <div className="grid gap-1.5">
      <Label className="text-sm">{label}</Label>
      <Input type={type} value={value ?? ''} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

function Note({ tone = 'warn', children }) {
  const cls =
    tone === 'stop'
      ? 'border-red-300/60 bg-red-50 text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200'
      : tone === 'ok'
        ? 'border-emerald-300/60 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200'
        : 'border-amber-300/60 bg-amber-50 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200'
  const Icon = tone === 'ok' ? IconCircleCheck : IconAlertTriangle
  return (
    <div className={`flex gap-2 rounded-xl border p-3 text-sm ${cls}`}>
      <Icon className="mt-0.5 size-4 shrink-0" />
      <div>{children}</div>
    </div>
  )
}

export default function YearEndFilingDialog({ open, onClose, company, canSubmit, onFiled }) {
  const companyId = company?.id
  const [pre, setPre] = useState(null)
  const [a, setA] = useState({})
  const [step, setStep] = useState(0)
  const [tax, setTax] = useState(null)
  const [taxProblems, setTaxProblems] = useState([])
  const [busy, setBusy] = useState('')
  const [alsoCt, setAlsoCt] = useState(true)
  const [result, setResult] = useState(null)
  const [bankState, setBankState] = useState({})
  const [bankInfo, setBankInfo] = useState(null)
  const [xero, setXero] = useState({ settings: null, figures: null, used: false })
  const timer = useRef(null)
  const [approvedSig, setApprovedSig] = useState('')

  useEffect(() => {
    if (!open || !companyId) return
    apiRequest(`/admin/accountancy/${companyId}/year-end`, { label: 'Year-end filing' }).then((res) => {
      if (!res.ok) return
      const p = res.data.data.prefill
      setPre(p)
      setA({
        utr: p.utr,
        director: p.director,
        activity: p.principal_activity,
        auth_code: '',
        approval_date: today(),
        share_capital: '1',
        shares_paid: 'yes',
        first_year: p.last_year ? 'no' : undefined,
      })
    })
    apiRequest(`/admin/accountancy/${companyId}/bank-rules`, { silent: true, label: 'Bank' }).then((res) => {
      if (res.ok) setBankState((x) => ({ ...x, rules: res.data.data.rules || {} }))
    })
    apiRequest('/admin/accountancy/xero-settings', { silent: true, label: 'Xero' }).then((res) => {
      if (res.ok) setXero((x) => ({ ...x, settings: res.data.data.settings }))
    })
  }, [open, companyId])

  const set = (k) => (v) => setA((x) => ({ ...x, [k]: v }))
  const setPeriod = (k) => (v) => setPre((p) => ({ ...p, [k]: v }))
  const dormant = a.traded === 'no'

  const steps = useMemo(() => {
    const s = ['company', 'traded', 'last_year']
    if (!dormant && xero.settings?.connected) s.push('xero')
    if (!dormant) s.push('bank', 'money_in', 'money_out', 'equipment')
    s.push('year_end')
    if (!dormant) s.push('tax')
    s.push('about', 'report', 'review')
    return s
  }, [dormant, xero.settings?.connected])
  const current = steps[Math.min(step, steps.length - 1)]
  const p = useMemo(() => (pre ? plan(a, pre, tax || 0) : null), [a, pre, tax])

  // the tax is worked out on the server (the same calculation the CT600 uses) once the money questions are answered
  const taxInput = p && !p.dormant ? JSON.stringify(p.taxInput) : null
  useEffect(() => {
    if (!taxInput || !companyId) return undefined
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      apiRequest(`/admin/accountancy/${companyId}/ct600/calculate`, { method: 'POST', body: JSON.parse(taxInput), silent: true, label: 'Tax' }).then((res) => {
        if (!res.ok) return
        setTax(Number(res.data.data.summary.tax_payable) || 0)
        setTaxProblems(res.data.data.problems || [])
      })
    }, 400)
    return () => clearTimeout(timer.current)
  }, [taxInput, companyId])

  const canGoOn = () => {
    if (current === 'company') return pre?.period_start && pre?.period_end && (pre.auth_code || a.auth_code) && (dormant || /^\d{10}$/.test(String(a.utr || '').replace(/\s/g, '')))
    if (current === 'traded') return a.traded && (a.traded === 'yes' || a.ever_traded)
    if (current === 'last_year') return pre?.last_year || a.first_year === 'yes' || (a.first_year === 'no' && a.prior_start && a.prior_end)
    if (current === 'equipment') return a.equipment
    if (current === 'tax') return a.losses && a.associated
    if (current === 'report') return approved
    if (current === 'about') return (dormant || (a.activity || '').trim().length > 2) && (a.director || '').trim().length > 1 && a.approval_date
    return true
  }

  const preview = async (which) => {
    setBusy(`preview-${which}`)
    const res =
      which === 'accounts'
        ? await apiRequest(`/admin/accountancy/${companyId}/ch-filing/preview`, { method: 'POST', body: p.ch, label: 'Preview' })
        : await apiRequest(`/admin/accountancy/${companyId}/ct600/preview`, { method: 'POST', body: { ...p.ct, doc: 'computations' }, label: 'Preview' })
    setBusy('')
    if (!res.ok) return
    const url = URL.createObjectURL(new Blob([res.data.data.html], { type: 'text/html' }))
    window.open(url, '_blank', 'noopener')
    setTimeout(() => URL.revokeObjectURL(url), 60000)
  }

  const file = async () => {
    setBusy('file')
    const out = {}
    const ch = await apiRequest(`/admin/accountancy/${companyId}/ch-filing/submit`, { method: 'POST', body: p.ch, label: 'Companies House', silent: true })
    out.ch = ch.ok ? ch.data.data.submission : { status: 'ERROR', message: ch.reason, errors: (ch.data?.problems || []).map((t) => ({ text: t })) }
    if (alsoCt && ch.ok && !['ERROR', 'REJECT'].includes(out.ch?.status)) {
      const ct = await apiRequest(`/admin/accountancy/${companyId}/ct600/submit`, { method: 'POST', body: { ...p.ct, utr: String(p.ct.utr).replace(/\s/g, '') }, label: 'HMRC', silent: true })
      out.ct = ct.ok ? ct.data.data.submission : { status: 'ERROR', message: ct.reason, errors: (ct.data?.problems || []).map((t) => ({ text: t })) }
    }
    setBusy('')
    setResult(out)
    if (out.ch?.status === 'ERROR') toastFail(undefined, out.ch.message || 'Not sent')
    onFiled?.()
  }

  const ready = pre && (pre.ch_ready && (!alsoCt || pre.ct_ready))
  // the director's OK on the bookkeeping report holds only for the figures they saw: any change asks again
  const sig = p ? JSON.stringify([p.sales, p.otherIncome, p.costTotal, p.depreciation, p.taxForYear, p.netAssets, p.dividends, a.director, pre?.period_end]) : ''
  const approved = !!sig && approvedSig === sig
  const stops = p
    ? [
        ...p.stops,
        ...(dormant ? [] : taxProblems.filter((t) => !/Accounts:/.test(t) && !/principal activity/i.test(t))),
        ...(!dormant && bankInfo?.unknown > 0
          ? [`${bankInfo.unknown} bank ${bankInfo.unknown === 1 ? 'payment is' : 'payments are'} marked “I don’t know” (£${bankInfo.unknownAmount.toLocaleString('en-GB')}). Ask the accountant what they were, then answer them in the bank statements step.`]
          : []),
      ]
    : []

  const body = () => {
    if (!pre || !p) {
      return (
        <p className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
          <IconLoader2 className="size-4 animate-spin" /> Loading…
        </p>
      )
    }
    switch (current) {
      case 'company':
        return (
          <Question title={`Let’s file ${pre.company_name}’s year-end`} hint="We send the yearly accounts to Companies House and the tax return to HMRC. Check the dates below first.">
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField label="Financial year starts" type="date" value={pre.period_start} onChange={setPeriod('period_start')} />
              <TextField label="Financial year ends" type="date" value={pre.period_end} onChange={setPeriod('period_end')} hint="Companies House shows this as the “accounts made up to” date." />
              <TextField
                label="Corporation Tax UTR"
                value={a.utr}
                onChange={set('utr')}
                placeholder="10 digits"
                hint="On letters from HMRC about Corporation Tax, or in the company’s HMRC online account."
              />
              {!pre.auth_code && (
                <TextField label="Companies House authentication code" value={a.auth_code} onChange={set('auth_code')} placeholder="6 characters" hint="The code Companies House posted to the registered office." />
              )}
            </div>
          </Question>
        )
      case 'traded':
        return (
          <Question title="Did the company do any business this year?" hint="For example: it sold something, was paid by a customer, or paid any bill or salary.">
            <YesNo value={a.traded} onChange={set('traded')} />
            {a.traded === 'no' && (
              <div className="space-y-2 pt-2">
                <p className="text-sm font-medium">Has the company ever done any business since it was set up?</p>
                <YesNo value={a.ever_traded} onChange={set('ever_traded')} />
                <p className="text-xs text-muted-foreground">A company with no business all year is “dormant”: its accounts are very short.</p>
              </div>
            )}
          </Question>
        )
      case 'last_year':
        if (pre.last_year) {
          const b = pre.last_year.balance_sheet || {}
          return (
            <Question title="Last year’s figures" hint="The accounts show last year next to this year. We took them from the filing made for the year before.">
              <Note tone="ok">
                Last year ({longDate(pre.last_year.period_start)} to {longDate(pre.last_year.period_end)}): the company was worth {money(n(b.equity))} at the end of that year.
              </Note>
            </Question>
          )
        }
        return (
          <Question title="Is this the company’s first financial year?" hint="The first year starts on the day the company was set up.">
            <YesNo value={a.first_year} onChange={set('first_year')} />
            {a.first_year === 'no' && (
              <div className="space-y-3 pt-2">
                <p className="text-sm text-muted-foreground">Copy these from last year’s accounts (the balance sheet and profit and loss), or ask whoever filed them.</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <TextField label="Last year started" type="date" value={a.prior_start} onChange={set('prior_start')} />
                  <TextField label="Last year ended" type="date" value={a.prior_end} onChange={set('prior_end')} />
                </div>
                <Amount label="Equipment and other fixed assets" value={a.prior_fixed} onChange={set('prior_fixed')} />
                <Amount label="Bank and money owed to the company (current assets)" value={a.prior_current} onChange={set('prior_current')} />
                <Amount label="Money the company owed (creditors)" value={a.prior_creditors} onChange={set('prior_creditors')} />
                <Amount label="Last year’s sales" value={a.prior_sales} onChange={set('prior_sales')} />
                <Amount label="Last year’s total costs" value={a.prior_costs} onChange={set('prior_costs')} />
                <Amount label="Last year’s Corporation Tax" value={a.prior_tax} onChange={set('prior_tax')} />
              </div>
            )}
          </Question>
        )
      case 'xero':
        return (
          <XeroStep
            companyId={companyId}
            periodStart={pre.period_start}
            periodEnd={pre.period_end}
            xero={xero}
            setXero={setXero}
            onApply={(f) => {
              // last year's figures come from Xero only when there is no earlier filing and none were typed
              const prior = !pre.last_year && a.first_year === 'no' && !a.prior_current ? f.prior : {}
              setA((x) => ({ ...x, ...Object.fromEntries(Object.entries({ ...f.answers, ...prior }).filter(([, v]) => v !== undefined)) }))
              setXero((x) => ({ ...x, used: true }))
              setStep((s) => s + 1)
            }}
            onSkip={() => setStep((s) => s + 1)}
          />
        )
      case 'bank':
        return (
          <BankStatements
            companyName={pre.company_name}
            periodStart={pre.period_start}
            periodEnd={pre.period_end}
            state={bankState}
            setState={setBankState}
            onApply={(answers, info, rules) => {
              setBankState((x) => ({ ...x, rules }))
              apiRequest(`/admin/accountancy/${companyId}/bank-rules`, { method: 'PUT', body: { rules }, silent: true, label: 'Bank' })
              // with the books from Xero, the statements only check Xero (the review compares them)
              if (!xero.used) setA((x) => ({ ...x, ...answers }))
              setBankInfo({ ...info, bank: answers.bank, fromStatements: !xero.used })
              setStep((s) => s + 1)
            }}
            onSkip={() => setStep((s) => s + 1)}
            checkOnly={xero.used}
          />
        )
      case 'money_in':
        return (
          <Question title="How much money did the company earn?" hint={`Between ${longDate(pre.period_start)} and ${longDate(pre.period_end)}. Count what customers were charged in that time, even if some was paid later.`}>
            {(xero.used || bankInfo?.fromStatements) && (
              <Note tone="ok">Filled in from {xero.used ? 'the books in Xero' : 'the bank statements'}. Change anything that is not right.</Note>
            )}
            <Amount label="Sales" hint="Everything customers paid or owe for the company’s work or products." value={a.sales} onChange={set('sales')} autoFocus />
            <Amount label="Other income" hint="Bank interest, grants, anything that is not a sale." value={a.other_income} onChange={set('other_income')} />
          </Question>
        )
      case 'money_out':
        return (
          <Question title="What did the company spend on the business?" hint="Only business costs. Money the director took for themselves, or loans, do not go here. Leave a line empty if it is nothing.">
            <div className="space-y-3">
              {COST_GROUPS.map((g, i) => (
                <Amount key={g.key} label={g.label} hint={g.hint} value={a[`cost_${g.key}`]} onChange={set(`cost_${g.key}`)} autoFocus={i === 0} />
              ))}
            </div>
            <p className="pt-1 text-right text-sm text-muted-foreground">Total {money(p.costTotal)}</p>
          </Question>
        )
      case 'equipment':
        return (
          <Question title="Did the company buy equipment this year?" hint="Things that last more than a year: a laptop, phone, furniture, machinery. Not monthly bills.">
            <YesNo value={a.equipment} onChange={set('equipment')} />
            {a.equipment === 'yes' && (
              <div className="pt-2">
                <Amount label="Total cost of the equipment bought this year" value={a.equipment_cost} onChange={set('equipment_cost')} autoFocus />
                <p className="mt-2 text-xs text-muted-foreground">
                  The accounts spread its cost over the years it is used (25% a year). For tax, the full cost is claimed this year.
                </p>
              </div>
            )}
          </Question>
        )
      case 'year_end':
        return (
          <Question title={`On ${longDate(pre.period_end)}, the last day of the year…`} hint="Use the bank statement for that day.">
            {bankInfo && (bankInfo.directorOut > 0 || bankInfo.directorIn > 0 || bankInfo.loan !== 0) && (
              <Note>
                The bank statements show this year
                {bankInfo.directorOut > 0 && <> the director took {money(bankInfo.directorOut)}</>}
                {bankInfo.directorOut > 0 && bankInfo.directorIn > 0 && ' and'}
                {bankInfo.directorIn > 0 && <> the director put in {money(bankInfo.directorIn)}</>}
                {bankInfo.loan !== 0 && <> loans of {money(Math.abs(bankInfo.loan))} {bankInfo.loan > 0 ? 'received' : 'repaid'}</>}. Together with what was owed at the start of the year, that
                gives the director’s balance below.
              </Note>
            )}
            <div className="space-y-3">
              <Amount label="Money in the company’s bank accounts" hint="Add all accounts together, in pounds." value={a.bank} onChange={set('bank')} autoFocus />
              {!dormant && <Amount label="Money customers still owed the company" value={a.customers_owe} onChange={set('customers_owe')} />}
              {!dormant && <Amount label="Bills and loans the company still owed" hint="Unpaid supplier bills, and any loan balance." value={a.bills_unpaid} onChange={set('bills_unpaid')} />}
              <Amount label="Money the company owed the director" hint="For example, company costs the director paid from their own pocket and was not paid back yet." value={a.director_owed} onChange={set('director_owed')} />
              <Amount label="Money the director owed the company" hint="If the director took out more than was put in or earned." value={a.director_owes} onChange={set('director_owes')} />
              {!dormant && <Amount label="Corporation Tax from earlier years still not paid" value={a.old_tax_owed} onChange={set('old_tax_owed')} />}
              {!dormant && <Amount label="Dividends paid to shareholders this year" value={a.dividends} onChange={set('dividends')} />}
              <Amount label="Share capital" hint="The value of all the company’s shares, usually £1 or £100." value={a.share_capital} onChange={set('share_capital')} />
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <span className="text-sm">Was the share money paid to the company?</span>
                <YesNo value={a.shares_paid} onChange={set('shares_paid')} />
              </div>
            </div>
          </Question>
        )
      case 'tax':
        return (
          <Question title="A few tax questions">
            <div className="space-y-4">
              <div className="space-y-2">
                <p className="text-sm font-medium">Did the company make a loss in an earlier year that has not been used yet?</p>
                <YesNo value={a.losses} onChange={set('losses')} />
                {a.losses === 'yes' && <Amount label="Loss still to use" hint="From last year’s tax return (losses carried forward)." value={a.losses_amount} onChange={set('losses_amount')} />}
              </div>
              <div className="space-y-2">
                <p className="text-sm font-medium">Does the same owner control any other company?</p>
                <YesNo value={a.associated} onChange={set('associated')} />
                {a.associated === 'yes' && (
                  <Amount label="How many other companies" hint="They share the lower tax rate band." value={a.associated_count} onChange={set('associated_count')} />
                )}
              </div>
              <Amount
                label="Corporation Tax for this year already paid to HMRC"
                hint={bankInfo && bankInfo.hmrc > 0 ? `The bank statements show ${money(bankInfo.hmrc)} paid to HMRC this year: count only what was for this year’s tax.` : undefined}
                value={a.tax_paid}
                onChange={set('tax_paid')}
              />
              <div className="space-y-2">
                <p className="text-sm font-medium">Did it sell to customers outside the UK?</p>
                <div className="flex flex-wrap gap-2">
                  {[
                    ['services', 'Yes, services'],
                    ['goods', 'Yes, goods'],
                    ['both', 'Both'],
                    ['neither', 'No'],
                  ].map(([k, l]) => (
                    <Button key={k} type="button" variant={a.exports === k ? 'default' : 'outline'} onClick={() => set('exports')(k)}>
                      {l}
                    </Button>
                  ))}
                </div>
              </div>
            </div>
          </Question>
        )
      case 'about':
        return (
          <Question title="Last details">
            <div className="grid gap-3">
              {!dormant && <TextField label="What does the company do?" value={a.activity} onChange={set('activity')} placeholder="e.g. Builds mobile apps for small businesses" />}
              <div className="grid gap-3 sm:grid-cols-3">
                <TextField label="Director signing the accounts" value={a.director} onChange={set('director')} />
                <TextField label="Date the director approved them" type="date" value={a.approval_date} onChange={set('approval_date')} />
                <div className="grid gap-1.5">
                  <Label className="text-sm">People working (average)</Label>
                  <Input inputMode="numeric" value={a.employees ?? ''} placeholder="1" onChange={(e) => set('employees')(e.target.value)} />
                  <p className="text-xs text-muted-foreground">Count directors too.</p>
                </div>
              </div>
            </div>
          </Question>
        )
      case 'report':
        return (
          <BookkeepingReport
            company={pre.company_name}
            pre={pre}
            a={a}
            p={p}
            dormant={dormant}
            bankState={bankState}
            bankInfo={bankInfo}
            stops={stops}
            approved={approved}
            onApprove={(v) => setApprovedSig(v ? sig : '')}
          />
        )
      default:
        return review()
    }
  }

  const review = () => {
    const line = (label, value, strong) => (
      <div className={`flex justify-between gap-4 py-1.5 ${strong ? 'border-t font-semibold' : ''}`}>
        <span>{label}</span>
        <span className="tabular-nums">{value}</span>
      </div>
    )
    if (result) {
      const row = (title, s) =>
        s && (
          <Note tone={s.status === 'ACCEPT' || s.status === 'PENDING' ? 'ok' : 'stop'}>
            <p className="font-medium">{title}</p>
            <p>{s.message}</p>
            {(s.errors || []).map((e, i) => (
              <p key={i}>• {e.text || e}</p>
            ))}
          </Note>
        )
      return (
        <Question title="Sent" hint="Results also show on the company’s Companies House and CT600 screens, with Check status.">
          {row('Companies House accounts', result.ch)}
          {row('HMRC tax return', result.ct)}
        </Question>
      )
    }
    return (
      <Question title="Check before filing">
        <div className="rounded-xl border bg-muted/20 p-4 text-sm">
          {!dormant && line('Money earned', money(p.sales + p.otherIncome))}
          {!dormant && line('Business costs', money(p.costTotal))}
          {!dormant && p.depreciation > 0 && line('Equipment cost for this year (25%)', money(p.depreciation))}
          {!dormant && line(p.profitBeforeTax >= 0 ? 'Profit' : 'Loss', money(Math.abs(p.profitBeforeTax)), true)}
          {!dormant && line('Corporation Tax for the year', tax === null ? '…' : money(p.taxForYear), true)}
          {line('What the company is worth at the year end', money(p.netAssets))}
        </div>
        {!dormant && p.taxStillOwed > 0 && p.due && (
          <Note>
            Pay <strong>{money(p.taxStillOwed)}</strong> Corporation Tax to HMRC by <strong>{longDate(p.due.payTax)}</strong>.
          </Note>
        )}
        {p.due && (
          <p className="text-xs text-muted-foreground">
            Deadlines: accounts by {longDate(p.due.accounts)}, tax return by {longDate(p.due.ct600)}.
          </p>
        )}
        {stops.map((t) => (
          <Note key={t} tone="stop">
            {t}
          </Note>
        ))}
        {p.warnings.map((t) => (
          <Note key={t}>{t}</Note>
        ))}
        {!stops.length && <Note tone="ok">Everything adds up.</Note>}
        {xero.figures && <XeroCheck answers={a} figures={xero.figures} bankInfo={bankInfo} profitBeforeTax={p.profitBeforeTax} />}
        <label className="flex items-start gap-2.5 text-sm">
          <Checkbox checked={alsoCt} onCheckedChange={(v) => setAlsoCt(!!v)} className="mt-0.5" />
          <span>
            Also send the Company Tax Return to HMRC
            {dormant && <span className="block text-xs text-muted-foreground">A dormant company only needs one if HMRC sent a notice to file.</span>}
          </span>
        </label>
        {!ready && (
          <Note>
            The firm’s {pre.ch_ready ? 'HMRC' : 'Companies House'} filing account is not set up yet. An admin adds it with “Filing account” / “HMRC account” on the
            Accountancy page.
          </Note>
        )}
        <div className="flex flex-wrap gap-2 pt-1">
          <Button variant="outline" onClick={() => preview('accounts')} disabled={busy === 'preview-accounts'}>
            {busy === 'preview-accounts' ? <IconLoader2 className="size-4 animate-spin" /> : <IconEye className="size-4" />} See the accounts
          </Button>
          {!dormant && (
            <Button variant="outline" onClick={() => preview('tax')} disabled={busy === 'preview-tax'}>
              {busy === 'preview-tax' ? <IconLoader2 className="size-4 animate-spin" /> : <IconEye className="size-4" />} See the tax calculation
            </Button>
          )}
          {canSubmit && (
            <Button className="ml-auto" onClick={file} disabled={!!stops.length || !ready || !approved || busy === 'file' || (!dormant && tax === null)}>
              {busy === 'file' ? <IconLoader2 className="size-4 animate-spin" /> : <IconSend className="size-4" />}
              {pre.ch_live ? 'File now' : 'Send test filing'}
            </Button>
          )}
        </div>
      </Question>
    )
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Year-end filing</DialogTitle>
          <DialogDescription>
            {company?.company_name || company?.name} · Step {Math.min(step, steps.length - 1) + 1} of {steps.length}
          </DialogDescription>
        </DialogHeader>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${((Math.min(step, steps.length - 1) + 1) / steps.length) * 100}%` }} />
        </div>
        <div className="min-h-64 py-2">{body()}</div>
        {current !== 'review' || !result ? (
          <div className="flex justify-between gap-2 border-t pt-4">
            <Button variant="ghost" onClick={() => setStep((s) => Math.max(s - 1, 0))} disabled={step === 0}>
              <IconArrowLeft className="size-4" /> Back
            </Button>
            {current !== 'review' && (
              <Button onClick={() => setStep((s) => Math.min(s + 1, steps.length - 1))} disabled={!pre || !canGoOn()}>
                Next <IconArrowRight className="size-4" />
              </Button>
            )}
          </div>
        ) : (
          <div className="flex justify-end border-t pt-4">
            <Button onClick={onClose}>Done</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
