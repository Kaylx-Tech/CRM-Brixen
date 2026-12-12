import { useMemo, useRef, useState } from 'react'
import { IconAlertTriangle, IconDownload, IconFileSpreadsheet, IconLoader2, IconUpload, IconX } from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { CATEGORIES, IN_ANSWERS, OUT_ANSWERS, analyse, readStatement, totalsFrom } from './bankImport'
import { downloadQuerySheet, querySheetRows } from './querySheet'

/**
 * Year-end filing › "Upload bank statements": the files are read in the browser (bankImport.js), the year's lines are
 * grouped by who was paid, each group gets a category (guessed, then confirmed), and the totals fill the guide's money
 * questions. state/setState live in the guide so the work survives going back and forth between steps.
 */

const fmt = (v, cur) => `${cur === 'GBP' ? '£' : `${cur} `}${Math.abs(v).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const longDate = (v) => (v ? new Date(`${v}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '?')

export default function BankStatements({ companyName, periodStart, periodEnd, state, setState, onApply, onSkip, checkOnly }) {
  const { files = [], choices = {}, rates = {}, rules = {} } = state
  const [reading, setReading] = useState(false)
  const [onlyCheck, setOnlyCheck] = useState(false)
  const input = useRef(null)

  const result = useMemo(() => (files.length ? analyse(files, periodStart, periodEnd, rules) : null), [files, periodStart, periodEnd, rules])
  // one set of rates per currency, however many accounts are in it
  const foreign = result ? result.accounts.filter((a, i, l) => a.currency !== 'GBP' && l.findIndex((x) => x.currency === a.currency) === i) : []
  const ratesOk = foreign.every((a) => ['avg', 'start', 'end'].every((k) => Number(rates[a.currency]?.[k]) > 0))
  const totals = result && ratesOk ? totalsFrom(result.groups, choices, result.accounts, rates) : null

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
    setState((s) => ({ ...s, files: [...(s.files || []).filter((x) => !read.some((r) => r.name === x.name)), ...read] }))
  }
  const choose = (key, cat) => setState((s) => ({ ...s, choices: { ...(s.choices || {}), [key]: cat } }))
  const setRate = (cur, k, v) => setState((s) => ({ ...s, rates: { ...(s.rates || {}), [cur]: { ...(s.rates?.[cur] || {}), [k]: v } } }))
  const remove = (name) => setState((s) => ({ ...s, files: s.files.filter((f) => f.name !== name) }))

  const groups = result ? result.groups.filter((g) => !onlyCheck || !g.sure || (choices[g.key] || g.category) === 'decide') : []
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
        <h3 className="text-lg font-semibold tracking-tight">Upload the bank statements</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          {checkOnly
            ? 'Optional: the figures came from Xero. Upload the statements too and we check that Xero’s bank balance matches the bank (unreconciled lines show up).'
            : 'We read them, sort the money in and out, and fill in the next questions for you.'} Use the PDF, CSV or Excel statement from the bank (Wise, Monzo, Starling,
          Revolut, Tide, Barclays, HSBC…) covering the whole year, one per account. The files stay on this computer; only the totals are used.
        </p>
      </div>

      <div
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
      </div>

      {files.length > 0 && (
        <div className="space-y-1.5">
          {files.map((f) => (
            <div key={f.name} className="flex flex-wrap items-center gap-2 text-sm">
              <IconFileSpreadsheet className="size-4 shrink-0 text-muted-foreground" />
              <span className="truncate">{f.name}</span>
              {!f.error && <span className="text-muted-foreground">{f.lines.length} lines</span>}
              <button type="button" className="ml-auto text-muted-foreground hover:text-foreground" onClick={() => remove(f.name)} aria-label={`Remove ${f.name}`}>
                <IconX className="size-4" />
              </button>
              {f.error && <p className="w-full pl-6 text-xs text-red-600 dark:text-red-400">{f.error.replace(`${f.name}: `, '')}</p>}
              {f.warn && <p className="w-full pl-6 text-xs text-amber-700 dark:text-amber-400">{f.warn}</p>}
            </div>
          ))}
        </div>
      )}

      {result && (
        <>
          <div className="rounded-xl border">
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
          </div>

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

          {toAsk.length > 0 && ratesOk && (
            <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/60 p-3 dark:border-amber-500/30 dark:bg-amber-500/10">
              <p className="text-sm font-medium">We need your help with {toAsk.length} {toAsk.length === 1 ? 'payment' : 'payments'}</p>
              {toAsk.slice(0, 5).map((g) => (
                <div key={g.key} className="space-y-2 rounded-lg border bg-background p-3">
                  <p className="text-sm">
                    {g.total > 0 ? 'Received' : 'Paid'} <strong>{fmt(g.total, g.currency)}</strong> {g.total > 0 ? 'from' : 'to'} <strong>{g.display}</strong>
                    {g.lines.length > 1 ? ` (${g.lines.length} payments)` : ''}. What was it?
                  </p>
                  {g.lines[0]?.reference && <p className="text-xs text-muted-foreground">Reference: {g.lines[0].reference}</p>}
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
              <p className="text-sm font-medium">What is each one? ({result.groups.length})</p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="ml-auto"
                title="The payments and receipts with our guesses, in the query sheet layout, to send to the client"
                onClick={() => downloadQuerySheet(companyName, `${longDate(periodStart)} to ${longDate(periodEnd)}`, querySheetRows(result.groups, choices))}
              >
                <IconDownload className="size-4" /> Query sheet
              </Button>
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
                        {g.lines.length} {g.lines.length === 1 ? 'payment' : 'payments'}
                        {g.remembered && !choices[g.key] ? ' · as last time' : check && cat !== 'decide' ? ' · our guess, please check' : ''}
                      </p>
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
                      {CATEGORIES.map((c) => (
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
            {totals?.info.undecided > 0 && <span className="text-sm text-amber-700 dark:text-amber-300">Answer the {totals.info.undecided} questions above first.</span>}
            {totals?.info.unknown > 0 && !totals.info.undecided && (
              <span className="text-sm text-amber-700 dark:text-amber-300">
                {totals.info.unknown} not known: you can go on, but filing waits until the accountant has answered them.
              </span>
            )}
            {!ratesOk && <span className="text-sm text-amber-700 dark:text-amber-300">Add the exchange rates.</span>}
            <Button type="button" onClick={() => onApply(totals.answers, totals.info, newRules())} disabled={!totals || totals.info.undecided > 0 || totals.info.bad}>
              Use these figures
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
