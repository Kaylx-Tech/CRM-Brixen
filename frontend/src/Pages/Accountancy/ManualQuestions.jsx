import { IconCheck, IconExternalLink } from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { answered, lastYearDates } from './manualPlan'

/**
 * File accounts › Manual filing › "A few questions": one short list in plain words, Yes / No wherever possible
 * (manualPlan.js decides which questions are needed).
 */

const longDate = (v) => (v ? new Date(`${v}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '')
const digits = (v) => v.replace(/[^\d.,-]/g, '')

function Money({ id, value, onChange }) {
  return (
    <div className="relative w-40">
      <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground">£</span>
      <Input id={id} inputMode="numeric" className="pl-7 tabular-nums" value={value ?? ''} placeholder="0" onChange={(e) => onChange(digits(e.target.value))} />
    </div>
  )
}

function Options({ list, value, onChange }) {
  return (
    <div className="flex flex-wrap gap-2">
      {list.map(([k, l]) => (
        <Button key={k} type="button" size="sm" variant={value === k ? 'default' : 'outline'} aria-pressed={value === k} onClick={() => onChange(k)} className="min-w-16">
          {l}
        </Button>
      ))}
    </div>
  )
}

/** Last year's balance sheet: three numbers, named as they are printed in it. */
function LastYear({ a, set, pre }) {
  const d = lastYearDates(pre)
  return (
    <div className="space-y-3">
      <div>
        <p className="text-sm font-medium">Copy three numbers from last year’s accounts</p>
        <p className="text-xs text-muted-foreground">
          Open the page below, then the newest “accounts” PDF (up to {longDate(d.end)}). The numbers are on its balance sheet. Put 0 for a line that is not there.
        </p>
      </div>
      <Button
        variant="outline"
        size="sm"
        nativeButton={false}
        render={<a href={`https://find-and-update.company-information.service.gov.uk/company/${encodeURIComponent(pre.company_number || '')}/filing-history`} target="_blank" rel="noopener noreferrer" />}
      >
        <IconExternalLink className="size-4" /> Open last year’s accounts
      </Button>
      {[
        ['prior_fixed', 'Fixed assets'],
        ['prior_current', 'Current assets'],
        ['prior_creditors', 'Creditors (without the minus or brackets)'],
      ].map(([k, l]) => (
        <div key={k} className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor={`mq-${k}`} className="text-sm">
            {l}
          </label>
          <Money id={`mq-${k}`} value={a[k]} onChange={(v) => set(k)(v.replace('-', ''))} />
        </div>
      ))}
    </div>
  )
}

export default function ManualQuestions({ list, a, set, pre }) {
  const left = list.filter((q) => !answered(q, a)).length
  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-lg font-semibold tracking-tight">A few questions</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          {left ? 'If you are not sure, ask the client. Everything else is worked out for you.' : 'All done. Press Next.'}
        </p>
      </div>
      <ol className="divide-y rounded-xl border">
        {list.map((q) => {
          const ok = answered(q, a)
          return (
            <li key={q.key} className="flex gap-3 p-4">
              <span className={`mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border ${ok ? 'border-emerald-600 bg-emerald-600 text-white' : ''}`}>{ok && <IconCheck className="size-3.5" />}</span>
              <div className="min-w-0 flex-1 space-y-2">
                {q.type === 'last_year' ? (
                  <LastYear a={a} set={set} pre={pre} />
                ) : (
                  <>
                    <div>
                      <label htmlFor={`mq-${q.key}`} className="text-sm font-medium">
                        {q.label}
                      </label>
                      {q.hint && <p className="text-xs text-muted-foreground">{q.hint}</p>}
                    </div>
                    {q.type === 'yesno' && (
                      <Options
                        list={[
                          ['yes', 'Yes'],
                          ['no', 'No'],
                        ]}
                        value={a[q.key]}
                        onChange={set(q.key)}
                      />
                    )}
                    {q.type === 'choice' && <Options list={q.options} value={a[q.key]} onChange={set(q.key)} />}
                    {q.type === 'amount' && <Money id={`mq-${q.key}`} value={a[q.key]} onChange={set(q.key)} />}
                    {q.type === 'count' && <Input id={`mq-${q.key}`} className="w-24" inputMode="numeric" value={a[q.key] ?? ''} onChange={(e) => set(q.key)(e.target.value.replace(/\D/g, ''))} />}
                    {q.type === 'text' && <Input id={`mq-${q.key}`} className="max-w-sm" value={a[q.key] ?? ''} onChange={(e) => set(q.key)(e.target.value)} />}
                    {q.amount && a[q.key] === 'yes' && (
                      <div className="space-y-1 pt-1">
                        <label htmlFor={`mq-${q.amount.key}`} className="text-sm">
                          {q.amount.label}
                        </label>
                        {q.amount.hint && <p className="text-xs text-muted-foreground">{q.amount.hint}</p>}
                        {q.amount.count ? (
                          <Input id={`mq-${q.amount.key}`} className="w-24" inputMode="numeric" value={a[q.amount.key] ?? ''} onChange={(e) => set(q.amount.key)(e.target.value.replace(/\D/g, ''))} />
                        ) : (
                          <Money id={`mq-${q.amount.key}`} value={a[q.amount.key]} onChange={set(q.amount.key)} />
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
