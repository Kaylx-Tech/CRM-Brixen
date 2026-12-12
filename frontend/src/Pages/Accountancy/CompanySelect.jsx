import { orderedFirst } from './filingShared'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'

const idOf = (c) => String(c?.id || c?.company_id || '')
const label = (c) => `${c.company_name} ${c.company_number ? `(${c.company_number})` : ''}`

/** The company list of the File accounts screens. */
export default function CompanySelect({ id, companies, value, current, onChange }) {
  const { ordered, others } = orderedFirst(companies)
  return (
    <>
      <Select value={String(value || '')} onValueChange={onChange}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue placeholder="Select company">{current ? label(current) : 'Select company'}</SelectValue>
        </SelectTrigger>
        <SelectContent className="max-h-60 w-(--anchor-width) overflow-hidden p-0">
          <ScrollArea className="h-60 w-full p-1">
            {ordered.length > 0 && (
              <SelectGroup>
                <SelectLabel>Accounts ordered</SelectLabel>
                {ordered.map((c) => (
                  <SelectItem key={idOf(c)} value={idOf(c)}>
                    {label(c)}
                    <span className="text-muted-foreground">{c.accounts_order.number}</span>
                  </SelectItem>
                ))}
              </SelectGroup>
            )}
            <SelectGroup>
              {ordered.length > 0 && others.length > 0 && <SelectLabel>All other companies</SelectLabel>}
              {others.map((c) => (
                <SelectItem key={idOf(c)} value={idOf(c)}>
                  {label(c)}
                </SelectItem>
              ))}
              {companies.length === 0 && current && <SelectItem value={idOf(current)}>{label(current)}</SelectItem>}
            </SelectGroup>
          </ScrollArea>
        </SelectContent>
      </Select>
      {current?.accounts_order && (
        <p className="text-sm text-muted-foreground">
          Ordered: {current.accounts_order.service} · {current.accounts_order.number}
        </p>
      )}
    </>
  )
}
