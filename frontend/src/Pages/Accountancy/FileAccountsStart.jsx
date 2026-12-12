import { useState } from 'react'
import { IconArrowLeft, IconBuildingStore, IconChevronRight, IconMoon, IconPencil, IconSend } from '@tabler/icons-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import CompanySelect from './CompanySelect'
import FiledByHand from './FiledByHand'
import { orderedFirst } from './filingShared'

/**
 * Accountancy › File accounts: choose the company, then how to file. "Manual filing" prepares the figures to type on the
 * Companies House website (YearEndFiling.jsx with manual="dormant" or "micro"); "Software filing" sends them from here
 * and is launching soon.
 */

function Choice({ icon: Icon, title, text, badge, disabled, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex w-full items-center gap-3 rounded-xl border p-4 text-left transition-colors enabled:hover:border-primary/40 enabled:hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed"
    >
      <span className={`flex size-10 shrink-0 items-center justify-center rounded-lg ${disabled ? 'bg-muted text-muted-foreground' : 'bg-primary/10 text-primary'}`}>
        <Icon className="size-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          <span className={`font-medium ${disabled ? 'text-muted-foreground' : ''}`}>{title}</span>
          {badge && <Badge variant="secondary">{badge}</Badge>}
        </span>
        <span className="mt-0.5 block text-sm text-muted-foreground">{text}</span>
      </span>
      {!disabled && <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />}
    </button>
  )
}

export default function FileAccountsStart({ onClose, company, companies, canSubmit, onRejected, onManual, onRecordOnly }) {
  const { ordered, others } = orderedFirst(companies)
  const [picked, setPicked] = useState(() => company || ordered[0] || others[0] || null)
  const [manual, setManual] = useState(false)

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{manual ? 'Manual filing' : 'File accounts'}</DialogTitle>
          <DialogDescription>
            {manual ? `What kind of accounts does ${picked?.company_name || 'the company'} need?` : 'Choose the company and how you want to file its yearly accounts.'}
          </DialogDescription>
        </DialogHeader>

        {manual ? (
          <div className="space-y-3">
            <Choice icon={IconMoon} title="Dormant accounts" text="The company did no business all year: no sales, no bills, no salaries." onClick={() => onManual(picked, 'dormant')} />
            <Choice
              icon={IconBuildingStore}
              title="Micro-entity accounts"
              text="The company did business. You will need its bank statements for the whole year."
              onClick={() => onManual(picked, 'micro')}
            />
            <Button variant="ghost" onClick={() => setManual(false)}>
              <IconArrowLeft className="size-4" /> Back
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="file-company">Company</Label>
              <CompanySelect
                id="file-company"
                companies={companies}
                value={picked?.id || picked?.company_id}
                current={picked}
                onChange={(v) => setPicked(companies.find((c) => String(c.id || c.company_id) === String(v)) || null)}
              />
            </div>
            {picked && <FiledByHand key={picked.id || picked.company_id} companyId={picked.id || picked.company_id} canSubmit={canSubmit} onRejected={onRejected} />}
            <div className="space-y-3">
              <Choice icon={IconPencil} title="Manual filing" text="We prepare the figures. You type them on the Companies House website." disabled={!picked} onClick={() => setManual(true)} />
              <Choice icon={IconSend} title="Software filing" text="Sent to Companies House and HMRC straight from here." badge="Launching soon" disabled />
            </div>
            <p className="text-sm text-muted-foreground">
              Already filed somewhere else?{' '}
              <button type="button" className="font-medium text-foreground underline underline-offset-4" onClick={() => onRecordOnly(picked)}>
                Just record it
              </button>
            </p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
