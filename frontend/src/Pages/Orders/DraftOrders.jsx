import { useCallback, useEffect, useState } from 'react'
import { IconFilePencil, IconLoader2, IconPlayerPlay, IconTrash } from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { apiRequest } from '@/lib/api'
import { toastDone, toastFail } from '@/lib/toastActions'

const when = (v) =>
  v ? new Date(String(v).replace(' ', 'T') + 'Z').toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''

/**
 * Orders › Drafts: orders saved with Save Draft in Create Order. Continue opens the wizard where it was left
 * (backend /api/admin/orders/drafts); a draft becomes a real order, with its number, only when it is placed.
 * Staff see the drafts they started; admins see all.
 */
export default function DraftOrders({ onContinue, refreshKey }) {
  const [drafts, setDrafts] = useState(null)

  const load = useCallback(() => {
    apiRequest('/admin/orders/drafts', { label: 'Drafts', silent: true }).then((res) => setDrafts(res.ok ? res.data.data.drafts : []))
  }, [])

  useEffect(() => {
    load()
  }, [load, refreshKey])

  const remove = async (d) => {
    if (!window.confirm(`Delete the draft for ${d.client_name || d.client_email || 'this client'} (${d.service_name})?`)) return
    const res = await apiRequest(`/admin/orders/drafts/${d.id}`, { method: 'DELETE', silent: true, label: 'Drafts' })
    if (res.ok) toastDone(undefined, 'Draft deleted')
    else toastFail(undefined, res.reason || 'Not deleted')
    load()
  }

  if (drafts === null) {
    return (
      <p className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
        <IconLoader2 className="size-4 animate-spin" /> Loading drafts…
      </p>
    )
  }
  return (
    <Card className="overflow-hidden p-0">
      {drafts.length ? (
        <div className="overflow-x-auto overflow-y-hidden overscroll-x-contain">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="border-b text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-4 py-2.5 font-semibold">Client</th>
                <th className="px-3 py-2.5 font-semibold">Service</th>
                <th className="px-3 py-2.5 font-semibold">Saved</th>
                <th className="px-3 py-2.5 font-semibold">By</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {drafts.map((d) => (
                <tr key={d.id} className="border-b align-middle last:border-0 hover:bg-muted/30">
                  <td className="max-w-64 px-4 py-2.5">
                    <div className="truncate font-medium">{d.client_name || '—'}</div>
                    <div className="truncate text-xs text-muted-foreground">{d.client_email}</div>
                  </td>
                  <td className="max-w-72 px-3 py-2.5">
                    <div className="truncate">{d.service_name}</div>
                    <div className="text-xs text-muted-foreground">Step {d.current_step || 1} of 5</div>
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap text-muted-foreground">{when(d.updated_at || d.created_at)}</td>
                  <td className="px-3 py-2.5 text-muted-foreground">{d.created_by_name || '—'}</td>
                  <td className="px-4 py-2.5 text-right whitespace-nowrap">
                    <Button size="sm" onClick={() => onContinue(d.id)}>
                      <IconPlayerPlay className="size-4" /> Continue
                    </Button>
                    <Button size="sm" variant="ghost" className="ml-1 text-destructive" title="Delete draft" onClick={() => remove(d)}>
                      <IconTrash className="size-4" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center p-10 text-center text-sm text-muted-foreground">
          <IconFilePencil className="mb-2 size-8 text-muted-foreground/60" />
          No drafts. In Create Order, Save Draft keeps an order to finish later.
        </div>
      )}
    </Card>
  )
}
