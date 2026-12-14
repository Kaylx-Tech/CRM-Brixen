import { useMemo, useRef, useState } from 'react'
import { IconAlertTriangle, IconCircleCheck, IconDownload, IconFileSpreadsheet, IconLoader2, IconUpload, IconX } from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { CATEGORIES, IN_ANSWERS, OUT_ANSWERS, analyse, fileDates, readStatement, summarise, totalsFrom } from './bankImport'
import { applyComments, downloadQuerySheet, querySheetRows, readQuerySheet } from './querySheet'

/**
 * Year-end filing › "Upload bank statements": the files are read in the browser (bankImport.js), the year's lines are
 * grouped by who was paid, each group gets a category (guessed, then confirmed), and the totals fill the guide's money
 * questions. state/setState live in the guide so the work survives going back and forth between steps.
 *
 * Manual filing shows it as two steps: stage="files" (upload, and check the statements cover the year) and
 * stage="query" (the query sheet: download it for the client, upload it filled in). Between the two only the total per
 * payee is kept (state.summary), so the sheet can come back days later.
 */

const fmt = (v, cur) => `${cur === 'GBP' ? '£' : `${cur} `}${Math.abs(v).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const longDate = (v) => (v ? new Date(`${v}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '?')

// the same categories in plain words, only the ones that make sense for money in or money out
const plainChoices = (g, now) => {
  const list = [
    ['decide', 'Choose…'],
    ...(g.total > 0 ? IN_ANSWERS : OUT_ANSWERS),
    ...(g.total > 0 ? [] : [['cost_bank', 'Bank or payment fees'], ['cost_entertaining', 'Client meals, drinks or gifts'], ['loan', 'A loan paid back']]),
    ['hmrc', g.total > 0 ? 'Money back from HMRC' : 'Tax paid to HMRC'],
    ['transfer', 'Moved between the company’s own accounts'],
  ].map(([key, label]) => ({ key, label: key === 'director_out' ? 'The director, or their personal spending' : key === 'director_in' ? 'The director put money in' : label }))
  return list.some((c) => c.key === now) ? list : [...list, CATEGORIES.find((c) => c.key === now)]
}

export default function BankStatements({ companyName, periodStart, periodEnd, state, setState, onApply, onSkip, onContinue, checkOnly, stage }) {
  const { files = [], choices = {}, rates = {}, rules = {}, summary = null, comments = {}, sheet = null } = state
  const sheetInput = useRef(null)
  const [sheetError, setSheetError] = useState('')
  const [reading, setReading] = useState(false)
  const [onlyCheck, setOnlyCheck] = useState(stage === 'query')
  const input = useRef(null)

  const result = useMemo(() => {
    // manual filing leaves out a file that has nothing in the year (the files step says so)
    const used = stage ? files.filter((f) => fileDates(f, periodStart, periodEnd).inYear) : files
    if (files.length) return analyse(used, periodStart, periodEnd, rules)
    return summary?.periodStart === periodStart && summary?.periodEnd === periodEnd ? summary : null
  }, [files, summary, periodStart, periodEnd, rules, stage])
  // one set of rates per currency, however many accounts are in it
  const foreign = result ? result.accounts.filter((a, i, l) => a.currency !== 'GBP' && l.findIndex((x) => x.currency === a.currency) === i) : []
  const ratesOk = foreign.every((a) => ['avg', 'start', 'end'].every((k) => Number(rates[a.currency]?.[k]) > 0))
  const totals = result && ratesOk ? totalsFrom(result.groups, choices, result.accounts, rates) : null

  // what was worked out from the files is out of date once they change
  const stale = { summary: null, applied: false, sheet: null }

  // manual filing: do the statements cover the year we need?
  const dateProblems = []
  if (stage === 'files' && files.length) {
    for (const f of files) {
      if (f.error) {
        dateProblems.push({ text: `${f.name} could not be read, so it is left out.` })
        continue
      }
      const d = fileDates(f, periodStart, periodEnd)
      if (!d.inYear) dateProblems.push({ text: `${f.name} is for ${longDate(d.first)} to ${longDate(d.last)}, not this financial year. It is left out${result?.lineCount ? '' : `: add the statement for ${longDate(periodStart)} to ${longDate(periodEnd)}`}.` })
    }
    for (const acc of result?.accounts || []) {
      const who = result.accounts.length > 1 ? `${acc.names[0]} (${acc.currency})` : 'The statement'
      if (!acc.count) continue
      if (!acc.coversStart) dateProblems.push({ text: `${who} starts on ${longDate(acc.first)}. Nothing from ${longDate(periodStart)} until then.` })
      if (!acc.coversEnd) dateProblems.push({ text: `${who} stops on ${longDate(acc.last)}. Nothing after that until ${longDate(periodEnd)}.` })
      if (acc.gap) dateProblems.push({ text: `${who} has no lines between ${longDate(acc.gap.from)} and ${longDate(acc.gap.to)}.` })
      if (Math.abs(acc.missing) >= 1) dateProblems.push({ text: `${who}: the balance and the payments differ by ${fmt(acc.missing, acc.currency)}. A page or a month is missing, or something is in two files.` })
    }
  }
  const anyLines = (result?.lineCount || 0) > 0

  const add = async (list) => {
    setReading(true)
    const read = []
    for (const f of list) {
      try {
        const got = await readStatement(f)
        read.push({ name: f.name, lines: got.lines, error: got.error, warn: got.warn, checked: got.checked })
      } catch {
        read.push({ name: f.name, lines: [], error: `${f.name}: this file could not be read. Download it again as PDF, CSV or Excel.` })
      }
    }
    setReading(false)
    setState((s) => ({ ...s, ...stale, files: [...(s.files || []).filter((x) => !read.some((r) => r.name === x.name)), ...read] }))
  }
  const addSheet = async (file) => {
    setSheetError('')
    let got
    try {
      got = await readQuerySheet(file)
    } catch {
      got = { rows: [], error: 'This file could not be read. Save it as an Excel file (.xlsx) and upload it again.' }
    }
    if (got.error) return setSheetError(got.error)
    const done = applyComments(got.rows, result.groups, choices)
    if (!done.matched) return setSheetError('None of the payments in this sheet belong to these statements. Check that it is the sheet for this company and year.')
    setState((s) => ({
      ...s,
      applied: false,
      choices: { ...(s.choices || {}), ...done.choices },
      comments: { ...(s.comments || {}), ...done.comments },
      sheet: { name: file.name, total: result.groups.filter((g) => (choices[g.key] || g.category) !== 'transfer').length, matched: done.matched, answered: done.answered, unclear: done.unclear, strangers: done.strangers },
    }))
  }
  const choose = (key, cat) => setState((s) => ({ ...s, applied: false, choices: { ...(s.choices || {}), [key]: cat } }))
  const setRate = (cur, k, v) => setState((s) => ({ ...s, applied: false, rates: { ...(s.rates || {}), [cur]: { ...(s.rates?.[cur] || {}), [k]: v } } }))
  const remove = (name) => setState((s) => ({ ...s, ...stale, files: s.files.filter((f) => f.name !== name) }))

  const groups = result ? result.groups.filter((g) => !onlyCheck || !g.sure || (choices[g.key] || g.category) === 'decide') : []
  // the ones the client's comment did not settle come first
  if (stage === 'query') groups.sort((x, y) => (choices[y.key] === 'decide') - (choices[x.key] === 'decide'))
  // payments we could not place, asked as plain questions (answered ones drop out of this list)
  const toAsk = result ? result.groups.filter((g) => (choices[g.key] || g.category) === 'decide') : []
  // what to remember for this company next time: every payee's category as accepted with "Use these figures"
  // (not the ones left as "I don't know")
  const newRules = () => {
    const out = { ...rules }
    for (const g of result.groups) {
      const cat = choices[g.key] || g.category
      if (cat !== 'decide' && cat !== 'unknown') out[g.name] = cat
    }
    return out
  }

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-lg font-semibold tracking-tight">{stage === 'query' ? 'What was each payment?' : stage === 'files' ? 'Add the bank statements' : 'Upload the bank statements'}</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          {stage === 'query' ? (
            'Only the client knows what each payment was. Send them the sheet, or answer here yourself.'
          ) : stage === 'files' ? (
            <>
              We need every bank account from <strong className="text-foreground">{longDate(periodStart)}</strong> to <strong className="text-foreground">{longDate(periodEnd)}</strong>. PDF, CSV or Excel from any bank. The files stay
              on this computer; only the totals are saved.
            </>
          ) : (<>{checkOnly
            ? 'Optional: the figures came from Xero. Upload the statements too and we check that Xero’s bank balance matches the bank (unreconciled lines show up).'
            : 'We read them, sort the money in and out, and fill in the next questions for you.'} Use the PDF, CSV or Excel statement from the bank (Wise, Monzo, Starling,
          Revolut, Tide, Barclays, HSBC…) covering the whole year, one per account. The files stay on this computer; only the totals are used.</>)}
        </p>
      </div>

      {stage !== 'query' && <div
        className="flex flex-col items-center gap-2 rounded-xl border border-dashed p-5 text-center"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          add([...e.dataTransfer.files])
        }}
      >
        <IconUpload className="size-6 text-muted-foreground" />
        <div className="flex flex-wrap justify-center gap-2">
          <Button type="button" onClick={() => input.current?.click()} disabled={reading}>
            {reading ? <IconLoader2 className="size-4 animate-spin" /> : <IconFileSpreadsheet className="size-4" />} Choose statement files
          </Button>
          {!files.length && (
            <Button type="button" variant="ghost" onClick={onSkip}>
              {checkOnly ? 'Skip' : 'Skip, I’ll type the totals'}
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">or drop them here · PDF, CSV, XLS, XLSX · each account once, not as PDF and CSV both</p>
        <input
          ref={input}
          type="file"
          multiple
          accept=".pdf,.csv,.xls,.xlsx,text/csv,application/pdf"
          className="hidden"
          onChange={(e) => {
            add([...e.target.files])
            e.target.value = ''
          }}
        />
      </div>}

      {stage === 'files' && !files.length && result && (
        <p className="flex items-start gap-1.5 text-sm text-muted-foreground">
          <IconCircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" /> The totals from the statements added before are saved. Add files again only to change them.
        </p>
      )}

      {stage !== 'query' && files.length > 0 && (
        <div className="space-y-1.5">
          {files.map((f) => (
            <div key={f.name} className="flex flex-wrap items-center gap-2 text-sm">
              <IconFileSpreadsheet className="size-4 shrink-0 text-muted-foreground" />
              <span className="truncate">{f.name}</span>
              {!f.error && (
                <span className="text-muted-foreground">
                  {f.lines.length} lines{stage === 'files' && ` · ${longDate(fileDates(f, periodStart, periodEnd).first)} to ${longDate(fileDates(f, periodStart, periodEnd).last)}`}
                </span>
              )}
              <button type="button" className="ml-auto text-muted-foreground hover:text-foreground" onClick={() => remove(f.name)} aria-label={`Remove ${f.name}`}>
                <IconX className="size-4" />
              </button>
              {f.error && <p className="w-full pl-6 text-xs text-red-600 dark:text-red-400">{f.error.replace(`${f.name}: `, '')}</p>}
              {f.warn && <p className="w-full pl-6 text-xs text-amber-700 dark:text-amber-400">{f.warn}</p>}
            </div>
          ))}
        </div>
      )}

      {stage === 'files' && files.length > 0 && !reading && (
        <>
          {anyLines && !dateProblems.length ? (
            <p className="flex items-start gap-2 rounded-xl border border-emerald-300/60 bg-emerald-50 p-3 text-sm text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200">
              <IconCircleCheck className="mt-0.5 size-4 shrink-0" />
              <span>
                These statements cover the whole year, {longDate(periodStart)} to {longDate(periodEnd)}.
              </span>
            </p>
          ) : (
            <div className="space-y-2 rounded-xl border border-amber-300/60 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
              <p className="flex items-center gap-2 font-medium">
                <IconAlertTriangle className="size-4 shrink-0" /> {anyLines ? 'Check these before you go on' : 'We need another statement to go on'}
              </p>
              <ul className="list-disc space-y-1 pl-8">
                {dateProblems.map((x) => (
                  <li key={x.text}>{x.text}</li>
                ))}
                {!anyLines && !dateProblems.length && <li>No payments were found in them.</li>}
              </ul>
              {anyLines && <p className="pl-6">If something is missing, add that statement. If the account was opened or closed then, or had no payments, you can continue.</p>}
            </div>
          )}
          {anyLines && <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => downloadQuerySheet(companyName, `${longDate(periodStart)} to ${longDate(periodEnd)}`, querySheetRows(result.groups, choices, comments))}>
              <IconDownload className="size-4" /> Download query sheet
            </Button>
            <Button
              type="button"
              onClick={() => {
                setState((s) => ({ ...s, summary: summarise(result, periodStart, periodEnd), typed: false }))
                onContinue()
              }}
            >
              {dateProblems.length ? 'Continue anyway' : 'Continue'}
            </Button>
          </div>}
        </>
      )}

      {stage === 'query' && !result && <p className="text-sm text-muted-foreground">Go back and add the bank statements first.</p>}

      {stage === 'query' && result && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col items-start gap-3 rounded-xl border p-4 text-sm">
            <p className="font-medium">1. Send the query sheet to the client</p>
            <p className="flex-1 text-muted-foreground">
              An Excel file with {result.groups.length} {result.groups.length === 1 ? 'name' : 'names'}. The client writes next to each one what it was.
            </p>
            <Button type="button" variant="outline" onClick={() => downloadQuerySheet(companyName, `${longDate(periodStart)} to ${longDate(periodEnd)}`, querySheetRows(result.groups, choices, comments))}>
              <IconDownload className="size-4" /> Download query sheet
            </Button>
          </div>
          <div className="flex flex-col items-start gap-3 rounded-xl border p-4 text-sm">
            <p className="font-medium">2. Upload it when they send it back</p>
            <p className="flex-1 text-muted-foreground">You can close this and come back another day. Everything is saved.</p>
            <Button type="button" variant="outline" onClick={() => sheetInput.current?.click()}>
              <IconUpload className="size-4" /> Upload filled sheet
            </Button>
            <input
              ref={sheetInput}
              type="file"
              accept=".xlsx,.xls,.csv"
              className="hidden"
              onChange={(e) => {
                if (e.target.files[0]) addSheet(e.target.files[0])
                e.target.value = ''
              }}
            />
          </div>
          {sheetError && <p className="text-sm text-red-600 sm:col-span-2 dark:text-red-400">{sheetError}</p>}
          {sheet && !sheetError && (
            <p className="text-sm sm:col-span-2">
              <span className="font-medium">{sheet.name}:</span> {sheet.answered} of {sheet.total} answered by the client.
              {sheet.unclear > 0 && ` ${sheet.unclear} we could not place: choose them below.`}
              {sheet.strangers > 0 && ` ${sheet.strangers} rows are not in these statements and were left out.`}
            </p>
          )}
        </div>
      )}

      {result && stage !== 'files' && (
        <>
          {stage !== 'query' && <div className="rounded-xl border">
            {result.accounts.map((acc) => (
              <div key={acc.key} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b p-3 text-sm last:border-b-0">
                <span className="font-medium">{acc.currency} account</span>
                {result.accounts.filter((x) => x.currency === acc.currency).length > 1 && (
                  <span className="max-w-56 truncate text-muted-foreground" title={acc.names.join(', ')}>
                    {acc.names[0]}
                    {acc.names.length > 1 ? ` and ${acc.names.length - 1} more` : ''}
                  </span>
                )}
                <span className="text-muted-foreground">{acc.count} lines in the year</span>
                {acc.hasBalance && (
                  <span className="text-muted-foreground">
                    Balance {fmt(acc.opening || 0, acc.currency)} → <strong className="text-foreground">{fmt(acc.closing || 0, acc.currency)}</strong>
                  </span>
                )}
                {(!acc.coversStart || !acc.coversEnd) && (
                  <span className="flex items-center gap-1 text-amber-700 dark:text-amber-300">
                    <IconAlertTriangle className="size-4" /> Lines from {longDate(acc.first)} to {longDate(acc.last)} only: if the statement does not cover the whole year, add the missing one
                  </span>
                )}
                {Math.abs(acc.missing) >= 1 && (
                  <span className="flex w-full items-start gap-1 text-amber-700 dark:text-amber-300">
                    <IconAlertTriangle className="mt-0.5 size-4 shrink-0" /> The balance and the payments differ by {fmt(acc.missing, acc.currency)}: a page or a month is missing, or something is
                    in two files. Add the missing statement or remove the extra one.
                  </span>
                )}
                {!acc.hasBalance && <span className="text-amber-700 dark:text-amber-300">No balance column: type the year-end balance on a later step</span>}
              </div>
            ))}
          </div>}

          {foreign.map((acc) => (
            <div key={acc.currency} className="space-y-2 rounded-xl border p-3">
              <p className="text-sm font-medium">Exchange rates for {acc.currency} (1 GBP = how many {acc.currency})</p>
              <div className="grid gap-3 sm:grid-cols-3">
                {[
                  ['start', `On ${longDate(periodStart)}`],
                  ['avg', 'Average for the year'],
                  ['end', `On ${longDate(periodEnd)}`],
                ].map(([k, l]) => (
                  <div key={k} className="grid gap-1">
                    <Label className="text-xs">{l}</Label>
                    <Input inputMode="decimal" placeholder="e.g. 1.2900" value={rates[acc.currency]?.[k] ?? ''} onChange={(e) => setRate(acc.currency, k, e.target.value)} />
                  </div>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">Search the web for “GBP to {acc.currency}” on those dates; for the average, HMRC publishes monthly rates.</p>
            </div>
          ))}

          {stage !== 'query' && toAsk.length > 0 && ratesOk && (
            <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/60 p-3 dark:border-amber-500/30 dark:bg-amber-500/10">
              <p className="text-sm font-medium">We need your help with {toAsk.length} {toAsk.length === 1 ? 'payment' : 'payments'}</p>
              {toAsk.slice(0, 5).map((g) => (
                <div key={g.key} className="space-y-2 rounded-lg border bg-background p-3">
                  <p className="text-sm">
                    {g.total > 0 ? 'Received' : 'Paid'} <strong>{fmt(g.total, g.currency)}</strong> {g.total > 0 ? 'from' : 'to'} <strong>{g.display}</strong>
                    {g.count > 1 ? ` (${g.count} payments)` : ''}. What was it?
                  </p>
                  {g.reference && <p className="text-xs text-muted-foreground">Reference: {g.reference}</p>}
                  <div className="flex flex-wrap gap-1.5">
                    {(g.total > 0 ? IN_ANSWERS : OUT_ANSWERS).map(([cat, label, hint]) => (
                      <Button key={cat} type="button" size="sm" variant="outline" className="h-auto py-1.5 text-left" title={hint || undefined} onClick={() => choose(g.key, cat)}>
                        {label}
                      </Button>
                    ))}
                  </div>
                </div>
              ))}
              {toAsk.length > 5 && <p className="text-xs text-muted-foreground">{toAsk.length - 5} more after these.</p>}
            </div>
          )}

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium">{stage === 'query' ? 'Or answer here' : `What is each one? (${result.groups.length})`}</p>
              {stage !== 'query' && <Button
                type="button"
                size="sm"
                variant="outline"
                className="ml-auto"
                title="The payments and receipts with our guesses, in the query sheet layout, to send to the client"
                onClick={() => downloadQuerySheet(companyName, `${longDate(periodStart)} to ${longDate(periodEnd)}`, querySheetRows(result.groups, choices))}
              >
                <IconDownload className="size-4" /> Query sheet
              </Button>}
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={onlyCheck} onCheckedChange={(v) => setOnlyCheck(!!v)} /> Only the ones to check
              </label>
            </div>
            <div className="max-h-[22rem] divide-y overflow-y-auto rounded-xl border">
              {groups.map((g) => {
                const cat = choices[g.key] || g.category
                const check = !choices[g.key] && (!g.sure || cat === 'decide')
                return (
                  <div key={g.key} className={`grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1.5 p-2.5 text-sm sm:grid-cols-[1fr_7.5rem_15rem] ${cat === 'decide' ? 'bg-amber-50/70 dark:bg-amber-500/10' : ''}`}>
                    <div className="min-w-0">
                      <p className="truncate font-medium" title={g.display}>
                        {g.display}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {g.count} {g.count === 1 ? 'payment' : 'payments'}
                        {g.remembered && !choices[g.key] ? ' · as last time' : check && cat !== 'decide' ? ' · our guess, please check' : ''}
                      </p>
                      {comments[g.key] && <p className="mt-0.5 text-xs font-medium">Client: “{comments[g.key]}”</p>}
                    </div>
                    <span className={`text-right tabular-nums ${g.total > 0 ? 'text-emerald-700 dark:text-emerald-400' : ''}`}>
                      {g.total > 0 ? '+' : '−'}
                      {fmt(g.total, g.currency)}
                    </span>
                    <select
                      className="col-span-2 h-9 rounded-[10px] border bg-background px-2 text-sm sm:col-span-1"
                      value={cat}
                      onChange={(e) => choose(g.key, e.target.value)}
                      aria-label={`Category for ${g.display}`}
                    >
                      {(stage === 'query' ? plainChoices(g, cat) : CATEGORIES).map((c) => (
                        <option key={c.key} value={c.key} disabled={c.key === 'decide'}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )
              })}
              {!groups.length && <p className="p-4 text-sm text-muted-foreground">Nothing left to check.</p>}
            </div>
          </div>

          {totals && (
            <div className="grid gap-1 rounded-xl border bg-muted/20 p-3 text-sm sm:grid-cols-2">
              <span>
                Sales <strong>£{Number(totals.answers.sales || 0).toLocaleString('en-GB')}</strong>
              </span>
              <span>
                Business costs{' '}
                <strong>
                  £
                  {Object.entries(totals.answers)
                    .filter(([k]) => k.startsWith('cost_'))
                    .reduce((s, [, v]) => s + (Number(v) || 0), 0)
                    .toLocaleString('en-GB')}
                </strong>
              </span>
              <span>
                Bank at the year end <strong>£{Number(totals.answers.bank).toLocaleString('en-GB')}</strong>
              </span>
              {totals.info.directorOut > 0 && <span>Director took £{totals.info.directorOut.toLocaleString('en-GB')}</span>}
              {totals.info.directorIn > 0 && <span>Director put in £{totals.info.directorIn.toLocaleString('en-GB')}</span>}
              {totals.info.hmrc !== 0 && <span>Paid to HMRC £{totals.info.hmrc.toLocaleString('en-GB')}</span>}
              {totals.info.fx !== 0 && <span>Exchange rate difference £{totals.info.fx.toLocaleString('en-GB')}</span>}
            </div>
          )}

          {totals && totals.info.unmatched !== 0 && (
            <p className="flex items-start gap-1.5 text-sm text-amber-700 dark:text-amber-300">
              <IconAlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>
                £{Math.abs(totals.info.unmatched).toLocaleString('en-GB')} {totals.info.unmatched < 0 ? 'went to' : 'came from'} another account of the company (a savings account or another bank) that
                is not here. Upload that account’s statement too. If it is not the company’s own account, change what the payment is in the list above.
              </span>
            </p>
          )}

          <div className="flex flex-wrap items-center justify-end gap-3">
            {totals?.info.undecided > 0 && <span className="text-sm text-amber-700 dark:text-amber-300">{stage === 'query' ? `Choose what the ${totals.info.undecided === 1 ? 'marked payment is' : `${totals.info.undecided} marked payments are`} first.` : `Answer the ${totals.info.undecided} questions above first.`}</span>}
            {totals?.info.unknown > 0 && !totals.info.undecided && (
              <span className="text-sm text-amber-700 dark:text-amber-300">
                {totals.info.unknown} not known: you can go on, but filing waits until the accountant has answered them.
              </span>
            )}
            {!ratesOk && <span className="text-sm text-amber-700 dark:text-amber-300">Add the exchange rates.</span>}
            <Button type="button" onClick={() => onApply(totals.answers, totals.info, newRules())} disabled={!totals || totals.info.undecided > 0 || totals.info.bad}>
              {stage === 'query' ? 'Continue' : 'Use these figures'}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
