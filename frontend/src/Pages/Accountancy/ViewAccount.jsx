import React, { useCallback, useEffect, useMemo, useState } from "react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { toastProcessing, toastDone, toastFail } from "@/lib/toastActions"
import { apiRequest } from "@/lib/api"
import { IconFileCheck, IconLoader2, IconUpload } from "@tabler/icons-react"

const IDENTITY_STATUSES = ["Not started", "In progress", "Verified", "Failed"]
const PSC_STATUSES = ["Not started", "In progress", "Verified", "Update required"]

function formatUkDate(value) {
  const s = String(value || "").trim().slice(0, 10)
  if (!s) return "—"
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (m) return `${m[3]}/${m[2]}/${m[1]}`
  if (/^\d{2}\/\d{2}\/\d{2,4}$/.test(s)) return s
  return s
}

function unwrapPayload(res) {
  const root = res?.data
  if (!root || typeof root !== "object") return {}
  if (root.data && typeof root.data === "object" && (root.data.readiness || root.data.company || root.data.entries)) {
    return root.data
  }
  if (root.readiness || root.company || root.entries) return root
  return root.data || root
}

function CheckCard({ label, ok, detail }) {
  return (
    <div
      className={`rounded-lg border px-3 py-2.5 ${
        ok
          ? "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-100"
          : "border-amber-200 bg-amber-50/80 text-amber-950 dark:border-amber-900/40 dark:bg-amber-950/30 dark:text-amber-100"
      }`}
    >
      <div className={`text-[11px] font-semibold ${ok ? "text-emerald-700 dark:text-emerald-300" : "text-amber-800 dark:text-amber-200"}`}>
        {label}
      </div>
      <div className="mt-0.5 text-sm font-semibold leading-snug break-words">{detail}</div>
    </div>
  )
}

const ViewAccount = ({ isOpen, onClose, company, onProceedToFile }) => {
  const companyId = company?.id || company?.company_id
  const [workspace, setWorkspace] = useState(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState("")
  const [identity, setIdentity] = useState("Not started")
  const [psc, setPsc] = useState("Not started")
  const [savingChecks, setSavingChecks] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadStatus, setUploadStatus] = useState("")

  const periodEnd = useMemo(() => {
    const raw =
      company?.period_end ||
      company?.year_end ||
      company?.accounts_next_due ||
      workspace?.period_end ||
      ""
    const s = String(raw).trim()
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10)
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) {
      const [d, m, y] = s.split("/")
      return `${y}-${m}-${d}`
    }
    return ""
  }, [company, workspace?.period_end])

  const applyWorkspace = useCallback((data) => {
    setWorkspace(data || null)
    const readiness = data?.readiness || {}
    setIdentity(readiness.identity?.status || "Not started")
    setPsc(readiness.psc?.status || "Not started")
  }, [])

  const fetchBooks = useCallback(async () => {
    if (!companyId) return
    setIsLoading(true)
    setError("")
    try {
      const qs = periodEnd ? `?period_end=${encodeURIComponent(periodEnd)}` : ""
      const res = await apiRequest(`/admin/accountancy/${companyId}/books${qs}`, {
        label: "Accounts workspace",
        silent: true,
      })
      if (!res.ok) {
        const res2 = await apiRequest(`/accountancy/${companyId}/books${qs}`, {
          label: "Accounts workspace",
          silent: true,
        })
        if (!res2.ok) {
          setWorkspace(null)
          setError(res2.reason || res.reason || "Unable to load this company.")
          return
        }
        applyWorkspace(unwrapPayload(res2))
        return
      }
      applyWorkspace(unwrapPayload(res))
    } catch (err) {
      setWorkspace(null)
      setError(err?.message || "Unable to load this company.")
    } finally {
      setIsLoading(false)
    }
  }, [applyWorkspace, companyId, periodEnd])

  useEffect(() => {
    if (isOpen && companyId) fetchBooks()
  }, [isOpen, companyId, fetchBooks])

  const readiness = workspace?.readiness || {}
  const statements = Array.isArray(workspace?.statements) ? workspace.statements : []
  const wsCompany = workspace?.company || {}

  const title =
    wsCompany.name || company?.company_name || company?.name || "Accounts workspace"
  const subtitleBits = [
    wsCompany.company_number || company?.company_number,
    [wsCompany.director || company?.director || company?.owner_name, wsCompany.client_email || company?.owner_email]
      .filter(Boolean)
      .join(" · "),
    `year end ${formatUkDate(periodEnd || workspace?.period_end || company?.year_end)}`,
  ].filter(Boolean)

  const checks = [
    {
      label: "Registered office",
      ok: Boolean(readiness.address?.ok),
      detail: readiness.address?.value || "Missing",
    },
    {
      label: "Identity verification",
      ok: Boolean(readiness.identity?.ok),
      detail: readiness.identity?.status || "Not started",
    },
    {
      label: "PSC register",
      ok: Boolean(readiness.psc?.ok),
      detail: readiness.psc?.status || "Not started",
    },
    {
      label: "Authentication code",
      ok: Boolean(readiness.authentication_code?.ok),
      detail: readiness.authentication_code?.ok ? "On file" : "Missing",
    },
    {
      label: "Personal 11 digits code",
      ok: Boolean(readiness.personal_code?.ok),
      detail: readiness.personal_code?.ok ? "On file" : "Missing",
    },
    {
      label: "UTR",
      ok: Boolean(readiness.utr?.ok),
      detail: readiness.utr?.ok ? "On file" : "Missing",
    },
  ]

  const handleSaveChecks = async () => {
    if (!companyId) return
    setSavingChecks(true)
    setError("")
    const toastId = toastProcessing("Saving checks…")
    try {
      const res = await apiRequest(`/admin/companies/${companyId}`, {
        method: "PUT",
        body: JSON.stringify({
          identity_verified: identity,
          psc_verified: psc,
        }),
        label: "Save checks",
        silent: true,
      })
      if (!res.ok) {
        const res2 = await apiRequest(`/companies/${companyId}`, {
          method: "PUT",
          body: JSON.stringify({
            identity_verified: identity,
            psc_verified: psc,
          }),
          label: "Save checks",
          silent: true,
        })
        if (!res2.ok) {
          const msg = res2.reason || res.reason || "Could not save verification."
          setError(msg)
          toastFail(toastId, msg)
          return
        }
      }
      toastDone(toastId, "Checks saved")
      await fetchBooks()
    } finally {
      setSavingChecks(false)
    }
  }

  const handleUpload = async (event) => {
    event.preventDefault()
    const fileInput = event.currentTarget.elements.namedItem("statementFile")
    const file = fileInput?.files?.[0]
    if (!companyId || !file) {
      setUploadStatus("Choose a bank statement file.")
      return
    }
    setUploading(true)
    setUploadStatus("Uploading…")
    const toastId = toastProcessing("Uploading bank statement…")
    try {
      const b64 = await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => {
          const result = String(reader.result || "")
          const parts = result.split(",")
          resolve(parts.length > 1 ? parts[1] : result)
        }
        reader.onerror = () => reject(reader.error || new Error("Read failed"))
        reader.readAsDataURL(file)
      })
      const payload = {
        company_id: companyId,
        name: file.name,
        file_name: file.name,
        category: "Bank statement",
        file_content_base64: b64,
        mime_type: file.type || "application/pdf",
      }
      if (wsCompany.client_id || company?.user_id || company?.client_id) {
        payload.client_id = wsCompany.client_id || company.user_id || company.client_id
      }
      let res = await apiRequest("/admin/documents", {
        method: "POST",
        body: JSON.stringify(payload),
        label: "Upload statement",
        silent: true,
      })
      if (!res.ok) {
        res = await apiRequest("/documents", {
          method: "POST",
          body: JSON.stringify(payload),
          label: "Upload statement",
          silent: true,
        })
      }
      if (!res.ok) {
        setUploadStatus(res.reason || "Upload failed")
        toastFail(toastId, res.reason || "Upload failed")
        return
      }
      setUploadStatus("Uploaded")
      toastDone(toastId, "Bank statement uploaded")
      if (fileInput) fileInput.value = ""
      await fetchBooks()
    } catch (err) {
      setUploadStatus(err?.message || "Upload failed")
      toastFail(toastId, err?.message || "Upload failed")
    } finally {
      setUploading(false)
    }
  }

  if (!company && !isOpen) return null

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-[720px] p-0 overflow-hidden gap-0">
        <DialogHeader className="px-6 pt-5 pb-3 border-b text-left space-y-1 shrink-0">
          <DialogTitle className="text-lg font-bold tracking-tight">{title}</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            {subtitleBits.join(" · ")}
          </DialogDescription>
        </DialogHeader>

        <ScrollArea className="max-h-[min(70vh,640px)]">
          <div className="px-6 py-4 space-y-6">
            {error ? (
              <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {error}
              </div>
            ) : null}

            {isLoading && !workspace ? (
              <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
                <IconLoader2 className="h-4 w-4 animate-spin" />
                Loading workspace…
              </div>
            ) : (
              <>
                {/* UK filing checks */}
                <section className="space-y-3">
                  <div>
                    <h4 className="text-sm font-bold">UK Filing Checks</h4>
                    <p className="text-sm text-muted-foreground mt-0.5">
                      Companies Act registered office, ECCTA identity verification, PSC register, and Companies House codes.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {checks.map((item) => (
                      <CheckCard key={item.label} {...item} />
                    ))}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label className="text-sm font-semibold">Identity Verification</Label>
                      <Select value={identity} onValueChange={setIdentity}>
                        <SelectTrigger className="w-full text-sm">
                          <SelectValue placeholder="Select status" />
                        </SelectTrigger>
                        <SelectContent className="max-h-60 overflow-hidden p-0">
                          <ScrollArea className="h-auto max-h-60 w-full p-1">
                            <SelectGroup>
                              {(workspace?.identity_statuses || IDENTITY_STATUSES).map((s) => (
                                <SelectItem key={s} value={s}>{s}</SelectItem>
                              ))}
                            </SelectGroup>
                          </ScrollArea>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2">
                      <Label className="text-sm font-semibold">PSC Verification</Label>
                      <Select value={psc} onValueChange={setPsc}>
                        <SelectTrigger className="w-full text-sm">
                          <SelectValue placeholder="Select status" />
                        </SelectTrigger>
                        <SelectContent className="max-h-60 overflow-hidden p-0">
                          <ScrollArea className="h-auto max-h-60 w-full p-1">
                            <SelectGroup>
                              {(workspace?.psc_statuses || PSC_STATUSES).map((s) => (
                                <SelectItem key={s} value={s}>{s}</SelectItem>
                              ))}
                            </SelectGroup>
                          </ScrollArea>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={savingChecks}
                      onClick={handleSaveChecks}
                    >
                      {savingChecks ? <IconLoader2 className="h-3.5 w-3.5 animate-spin mr-1.5" /> : null}
                      Save checks
                    </Button>
                  </div>
                </section>

                {/* Bank statements */}
                <section className="space-y-3">
                  <div>
                    <h4 className="text-sm font-bold">Bank Statements</h4>
                    <p className="text-sm text-muted-foreground mt-0.5">
                      Keep the statements for this period here. To turn them into accounts, use "Year-end filing (guided)" in the company’s ⋮ menu on Filing status.
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    {statements.length ? (
                      statements.map((doc) => (
                        <div
                          key={doc.id}
                          className="flex items-center justify-between gap-3 rounded-lg border bg-card px-3 py-2"
                        >
                          <div className="min-w-0">
                            <div className="text-sm font-semibold truncate">{doc.name || "Bank statement"}</div>
                            <div className="text-[11px] text-muted-foreground">
                              {[doc.file_size, formatUkDate(String(doc.created_at || "").slice(0, 10))]
                                .filter(Boolean)
                                .join(" · ")}
                            </div>
                          </div>
                        </div>
                      ))
                    ) : (
                      <p className="text-sm text-muted-foreground">No bank statements on file for this company yet.</p>
                    )}
                  </div>

                  <form onSubmit={handleUpload} className="space-y-3 rounded-xl border bg-card p-4">
                    <div className="space-y-2">
                      <Label className="text-sm font-semibold">Statement File</Label>
                      <Input
                        name="statementFile"
                        type="file"
                        accept=".pdf,.png,.jpg,.jpeg,.doc,.docx,.zip"
                        className="w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-muted file:px-3 file:py-1.5 file:text-sm file:font-medium"
                        required
                      />
                    </div>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:justify-between">
                      <span className="text-[11px] text-muted-foreground min-h-4">
                        {uploadStatus || "PDF, image, Word, or ZIP"}
                      </span>
                      <Button type="submit" variant="outline" size="sm" className="w-full sm:w-auto" disabled={uploading}>
                        {uploading ? <IconLoader2 className="h-3.5 w-3.5 animate-spin mr-1.5" /> : <IconUpload className="h-3.5 w-3.5 mr-1.5" />}
                        Upload statement
                      </Button>
                    </div>
                  </form>
                </section>
              </>
            )}
          </div>
        </ScrollArea>

        <DialogFooter className="px-6 py-3 border-t bg-muted/20 flex-row justify-between sm:justify-between gap-2 shrink-0">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            Close
          </Button>
          <Button
            type="button"
            size="sm"
            className="gap-1.5"
            onClick={() => {
              onClose()
              if (onProceedToFile) onProceedToFile(company)
            }}
          >
            <IconFileCheck className="h-4 w-4" />
            File accounts
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export default ViewAccount
