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
import ManualFiling from './ManualFiling'
import ManualQuestions from './ManualQuestions'
import { answered, manualAnswers, manualQuestions } from './manualPlan'

/**
 * Accountancy › Year-end filing, guided: one simple question at a time, in plain words, for someone who knows nothing
 * about accounts. The answers become the Companies House accounts and the Company Tax Return (yearEndPlan.js), which
 * go out through the same filing services as the detailed screens (ChFiling.jsx, Ct600Filing.jsx).
 *
 * manual="dormant" | "micro" (File accounts › Manual filing) asks only what those accounts need and sends nothing: it ends
 * on the figures to copy into the Companies House website (ManualFiling.jsx). A micro-entity goes through its bank
 * statements, the query sheet the client fills in and a short list of plain questions (manualPlan.js), which work out
 * everything else.
 */

const today = () => new Date().toISOString().slice(0, 10)
const money = (v) => `£${Math.round(Number(v) || 0).toLocaleString('en-GB')}`
const longDate = (v) => (v ? new Date(`${v}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '')

// the steps of a manual filing, as shown at the top
const STEP_NAMES = { bank: 'Bank statement', query: 'What each payment was', questions: 'A few questions', report: 'Check', copy: 'File' }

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
    <div className="grid content-start gap-1.5">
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

export default function YearEndFilingDialog({ open, onClose, company, canSubmit, onFiled, manual = '' }) {
  const companyId = company?.id
  const [pre, setPre] = useState(null)
  const [a, setA] = useState({})
  const [stepAt, setStepAt] = useState(0)
  const [tax, setTax] = useState(null)
  const [taxProblems, setTaxProblems] = useState([])
  const [returns, setReturns] = useState([]) // the tax returns these accounts need: [{period_start, period_end, tax, owed}]
  const [busy, setBusy] = useState('')
  const [alsoCt, setAlsoCt] = useState(true)
  const [result, setResult] = useState(null)
  const [bankState, setBankState] = useState({})
  const [bankInfo, setBankInfo] = useState(null)
  const [xero, setXero] = useState({ settings: null, figures: null, used: false })
  const timer = useRef(null)
  const [approvedSig, setApprovedSig] = useState('')
  const [draft, setDraft] = useState(null) // an unfinished filing found on opening: {step, saved_at…}
  const [confirming, setConfirming] = useState(false)
  const [byHand, setByHand] = useState(false) // "I will file it myself" is open
  const [restart, setRestart] = useState(0)
  const [editYear, setEditYear] = useState(false)
  const [backTo, setBackTo] = useState('') // the step (by name) a saved filing stopped at, until the person moves
  const saver = useRef(null)
  const lastSaved = useRef('')

  useEffect(() => {
    if (!open || !companyId) return
    Promise.all([
      apiRequest(`/admin/accountancy/${companyId}/year-end`, { label: 'Year-end filing' }),
      apiRequest(`/admin/accountancy/${companyId}/year-end-draft`, { silent: true, label: 'Saved answers' }),
    ]).then(([res, saved]) => {
      if (!res.ok) return
      const p = res.data.data.prefill
      let d = saved.ok ? saved.data.data.draft : null
      // the answers of a manual filing are kept in case it is rejected, but they are not this year's once it is filed
      if (manual && p.sent?.ch?.[d?.period_end]) d = null
      setPre(d ? { ...p, period_start: d.period_start || p.period_start, period_end: d.period_end || p.period_end } : p)
      setEditYear(!(d?.period_start || p.period_start) || !(d?.period_end || p.period_end))
      const fresh = {
        utr: p.utr,
        director: p.director,
        activity: p.principal_activity,
        auth_code: '',
        approval_date: today(),
        share_capital: '1',
        shares_paid: 'yes',
        first_year: p.last_year ? 'no' : undefined,
        ...(manual ? { employees: '1' } : {}),
        // a loss left over on last year's return lowers this year's tax
        ...(p.losses_forward > 0 ? { losses: 'yes', losses_amount: String(p.losses_forward) } : {}),
      }
      // manual filing: the kind of accounts was chosen already
      const kind = manual ? { traded: manual === 'dormant' ? 'no' : 'yes' } : {}
      setA({ ...fresh, ...(d?.answers || {}), ...kind })
      if (d) {
        setDraft(d)
        setBackTo(String(d.step || ''))
        setBankState((x) => ({ ...x, choices: d.choices || {}, rates: d.rates || {}, summary: d.bank_summary || null, comments: d.bank_comments || {}, typed: !!d.bank_typed, applied: !!d.bank_info }))
        // saved before the opening balance was kept: the query sheet step works the totals out again
        const old = manual && d.bank_info && !d.bank_typed && d.bank_info.opening === undefined
        if (old) setBackTo('query')
        setBankInfo(old ? null : d.bank_info || null)
        if (old) setBankState((x) => ({ ...x, applied: false }))
        if (d.xero_used) setXero((x) => ({ ...x, used: true }))
        if (typeof d.also_ct === 'boolean' && !manual) setAlsoCt(d.also_ct)
      }
      if (manual) setAlsoCt(false)
    })
    apiRequest(`/admin/accountancy/${companyId}/bank-rules`, { silent: true, label: 'Bank' }).then((res) => {
      if (res.ok) setBankState((x) => ({ ...x, rules: res.data.data.rules || {} }))
    })
    apiRequest('/admin/accountancy/xero-settings', { silent: true, label: 'Xero' }).then((res) => {
      if (res.ok) setXero((x) => ({ ...x, settings: res.data.data.settings }))
    })
  }, [open, companyId, restart, manual])

  const set = (k) => (v) => setA((x) => ({ ...x, [k]: v }))
  const setPeriod = (k) => (v) => setPre((p) => ({ ...p, [k]: v }))
  const dormant = a.traded === 'no'

  const steps = useMemo(() => {
    if (manual === 'dormant') return ['questions', 'copy']
    // someone who types the totals knows the figures: they get the full questions
    if (manual && bankState.typed) return ['bank', 'last_year', 'money_in', 'money_out', 'equipment', 'year_end', 'tax', 'about', 'report', 'copy']
    if (manual) return ['bank', 'query', 'questions', 'report', 'copy']
    const s = ['company', 'traded', 'last_year']
    if (!dormant && xero.settings?.connected) s.push('xero')
    if (!dormant) s.push('bank', 'money_in', 'money_out', 'equipment')
    s.push('year_end')
    if (!dormant) s.push('tax')
    s.push('about', 'report', 'review')
    return s
  }, [dormant, xero.settings?.connected, manual, bankState.typed])
  const step = backTo && steps.includes(backTo) ? steps.indexOf(backTo) : stepAt
  const setStep = (v) => {
    setBackTo('')
    setStepAt(typeof v === 'function' ? v(step) : v)
  }
  const current = steps[Math.min(step, steps.length - 1)]
  // manual filing asks little and works out the rest (manualPlan.js)
  const simple = !!manual && !bankState.typed
  const made = useMemo(() => (pre && simple ? manualAnswers(a, pre, bankInfo, dormant, today()) : { answers: a, stops: [] }), [a, pre, bankInfo, dormant, simple])
  const p = useMemo(() => (pre ? plan(made.answers, pre, tax || 0, undefined, returns) : null), [made, pre, tax, returns])
  const questions = pre && simple ? manualQuestions(a, pre, bankInfo, { dormant, profit: p.profitBeforeTax }) : []

  // the tax is worked out on the server (the same calculation the CT600 uses) once the money questions are answered
  const taxInput = p ? JSON.stringify(p.taxInput) : null
  useEffect(() => {
    if (!taxInput || !companyId) return undefined
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      apiRequest(`/admin/accountancy/${companyId}/ct600/returns`, { method: 'POST', body: JSON.parse(taxInput), silent: true, label: 'Tax' }).then((res) => {
        if (!res.ok) return
        const list = res.data.data.returns
        setTax(list.reduce((s, r) => s + (Number(r.summary.tax_payable) || 0), 0))
        setTaxProblems([...new Set(list.flatMap((r) => r.problems || []))])
        setReturns(list.map((r) => ({ period_start: r.data.period_start, period_end: r.data.period_end, tax: Number(r.summary.tax_payable) || 0, owed: Number(r.summary.outstanding) || 0 })))
      })
    }, 400)
    return () => clearTimeout(timer.current)
  }, [taxInput, companyId])

  const utrOk = /^\d{10}$/.test(String(a.utr || '').replace(/\s/g, ''))

  // the answers are kept as they are typed, so the filing can be carried on another day (not the bank lines, which stay
  // on this computer, and not the authentication code)
  const draftBody = () => {
    const answers = Object.fromEntries(Object.entries(a).filter(([k]) => k !== 'auth_code'))
    return {
      answers,
      period_start: pre?.period_start,
      period_end: pre?.period_end,
      step: current,
      choices: bankState.choices || {},
      rates: bankState.rates || {},
      bank_info: bankInfo,
      ...(manual ? { bank_summary: bankState.summary || null, bank_comments: bankState.comments || {}, bank_typed: !!bankState.typed } : { also_ct: alsoCt }),
      xero_used: xero.used,
    }
  }
  const saveDraft = (text) => {
    if (text === lastSaved.current) return
    lastSaved.current = text
    apiRequest(`/admin/accountancy/${companyId}/year-end-draft`, { method: 'PUT', body: { draft: JSON.parse(text) }, silent: true, label: 'Saved answers' })
  }
  const draftText = pre && step > 0 && !result ? JSON.stringify(draftBody()) : ''
  useEffect(() => {
    if (!draftText) return undefined
    clearTimeout(saver.current)
    saver.current = setTimeout(() => saveDraft(draftText), 1200)
    return () => clearTimeout(saver.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftText])
  const dropDraft = () => {
    clearTimeout(saver.current)
    return apiRequest(`/admin/accountancy/${companyId}/year-end-draft`, { method: 'DELETE', silent: true, label: 'Saved answers' })
  }
  const close = () => {
    clearTimeout(saver.current)
    if (draftText) saveDraft(draftText)
    onClose()
  }

  const canGoOn = () => {
    if (manual && current === 'questions') return !editYear && !!pre?.period_start && !!pre?.period_end && questions.every((q) => answered(q, a))
    if (current === 'company') return pre?.period_start && pre?.period_end && (pre.auth_code || a.auth_code) && (manual !== 'dormant' || a.ever_traded)
    if (manual && current === 'bank') return !!bankState.typed || !!bankState.summary
    if (manual && current === 'query') return !!bankState.applied
    // a dormant company that never traded often has no UTR: only a tax return needs it
    if (current === 'traded') return (a.traded === 'yes' && utrOk) || (a.traded === 'no' && a.ever_traded)
    if (current === 'last_year') return pre?.last_year || (a.first_year === 'yes' && (dormant || !a.trade_start || (a.trade_start >= pre.period_start && a.trade_start <= pre.period_end))) || (a.first_year === 'no' && a.prior_start && a.prior_end)
    if (current === 'equipment') return a.equipment
    if (current === 'tax') return a.losses && a.associated
    if (current === 'report') return approved && !(manual && stops.length)
    if (current === 'about') return String(a.employees ?? '').trim() !== '' && (dormant || !!manual || (a.activity || '').trim().length > 2) && (a.director || '').trim().length > 1 && a.approval_date
    return true
  }

  // why "Next" is grey, in words
  const waitingFor = () => {
    if (!pre || canGoOn()) return ''
    if (current === 'company') {
      if (!pre.period_start || !pre.period_end) return 'Fill in both dates to go on.'
      if (!pre.auth_code && !a.auth_code) return 'Add the Companies House authentication code to go on.'
      return 'Answer Yes or No to go on.'
    }
    if (current === 'last_year') return a.first_year === 'no' ? 'Fill in last year’s dates to go on.' : a.first_year ? '' : 'Answer Yes or No to go on.'
    if (current === 'tax') return 'Answer both questions to go on.'
    if (current === 'questions') {
      const left = questions.filter((q) => !answered(q, a)).length
      return editYear || !pre.period_start || !pre.period_end ? 'Choose the year to go on.' : `${left} ${left === 1 ? 'question' : 'questions'} left`
    }
    if (current === 'report') return stops.length ? 'Sort out the red notes to go on.' : 'Tick the box to go on.'
    if (current === 'about') return 'Fill in every box to go on.'
    return ''
  }

  // the one or two returns to send, made from the final answers
  const finalReturns = async () => {
    const res = await apiRequest(`/admin/accountancy/${companyId}/ct600/returns`, { method: 'POST', body: { ...p.ct, utr: String(p.ct.utr).replace(/\s/g, '') }, label: 'Tax return', silent: true })
    return res.ok ? res.data.data.returns : null
  }

  const preview = async (which, at = 0) => {
    setBusy(which === 'accounts' ? 'preview-accounts' : `preview-tax-${at}`)
    const one = which === 'accounts' ? null : (await finalReturns())?.[at]
    const res =
      which === 'accounts'
        ? await apiRequest(`/admin/accountancy/${companyId}/ch-filing/preview`, { method: 'POST', body: p.ch, label: 'Preview' })
        : one
          ? await apiRequest(`/admin/accountancy/${companyId}/ct600/preview`, { method: 'POST', body: { ...one.data, doc: 'computations' }, label: 'Preview' })
          : { ok: false }
    setBusy('')
    if (!res.ok) return
    const url = URL.createObjectURL(new Blob([res.data.data.html], { type: 'text/html' }))
    window.open(url, '_blank', 'noopener')
    setTimeout(() => URL.revokeObjectURL(url), 60000)
  }

  const file = async () => {
    setBusy('file')
    setConfirming(false)
    const out = { ct: [] }
    // the returns are made before anything goes out: the accounts must carry the same tax as the returns
    const list = alsoCt && !ctSent ? await finalReturns() : []
    if (!list || (list.length && !dormant && Math.round(list.reduce((s, r) => s + Number(r.summary.tax_payable), 0)) !== p.taxForYear)) {
      setBusy('')
      toastFail(undefined, 'The tax is still being worked out. Nothing was sent: wait a moment and try again.')
      return
    }
    const failed = (r) => ({ status: 'ERROR', message: r.reason, errors: (r.data?.problems || []).filter((t) => t !== r.reason).map((t) => ({ text: t })) })
    if (chSent) {
      out.ch = { status: 'ACCEPT', message: 'Already sent to Companies House earlier: not sent again.' }
    } else {
      const ch = await apiRequest(`/admin/accountancy/${companyId}/ch-filing/submit`, { method: 'POST', body: p.ch, label: 'Companies House', silent: true })
      out.ch = ch.ok ? ch.data.data.submission : failed(ch)
    }
    if (!['ERROR', 'REJECT'].includes(out.ch?.status)) {
      for (const r of list) {
        if (pre.ct_live && pre.sent?.ct?.[r.data.period_end]) continue
        const ct = await apiRequest(`/admin/accountancy/${companyId}/ct600/submit`, { method: 'POST', body: r.data, label: 'HMRC', silent: true })
        const got = ct.ok ? ct.data.data.submission : failed(ct)
        out.ct.push({ ...got, from: r.data.period_start, to: r.data.period_end })
        if (['ERROR', 'REJECT'].includes(got.status)) break
      }
    }
    setBusy('')
    setResult(out)
    // what went out for real cannot go twice: remember it for "Go back and fix"
    const gone = (s, live) => live && s && !['ERROR', 'REJECT'].includes(s.status)
    setPre((x) => ({
      ...x,
      sent: {
        ch: { ...(x.sent?.ch || {}), ...(gone(out.ch, x.ch_live) ? { [x.period_end]: out.ch.status } : {}) },
        ct: { ...(x.sent?.ct || {}), ...Object.fromEntries(out.ct.filter((r) => gone(r, x.ct_live)).map((r) => [r.to, r.status])) },
      },
    }))
    const fault = [out.ch, ...out.ct].find((s) => s && ['ERROR', 'REJECT'].includes(s.status))
    if (fault) toastFail(undefined, fault.message || 'Not sent')
    else if (pre.ch_live && (!alsoCt || pre.ct_live)) dropDraft()
    onFiled?.()
  }

  // real filings already sent for this year end (they are never sent twice)
  const chSent = !!pre?.sent?.ch?.[pre.period_end] // sent for real, or filed by hand
  const ctSent = !!(pre?.ct_live && pre.sent?.ct?.[pre.period_end]) && returns.every((r) => pre.sent.ct[r.period_end])
  const ready = pre && (chSent || pre.ch_ready) && (!alsoCt || ctSent || pre.ct_ready)
  const allSent = chSent && (!alsoCt || ctSent)
  // Companies House and HMRC are switched from test to live separately
  const chReal = pre?.ch_live && !chSent
  const ctReal = alsoCt && pre?.ct_live && !ctSent
  // the director's OK on the bookkeeping report holds only for the figures they saw: any change asks again
  const sig = p ? JSON.stringify([p.sales, p.otherIncome, p.costTotal, p.depreciation, p.taxForYear, p.netAssets, p.dividends, p.ch.director, pre?.period_end]) : ''
  const approved = !!sig && approvedSig === sig
  const stops = p
    ? [
        ...p.stops.map((t) =>
          simple && t.startsWith('The figures do not add up')
            ? `The figures differ by ${money(Math.abs(p.gap))}. Usually the statement of another company account, or a month, has not been added${pre?.last_year || a.first_year === 'yes' || pre?.first_accounts ? '' : ', or a number from last year’s accounts was copied wrong'}. Go back and check, or ask an accountant.`
            : t
        ),
        // what stops the tax return only matters when it is sent
        ...(alsoCt && !dormant ? taxProblems.filter((t) => !/^Accounts: (The approval|The accounts can only|Enter)/.test(t) && !/principal activity/i.test(t)).map((t) => t.replace(/^Accounts: /, '')) : []),
        ...(alsoCt && dormant && !utrOk ? ['The tax return needs the company’s UTR (10 digits, first step). If HMRC did not ask for a return, untick “Also send the Company Tax Return” below.'] : []),
        ...made.stops,
        ...(manual && pre?.period_end >= today() ? [`This financial year ends on ${longDate(pre.period_end)}. The accounts can be filed only after that day.`] : []),
        ...(!simple && a.approval_date && pre?.period_end && a.approval_date <= pre.period_end ? ['The director can only approve the accounts after the year has ended. Change the approval date (Last details).'] : []),
        ...(!simple && a.approval_date > today() ? ['The approval date is in the future. Change it (Last details).'] : []),
        ...(p.ch.auth_code || manual ? [] : ['The Companies House authentication code is missing (first step).']),
        ...(!dormant && bankInfo?.unknown > 0
          ? [`${bankInfo.unknown} bank ${bankInfo.unknown === 1 ? 'payment is' : 'payments are'} marked “I don’t know” (£${bankInfo.unknownAmount.toLocaleString('en-GB')}). Ask the accountant what they were, then answer them in the bank statements step.`]
          : []),
      ]
    : []

  const filedByHand = (sub) => {
    setByHand(false)
    setPre((x) => ({ ...x, sent: { ...x.sent, ch: { ...(x.sent?.ch || {}), [x.period_end]: sub.status } } }))
    setResult({ ch: { ...sub, message: 'Recorded as filed by hand on the Companies House website.' }, ct: [], byHand: true })
    if (manual) {
      clearTimeout(saver.current)
      if (draftText) saveDraft(draftText)
    } else if (!alsoCt) dropDraft() // else the tax return is still to do: the answers stay
    onFiled?.()
  }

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
          <Question title={manual ? 'Check the dates' : `Let’s file ${pre.company_name}’s year-end`} hint={manual ? `We prepare ${manual === 'dormant' ? 'dormant' : 'micro-entity'} accounts for ${pre.company_name}. You then copy them into the Companies House website.` : 'We send the yearly accounts to Companies House and the tax return to HMRC. Check the dates below first.'}>
            {(chSent || ctSent) && (
              <Note tone="ok">
                Already sent for this year end: {[chSent && 'the accounts (Companies House)', ctSent && 'the tax return (HMRC)'].filter(Boolean).join(' and ')}.
              </Note>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField label="Financial year starts" type="date" value={pre.period_start} onChange={setPeriod('period_start')} />
              <TextField label="Financial year ends" type="date" value={pre.period_end} onChange={setPeriod('period_end')} hint="Companies House shows this as the “accounts made up to” date." />
              <p className="text-sm text-muted-foreground sm:col-span-2">
                {pre.dates_from_ch
                  ? 'These dates are from the company’s Companies House record. Change them only if they are wrong.'
                  : pre.dates_from_last
                    ? 'These dates follow the last accounts filed from here. Check them with Companies House.'
                    : 'Companies House gave no dates for this company. Check the company number, or type the dates here.'}
              </p>
              {!manual && <TextField
                label="Corporation Tax UTR"
                value={a.utr}
                onChange={set('utr')}
                placeholder="10 digits"
                hint="On letters from HMRC about Corporation Tax, or in the company’s HMRC online account. Leave it empty if the company never did any business."
              />}
              {!pre.auth_code && (
                <TextField label="Companies House authentication code" value={a.auth_code} onChange={set('auth_code')} placeholder="6 characters" hint="The code Companies House posted to the registered office." />
              )}
            </div>
            {manual === 'dormant' && (
              <div className="space-y-2 pt-1">
                <p className="text-sm font-medium">Has the company ever done any business since it was set up?</p>
                <YesNo value={a.ever_traded} onChange={set('ever_traded')} />
              </div>
            )}
          </Question>
        )
      case 'traded':
        return (
          <Question title="Did the company do any business this year?" hint="For example: it sold something, was paid by a customer, or paid any bill or salary.">
            <YesNo
              value={a.traded}
              onChange={(v) => {
                set('traded')(v)
                setAlsoCt(v === 'yes') // a dormant company sends a tax return only when HMRC asked for one
              }}
            />
            {a.traded === 'yes' && !utrOk && (
              <div className="space-y-2 pt-2">
                <Note>The tax return needs the company’s Corporation Tax UTR.</Note>
                <TextField label="Corporation Tax UTR" value={a.utr} onChange={set('utr')} placeholder="10 digits" hint="On letters from HMRC about Corporation Tax, or in the company’s HMRC online account." />
              </div>
            )}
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
            {a.first_year === 'yes' && !dormant && !manual && (
              <div className="space-y-2 pt-2">
                <TextField
                  label="When did the company start doing business?"
                  type="date"
                  value={a.trade_start}
                  onChange={set('trade_start')}
                  hint={`The day of its first sale, purchase or work. Leave it empty if that was ${longDate(pre.period_start)}, the first day. Corporation Tax starts on this day: use the date given to HMRC.`}
                />
                {a.trade_start && (a.trade_start < pre.period_start || a.trade_start > pre.period_end) && (
                  <Note>
                    This date must be between {longDate(pre.period_start)} and {longDate(pre.period_end)}.
                  </Note>
                )}
              </div>
            )}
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
                {!manual && <Amount label="Last year’s sales" value={a.prior_sales} onChange={set('prior_sales')} />}
                {!manual && <Amount label="Last year’s total costs" value={a.prior_costs} onChange={set('prior_costs')} />}
                {!manual && <Amount label="Last year’s Corporation Tax" value={a.prior_tax} onChange={set('prior_tax')} />}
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
      case 'questions':
        return (
          <div className="space-y-4">
            {yearLine()}
            <ManualQuestions list={questions} a={a} set={set} pre={pre} />
          </div>
        )
      case 'bank':
      case 'query':
        if (manual && current === 'bank' && (editYear || !pre.period_start || !pre.period_end)) return yearLine()
        return (
          <div className="space-y-4">
            {manual && current === 'bank' && yearLine()}
            <BankStatements
            key={current}
            stage={manual ? (current === 'query' ? 'query' : 'files') : undefined}
            onContinue={() => {
              setBankInfo(null)
              setStep((s) => s + 1)
            }}
            companyName={pre.company_name}
            periodStart={pre.period_start}
            periodEnd={pre.period_end}
            state={bankState}
            setState={setBankState}
            onApply={(answers, info, rules) => {
              setBankState((x) => ({ ...x, rules, applied: true }))
              apiRequest(`/admin/accountancy/${companyId}/bank-rules`, { method: 'PUT', body: { rules }, silent: true, label: 'Bank' })
              // with the books from Xero, the statements only check Xero (the review compares them)
              if (!xero.used || manual) setA((x) => ({ ...x, ...answers }))
              setBankInfo({ ...info, bank: answers.bank, fromStatements: !xero.used || !!manual })
              setStep((s) => s + 1)
            }}
            onSkip={() => {
              if (manual) {
                setBankInfo(null)
                setBankState((x) => ({ ...x, typed: true, summary: null }))
              }
              setStep((s) => s + 1)
            }}
            checkOnly={xero.used && !manual}
          />
          </div>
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
                {returns.length > 1 && (
                  <div className="mt-3">
                    <Amount label={`How much of it was bought on or before ${longDate(returns[0].period_end)}?`} hint="HMRC needs two tax returns for this long year: each one claims what was bought in its time." value={a.equipment_early} onChange={set('equipment_early')} />
                  </div>
                )}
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
            {bankInfo?.noBalance && !String(a.bank ?? '').trim() && <Note>The statement did not print a balance: type the bank balance on that day yourself.</Note>}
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
              {n(a.tax_paid) > 0 && (
                <Amount
                  label={`How much of it was paid on or before ${longDate(pre.period_end)}?`}
                  hint="Leave it empty if it was all paid after the year ended (the usual case)."
                  value={a.tax_paid_in_year}
                  onChange={set('tax_paid_in_year')}
                />
              )}
              {!manual && <div className="space-y-2">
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
              </div>}
            </div>
          </Question>
        )
      case 'about':
        return (
          <Question title="Last details">
            <div className="grid gap-3">
              {!dormant && !manual && <TextField label="What does the company do?" value={a.activity} onChange={set('activity')} placeholder="e.g. Builds mobile apps for small businesses" />}
              <div className="grid gap-3 sm:grid-cols-3">
                <TextField label="Director signing the accounts" value={a.director} onChange={set('director')} />
                <TextField label="Date the director approved them" type="date" value={a.approval_date} onChange={set('approval_date')} />
                <div className="grid gap-1.5">
                  <Label className="text-sm">People working (average)</Label>
                  <Input inputMode="numeric" value={a.employees ?? ''} placeholder="e.g. 1" onChange={(e) => set('employees')(e.target.value)} />
                  <p className="text-xs text-muted-foreground">Count directors too. Type 0 if nobody worked.</p>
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
            a={{ ...made.answers, director: p.ch.director }}
            p={p}
            dormant={dormant}
            bankState={bankState}
            bankInfo={bankInfo}
            stops={stops}
            approved={approved}
            onApprove={(v) => setApprovedSig(v ? sig : '')}
            noTaxReturn={!!manual}
            short={!!manual}
          />
        )
      case 'copy':
        return result ? review() : copyPage()
      default:
        return review()
    }
  }

  // manual filing: the financial year, from Companies House, in one line (or two boxes when it is not known)
  const yearLine = () => {
    const known = pre.period_start && pre.period_end
    return (
      <div className="space-y-3">
        {chSent && <Note tone="ok">The accounts for this year are already recorded as filed.</Note>}
        {known && !editYear ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-muted/30 px-3 py-2 text-sm">
              <span>
                <span className="text-muted-foreground">Accounts for </span>
                <strong>
                  {longDate(pre.period_start)} to {longDate(pre.period_end)}
                </strong>
                {pre.dates_from_ch && <span className="text-muted-foreground"> (from Companies House)</span>}
              </span>
              <Button type="button" size="sm" variant="ghost" onClick={() => setEditYear(true)}>
                Change
              </Button>
            </div>
            {pre.period_end >= today() && <Note>This year is not over yet. The accounts can be filed only after {longDate(pre.period_end)}.</Note>}
          </>
        ) : (
          <Question title="Which year are the accounts for?" hint="It is on the company’s page at Companies House: “Next accounts made up to”.">
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField label="First day" type="date" value={pre.period_start} onChange={setPeriod('period_start')} />
              <TextField label="Last day" type="date" value={pre.period_end} onChange={setPeriod('period_end')} />
            </div>
            <div className="flex justify-end">
              <Button type="button" disabled={!known || pre.period_end <= pre.period_start} onClick={() => setEditYear(false)}>
                Use these dates
              </Button>
            </div>
          </Question>
        )}
      </div>
    )
  }

  // manual filing, the last screen: the figures to type on the Companies House website
  const copyPage = () => {
    // a dormant company owes HMRC a return only when HMRC asked for one
    const late = dormant ? p.warnings.filter((t) => !t.startsWith('The tax return') && !(simple && t.startsWith('For a dormant company'))) : p.warnings
    return (
    <div className="space-y-3">
      {chSent && <Note tone="ok">The accounts for this year end are already recorded as filed.</Note>}
      {stops.map((t) => (
        <Note key={t} tone="stop">
          {t}
        </Note>
      ))}
      {!chSent && !stops.length && late.length > 0 && (
        <Note>
          {late.map((t) => (
            <p key={t}>{t}</p>
          ))}
        </Note>
      )}
      {!canSubmit && <Note>Only an admin or a manager can record the accounts as filed.</Note>}
      {!chSent && !stops.length && !dormant && tax === null && <p className="text-sm text-muted-foreground">Working out the tax…</p>}
      {!chSent && !stops.length && (dormant || tax !== null) && <ManualFiling companyId={companyId} ch={p.ch} canRecord={canSubmit} onFiled={filedByHand} />}
    </div>
    )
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
        <Question title={[result.ch, ...result.ct].some((s) => s && ['ERROR', 'REJECT'].includes(s.status)) ? 'Not everything was sent' : result.byHand ? 'Accounts filed' : 'Sent'} hint={result.byHand ? 'If Companies House rejects them later, open “File Accounts” for this company and press “It was rejected”.' : 'Results also show on the company’s Companies House and CT600 screens, with Check status.'}>
          {row('Companies House accounts', result.ch)}
          {result.ct.map((r) => (
            <div key={r.to}>{row(result.ct.length > 1 || returns.length > 1 ? `HMRC tax return, ${longDate(r.from)} to ${longDate(r.to)}` : 'HMRC tax return', r)}</div>
          ))}
          {returns.length > 1 && result.ct.length === 1 && ['ERROR', 'REJECT'].includes(result.ct[0].status) && result.ct[0].to !== returns[1].period_end && <Note>The second tax return was not sent: fix the first one and send again.</Note>}
          {result.byHand && manual === 'micro' && (
            <Note>The Company Tax Return (CT600) is still to do: HMRC takes it only from software it recognises, not by hand.</Note>
          )}
          {result.byHand && alsoCt && !ctSent && (
            <Note>
              The Company Tax Return is still to do: HMRC takes it only from software.{' '}
              {pre.ct_ready ? 'Press “Send the tax return” to send it from here.' : 'Set up “HMRC account” on the Accountancy page to send it from here, or use other HMRC-recognised software. Your answers are kept.'}
            </Note>
          )}
          {!result.byHand && alsoCt && !result.ct.length && !ctSent && <Note>The tax return was not sent, because the accounts did not go through. Fix the accounts first.</Note>}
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
        {!dormant &&
          p.payments.map((x) => (
            <Note key={x.period_end}>
              Pay <strong>{money(x.owed)}</strong> Corporation Tax to HMRC by <strong>{longDate(x.by)}</strong>.
            </Note>
          ))}
        {alsoCt && returns.length > 1 && (
          <div className="rounded-xl border p-3 text-sm">
            <p className="font-medium">HMRC gets two tax returns</p>
            <p className="text-muted-foreground">One return covers at most 12 months, so this long year is split by days. Both go with one click.</p>
            {returns.map((r) => (
              <div key={r.period_end} className="flex justify-between gap-4 pt-1.5">
                <span>
                  {longDate(r.period_start)} to {longDate(r.period_end)}
                </span>
                {!dormant && <span className="tabular-nums">tax {money(r.tax)}</span>}
              </div>
            ))}
          </div>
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
        {bankInfo?.missing?.length > 0 && (
          <Note>The bank statements do not add up by themselves ({bankInfo.missing.map((m) => m.name).join(', ')}): a page or a month seems to be missing. See the bank statements step.</Note>
        )}
        {bankInfo?.unmatched ? (
          <Note>{money(Math.abs(bankInfo.unmatched))} moved to or from another account of the company that was not uploaded. See the bank statements step.</Note>
        ) : null}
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
            The firm’s {pre.ch_ready ? 'HMRC' : 'Companies House'} filing account is not set up yet, so this cannot be sent from here. An admin adds it with “Filing account” / “HMRC account” on the Accountancy page.
            {!chSent && ' Until then, press “I will file it myself” to file the accounts on the Companies House website.'}
          </Note>
        )}
        <div className="flex flex-wrap gap-2 pt-1">
          <Button variant="outline" onClick={() => preview('accounts')} disabled={busy === 'preview-accounts'}>
            {busy === 'preview-accounts' ? <IconLoader2 className="size-4 animate-spin" /> : <IconEye className="size-4" />} See the accounts
          </Button>
          {!dormant &&
            (returns.length ? returns : [null]).map((r, i) => (
              <Button key={i} variant="outline" onClick={() => preview('tax', i)} disabled={busy === `preview-tax-${i}`}>
                {busy === `preview-tax-${i}` ? <IconLoader2 className="size-4 animate-spin" /> : <IconEye className="size-4" />} See the tax calculation{returns.length > 1 ? ` ${i + 1}` : ''}
              </Button>
            ))}
          {canSubmit && !chSent && !byHand && (
            <Button
              variant={ready ? 'outline' : 'default'}
              className="ml-auto"
              onClick={() => {
                setConfirming(false)
                setByHand(true)
              }}
              disabled={!!stops.length || !approved || busy === 'file' || (!dormant && tax === null)}
            >
              I will file it myself
            </Button>
          )}
          {canSubmit && !byHand && (
            <Button
              className={chSent ? 'ml-auto' : ''}
              onClick={() => (chReal || ctReal ? setConfirming(true) : file())}
              disabled={!!stops.length || !ready || allSent || !approved || confirming || busy === 'file' || (!dormant && tax === null)}
            >
              {busy === 'file' ? <IconLoader2 className="size-4 animate-spin" /> : <IconSend className="size-4" />}
              {allSent ? 'Already sent' : chReal || ctReal ? 'File now' : 'Send test filing'}
            </Button>
          )}
        </div>
        {byHand && <ManualFiling companyId={companyId} ch={p.ch} canRecord onCancel={() => setByHand(false)} onFiled={filedByHand} />}
        {confirming && (
          <div className="space-y-3 rounded-xl border p-4 text-sm">
            <p className="font-medium">File for real?</p>
            <ul className="list-disc space-y-1 pl-5">
              {!chSent && <li>Accounts to Companies House: {pre.ch_live ? 'for real, they go on the public register' : 'test only, nothing is filed'}</li>}
              {alsoCt && !ctSent && <li>{returns.length > 1 ? 'Two tax returns' : 'Tax return'} to HMRC: {pre.ct_live ? 'for real' : 'test only, nothing is filed'}</li>}
            </ul>
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" onClick={() => setConfirming(false)}>
                Not yet
              </Button>
              <Button onClick={file}>Yes, file</Button>
            </div>
          </div>
        )}
      </Question>
    )
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{manual ? `Manual filing · ${dormant ? 'Dormant' : 'Micro-entity'} accounts` : 'Year-end filing'}</DialogTitle>
          <DialogDescription>
            {company?.company_name || company?.name} · Step {Math.min(step, steps.length - 1) + 1} of {steps.length}
            {manual && STEP_NAMES[current] ? `: ${STEP_NAMES[current]}` : ''}
          </DialogDescription>
        </DialogHeader>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${((Math.min(step, steps.length - 1) + 1) / steps.length) * 100}%` }} />
        </div>
        {draft && !result && current !== 'copy' && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-muted/30 px-3 py-2 text-sm">
            <span className="text-muted-foreground">
              Carrying on from {longDate(draft.saved_at)}
              {draft.saved_by ? ` (${draft.saved_by})` : ''}. Your answers were kept{dormant ? '.' : '; add the bank statement files again if you want to change those payments.'}
            </span>
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto"
              onClick={async () => {
                lastSaved.current = ''
                await dropDraft()
                setDraft(null)
                setPre(null)
                setStep(0)
                setBankState((x) => ({ rules: x.rules }))
                setBankInfo(null)
                setAlsoCt(!manual)
                setXero((x) => ({ ...x, figures: null, used: false }))
                setRestart((x) => x + 1)
              }}
            >
              Start again
            </Button>
          </div>
        )}
        <div className="min-h-64 py-2">{body()}</div>
        {!['review', 'copy'].includes(current) || !result ? (
          <div className="flex justify-between gap-2 border-t pt-4">
            <Button variant="ghost" onClick={() => setStep((s) => Math.max(s - 1, 0))} disabled={step === 0}>
              <IconArrowLeft className="size-4" /> Back
            </Button>
            {/* the manual bank steps have their own button until they are done */}
            {!['review', 'copy'].includes(current) && !(manual && ['bank', 'query'].includes(current) && !canGoOn()) && (
              <div className="flex items-center gap-3">
                <span className="text-right text-sm text-muted-foreground">{waitingFor()}</span>
                <Button onClick={() => setStep((s) => Math.min(s + 1, steps.length - 1))} disabled={!pre || !canGoOn()}>
                  Next <IconArrowRight className="size-4" />
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="flex justify-end gap-2 border-t pt-4">
            {[result.ch, ...result.ct].some((s) => s && ['ERROR', 'REJECT'].includes(s.status)) && (
              <Button variant="outline" onClick={() => setResult(null)}>
                <IconArrowLeft className="size-4" /> Go back and fix
              </Button>
            )}
            {result.byHand && alsoCt && !ctSent && pre.ct_ready && (
              <Button variant="outline" onClick={() => setResult(null)}>
                Send the tax return
              </Button>
            )}
            <Button onClick={close}>Done</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
