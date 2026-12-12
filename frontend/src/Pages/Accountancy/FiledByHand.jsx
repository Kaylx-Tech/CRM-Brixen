import { useEffect, useState } from 'react'
import { IconCircleCheck, IconLoader2 } from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { apiRequest } from '@/lib/api'
import { toastDone, toastFail } from '@/lib/toastActions'

const longDate = (v) => (v ? new Date(`${v}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '')
const RECENT = 120 * 86400000

/**
 * File accounts › the accounts of this company recorded as filed by hand in the last few months, with "It was
 * rejected" for when Companies House refuses them afterwards: they open again, with the answers given before.
 */
export default function FiledByHand({ companyId, canSubmit, onRejected }) {
  const [sub, setSub] = useState(null)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    apiRequest(`/admin/accountancy/${companyId}/ch-filing`, { silent: true, label: 'Filed accounts' }).then((res) => {
      if (!live || !res.ok) return
      const last = (res.data.data.submissions || []).find((s) => s.manual)
      if (last?.status === 'ACCEPT' && Date.now() - Date.parse(`${String(last.created_at).replace(' ', 'T')}Z`) < RECENT) setSub(last)
    })
    return () => {
      live = false
    }
  }, [companyId])

  if (!sub) return null
  const reject = async () => {
    setBusy(true)
    const res = await apiRequest(`/admin/accountancy/ch-filing/${sub.id}/rejected`, { method: 'POST', label: 'Rejected', silent: true })
    setBusy(false)
    if (!res.ok) return toastFail(undefined, res.reason || 'Not saved')
    toastDone(undefined, 'Marked as rejected. Choose Manual filing to correct the accounts and file them again.')
    setSub(null)
    onRejected?.()
  }
  return (
    <div className="space-y-2 rounded-xl border bg-muted/30 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="flex min-w-0 flex-1 items-start gap-2">
          <IconCircleCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" />
          <span>
            Accounts to {longDate(sub.period_end)} are filed{sub.submission_number ? ` (${sub.submission_number})` : ''}.
          </span>
        </p>
        {canSubmit && !asking && (
          <Button type="button" size="sm" variant="outline" onClick={() => setAsking(true)}>
            It was rejected
          </Button>
        )}
      </div>
      {asking && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <p className="min-w-0 flex-1 text-muted-foreground">Did Companies House reject these accounts? They will no longer count as filed.</p>
          <Button type="button" size="sm" variant="outline" onClick={() => setAsking(false)} disabled={busy}>
            No
          </Button>
          <Button type="button" size="sm" onClick={reject} disabled={busy}>
            {busy && <IconLoader2 className="size-4 animate-spin" />} Yes, rejected
          </Button>
        </div>
      )}
    </div>
  )
}
