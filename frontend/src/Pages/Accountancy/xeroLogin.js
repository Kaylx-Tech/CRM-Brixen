import { apiRequest } from '@/lib/api'
import { toastDone, toastFail } from '@/lib/toastActions'

/** The address Xero sends the admin back to (registered as the Redirect URI of the firm's Xero app). */
export const REDIRECT = () => `${window.location.origin}/admin/accountancy`

/** Called once by the Accountancy page: finishes a Xero login when Xero has just sent the admin back. */
export async function finishXeroLogin() {
  const q = new URLSearchParams(window.location.search)
  const code = q.get('code')
  const state = q.get('state')
  const err = q.get('error')
  if (!state || (!code && !err)) return false
  window.history.replaceState({}, '', window.location.pathname)
  if (err) {
    toastFail(undefined, err === 'access_denied' ? 'Xero was not connected: access was not allowed.' : `Xero: ${err}`)
    return true
  }
  const res = await apiRequest('/admin/accountancy/xero/callback', { method: 'POST', body: { code, state, redirect: REDIRECT() }, silent: true, label: 'Xero' })
  if (!res.ok) toastFail(undefined, res.reason || 'Xero was not connected')
  else toastDone(undefined, `Xero connected: ${res.data.data.settings.organisations.length} organisation(s)`)
  return true
}
