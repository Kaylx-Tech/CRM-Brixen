import React, { useState, useEffect, useMemo } from 'react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { ScrollArea } from '@/components/ui/scroll-area'
import { toastProcessing, toastDone, toastFail } from '@/lib/toastActions'
import { Calendar } from '@/components/ui/calendar'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { format } from 'date-fns'
import { IconCalendar } from '@tabler/icons-react'
import ToastSave from '@/components/ToastSave'
import { useFormErrors, parseDate } from '@/lib/validation'
import { FieldMessage, RequiredMark, invalidProps } from '@/components/FormField'

const FILING_SCHEMA = {
  company_id: { label: 'Company', required: true },
  period_start: { label: 'Period start', required: true, type: 'date' },
  period_end: {
    label: 'Year end',
    required: true,
    type: 'date',
    validate: (v, all) => (parseDate(all.period_start) && parseDate(v) <= parseDate(all.period_start) ? 'Year end must be after the period start.' : ''),
  },
  due_date: { label: 'Due date', type: 'date' },
  confirmation_number: { label: 'Confirmation number', maxLength: 60 },
}

// Helper to convert DD/MM/YYYY or ISO date string to YYYY-MM-DD for standard date input
const toDateInputValue = (dateStr) => {
  if (!dateStr) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(dateStr)) {
    const [day, month, year] = dateStr.split('/')
    return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
  }
  try {
    const d = new Date(dateStr)
    if (!isNaN(d.getTime())) {
      return d.toISOString().split('T')[0]
    }
  } catch {
    return ''
  }
  return ''
}

const InlineDatePicker = ({ dateString, onChange }) => {
  const date = dateString ? new Date(dateString) : null;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            data-empty={!date}
            className={`w-full justify-start text-left font-normal text-sm ${!date ? 'text-muted-foreground' : ''}`}
          />
        }
      >
        <IconCalendar className="mr-2 h-4 w-4" />
        {date ? format(date, "PPP") : <span>Pick a Date</span>}
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <Calendar
          mode="single"
          selected={date}
          onSelect={(d) => {
            if (d) {
              const adjusted = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
              onChange(adjusted.toISOString().split('T')[0]);
            } else {
              onChange('');
            }
          }}
        />
      </PopoverContent>
    </Popover>
  );
};

const NO_COMPANIES = []

const FileAccount = ({ isOpen, onClose, company, companies: allCompanies = NO_COMPANIES, onFileSubmitted }) => {
  // companies that ordered their accounts come first (the oldest order on top), then everyone else as before
  const { ordered, others, companies } = useMemo(() => {
    const ordered = allCompanies.filter((c) => c.accounts_order).sort((a, b) => a.accounts_order.id - b.accounts_order.id)
    const others = allCompanies.filter((c) => !c.accounts_order)
    return { ordered, others, companies: [...ordered, ...others] }
  }, [allCompanies])
  const [selectedCompanyId, setSelectedCompanyId] = useState('')
  const [accountsType, setAccountsType] = useState('Micro-entity')
  const [status, setStatus] = useState('In progress')
  const [periodStart, setPeriodStart] = useState('2024-06-01')
  const [periodEnd, setPeriodEnd] = useState('2025-05-31')
  const [dueDate, setDueDate] = useState('2026-02-28')
  const [confirmationNumber, setConfirmationNumber] = useState('')
  const [notes, setNotes] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [showUnsavedToast, setShowUnsavedToast] = useState(false)
  const [toastSaveState, setToastSaveState] = useState('initial')

  const isDirty = Boolean(confirmationNumber.trim() || notes.trim())

  const handleAttemptClose = () => {
    if (isSubmitting) return
    if (isDirty) {
      setShowUnsavedToast(true)
    } else {
      onClose()
    }
  }

  const applyCompanyData = (comp) => {
    if (!comp) return
    setSelectedCompanyId(String(comp.id || comp.company_id || ''))
    setAccountsType(comp.type || 'Micro-entity')
    setStatus(comp.status === 'Overdue' ? 'In progress' : comp.status || 'In progress')

    if (comp.due_date) {
      setDueDate(toDateInputValue(comp.due_date) || '2026-02-28')
    }
    if (comp.year_end) {
      setPeriodEnd(toDateInputValue(comp.year_end) || '2025-05-31')
    }
    if (comp.period_start) {
      setPeriodStart(toDateInputValue(comp.period_start) || '2024-06-01')
    }
    setConfirmationNumber(comp.confirmation_number || '')
    setNotes(comp.notes || '')
  }

  useEffect(() => {
    if (company) {
      applyCompanyData(company)
    } else if (companies.length > 0) {
      applyCompanyData(companies[0])
    }
  }, [company, companies, isOpen])

  const handleCompanySelect = (compId) => {
    setSelectedCompanyId(compId)
    const found = companies.find((c) => String(c.id || c.company_id) === String(compId))
    if (found) {
      applyCompanyData(found)
    }
  }

  const currentCompany =
    companies.find((c) => String(c.id || c.company_id) === String(selectedCompanyId)) || company

  const filingErrors = useFormErrors(FILING_SCHEMA, { prefix: 'filing-' })

  const handleSubmit = async (e) => {
    e.preventDefault()
    const targetId = selectedCompanyId || company?.id
    const ok = filingErrors.check({
      company_id: targetId,
      period_start: periodStart,
      period_end: periodEnd,
      due_date: dueDate,
      confirmation_number: confirmationNumber,
    })
    if (!ok) return

    setIsSubmitting(true)
    const toastId = toastProcessing('Filing accounts…')
    try {
      const apiUrl = import.meta.env.VITE_API_URL || '/api'
      const token = localStorage.getItem('token')
      const res = await fetch(`${apiUrl}/admin/accountancy/${targetId}/file`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        credentials: 'include',
        body: JSON.stringify({
          company_id: targetId,
          accounts_type: accountsType,
          status: status,
          period_start: periodStart,
          period_end: periodEnd,
          due_date: dueDate,
          confirmation_number: confirmationNumber,
          notes: notes,
        }),
      })

      const data = await res.json().catch(() => ({}))
      if (res.ok && (data.success || data.status === 'success')) {
        toastDone(
          toastId,
          data.message ||
            `Accounts for ${currentCompany?.company_name || 'company'} filed successfully!`,
        )
        if (onFileSubmitted) onFileSubmitted()
        onClose()
      } else {
        filingErrors.fromResponse({ data })
        toastFail(toastId, data.message || data.error || 'Failed to file accounts.')
      }
    } catch (err) {
      console.error('Filing submission error:', err)
      toastFail(toastId, 'Network error: could not file accounts. Please try again.')
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <>
      <Dialog open={isOpen} onOpenChange={(open) => { if (!open && !isSubmitting) handleAttemptClose() }}>
        <DialogContent className="sm:max-w-150 p-0 overflow-hidden">
          <DialogHeader className="p-6 pb-2">
            <DialogTitle>File Yearly Accounts</DialogTitle>
            <DialogDescription>
              Complete UK filing checks, then record the Companies House annual accounts for this
              company.
            </DialogDescription>
          </DialogHeader>

          <ScrollArea className="max-h-[75vh]">
            <form onSubmit={handleSubmit} noValidate className="p-6 pt-2 space-y-4">
              {/* Company * */}
              <div className="space-y-2">
                <Label htmlFor="company-select">Company <RequiredMark /></Label>
                <Select
                  value={String(selectedCompanyId || '')}
                  onValueChange={handleCompanySelect}
                >
                  <SelectTrigger id="company-select" className="w-full">
                    <SelectValue placeholder="Select company">
                      {currentCompany
                        ? `${currentCompany.company_name} ${currentCompany.company_number ? `(${currentCompany.company_number})` : ''}`
                        : 'Select company'}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent className="max-h-60 w-(--anchor-width) overflow-hidden p-0">
                    <ScrollArea className="h-60 w-full p-1">
                      {ordered.length > 0 && (
                        <SelectGroup>
                          <SelectLabel>Accounts ordered</SelectLabel>
                          {ordered.map((c) => (
                            <SelectItem key={c.id || c.company_id} value={String(c.id || c.company_id)}>
                              {c.company_name} {c.company_number ? `(${c.company_number})` : ''}
                              <span className="text-muted-foreground">{c.accounts_order.number}</span>
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      )}
                      <SelectGroup>
                        {ordered.length > 0 && others.length > 0 && <SelectLabel>All other companies</SelectLabel>}
                        {others.map((c) => (
                          <SelectItem key={c.id || c.company_id} value={String(c.id || c.company_id)}>
                            {c.company_name} {c.company_number ? `(${c.company_number})` : ''}
                          </SelectItem>
                        ))}
                        {companies.length === 0 && company && (
                          <SelectItem value={String(company.id || company.company_id)}>
                            {company.company_name} {company.company_number ? `(${company.company_number})` : ''}
                          </SelectItem>
                        )}
                      </SelectGroup>
                    </ScrollArea>
                  </SelectContent>
                </Select>
                {currentCompany?.accounts_order && (
                  <p className="text-sm text-muted-foreground">
                    Ordered: {currentCompany.accounts_order.service} · {currentCompany.accounts_order.number}
                  </p>
                )}
                <FieldMessage message={filingErrors.errors.company_id} />
              </div>

              {/* Row 1: Period start & Year end */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="period-start">Period Start <RequiredMark /></Label>
                  <InlineDatePicker
                    dateString={periodStart}
                    onChange={setPeriodStart}
                  />
                  <FieldMessage message={filingErrors.errors.period_start} />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="year-end">Year End <RequiredMark /></Label>
                  <InlineDatePicker
                    dateString={periodEnd}
                    onChange={setPeriodEnd}
                  />
                  <FieldMessage message={filingErrors.errors.period_end} />
                </div>
              </div>

              {/* Row 2: Due date & Accounts type */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="due-date">Due Date</Label>
                  <InlineDatePicker
                    dateString={dueDate}
                    onChange={setDueDate}
                  />
                  <FieldMessage message={filingErrors.errors.due_date} />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="accounts-type">Accounts Type</Label>
                  <Select value={accountsType} onValueChange={setAccountsType}>
                    <SelectTrigger id="accounts-type" className="w-full">
                      <SelectValue placeholder="Select type" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="Micro-entity">Micro-entity</SelectItem>
                        <SelectItem value="Dormant">Dormant</SelectItem>
                        <SelectItem value="Full accounts">Full Accounts</SelectItem>
                        <SelectItem value="Small company accounts">Small Company Accounts</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* Row 3: Status & Confirmation number */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="filing-status">Status</Label>
                  <Select value={status} onValueChange={setStatus}>
                    <SelectTrigger id="filing-status" className="w-full">
                      <SelectValue placeholder="Select status" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="In progress">In Progress</SelectItem>
                        <SelectItem value="Draft">Draft</SelectItem>
                        <SelectItem value="Ready to file">Ready to File</SelectItem>
                        <SelectItem value="Filed">Filed</SelectItem>
                        <SelectItem value="Overdue">Overdue</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="filing-confirmation_number">Confirmation Number</Label>
                  <Input
                    id="filing-confirmation_number"
                    {...invalidProps(filingErrors.errors, 'confirmation_number', 'filing-')}
                    type="text"
                    placeholder="Companies House receipt"
                    value={confirmationNumber}
                    onChange={(e) => setConfirmationNumber(e.target.value)}
                  />
                  <FieldMessage id="filing-confirmation_number-error" message={filingErrors.errors.confirmation_number} />
                </div>
              </div>

              {/* Row 4: Internal notes */}
              <div className="space-y-2">
                <Label htmlFor="internal-notes">Internal Notes</Label>
                <Textarea
                  id="internal-notes"
                  placeholder="Staff notes for this filing."
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  rows={3}
                />
              </div>

              <DialogFooter className="pt-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleAttemptClose}
                  disabled={isSubmitting}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={isSubmitting}>
                  {isSubmitting ? 'Saving...' : 'Save filing'}
                </Button>
              </DialogFooter>
            </form>
          </ScrollArea>
        </DialogContent>
      </Dialog>

      <ToastSave
        open={isOpen && showUnsavedToast}
        state={toastSaveState}
        initialText="You have unsaved filing notes/confirmation. Discard and close?"
        discardText="Discard & Close"
        saveText="Save Filing"
        cancelText="Keep Editing"
        onCancel={() => setShowUnsavedToast(false)}
        onDiscard={() => {
          setShowUnsavedToast(false)
          onClose()
        }}
        onSave={async (e) => {
          setToastSaveState('loading')
          try {
            await handleSubmit(e || { preventDefault: () => {} })
            setToastSaveState('success')
            setTimeout(() => {
              setShowUnsavedToast(false)
              setToastSaveState('initial')
            }, 700)
          } catch (err) {
            setToastSaveState('initial')
          }
        }}
      />
    </>
  )
}

export default FileAccount
