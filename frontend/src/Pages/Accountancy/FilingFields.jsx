import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { gbp } from './filingShared'

/** Form pieces shared by the Companies House and HMRC filing screens. */

export function Field({ label, children, hint }) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs font-medium text-muted-foreground">{label}</Label>
      {children}
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  )
}

export function MoneyTable({ rows, values, prior, setValue, showPrior, computed, computedPrior }) {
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
