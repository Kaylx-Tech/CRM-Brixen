/**
 * Year-end filing › bank statements: reads statement files in the browser (CSV or Excel from Wise, Monzo, Starling,
 * Revolut, Tide, the high-street banks…), keeps the lines inside the financial year, groups them by who was paid or who
 * paid, guesses what each group is, and turns the choices into the guide's totals (yearEndPlan.js). Nothing is sent to
 * the server: only the totals the team accepts go into the filing.
 */
import * as XLSX from 'xlsx'
import { COST_GROUPS } from './yearEndPlan'

export const CATEGORIES = [
  { key: 'decide', label: 'Choose…' },
  { key: 'sales', label: 'Sales (money from customers)' },
  { key: 'other_income', label: 'Other income (interest, grants)' },
  ...COST_GROUPS.map((g) => ({ key: `cost_${g.key}`, label: `Cost: ${g.label}` })),
  { key: 'equipment', label: 'Equipment bought (laptop, furniture…)' },
  { key: 'director_out', label: 'Director took it / personal spending' },
  { key: 'director_in', label: 'Director put money in' },
  { key: 'dividends', label: 'Dividends paid' },
  { key: 'loan', label: 'Loan received or repaid' },
  { key: 'hmrc', label: 'Paid to (or refunded by) HMRC' },
  { key: 'transfer', label: 'Moved between the company’s own accounts' },
  { key: 'unknown', label: 'I don’t know (ask the accountant)' },
]

/**
 * Plain questions for the payments the reader could not place ("Who is AZ&H Ltd?"). Each answer is a category above.
 */
export const OUT_ANSWERS = [
  ['cost_freelancers', 'Someone who did work for the company', 'freelancer, contractor, agency'],
  ['cost_staff', 'Staff wages or salary', 'people employed by the company'],
  ['cost_software', 'Software, apps or a website', 'subscriptions, hosting, building an app'],
  ['cost_marketing', 'Ads or marketing', ''],
  ['cost_office', 'Office, phone, rent or insurance', ''],
  ['cost_travel', 'Travel', 'trains, flights, taxis, fuel'],
  ['cost_professional', 'Accountant, lawyer or filing fees', ''],
  ['cost_materials', 'Goods or materials the company sold on', ''],
  ['equipment', 'Equipment that lasts', 'laptop, phone, furniture'],
  ['director_out', 'Me (the director) or my personal spending', 'money taken out, personal bills'],
  ['dividends', 'A dividend paid to shareholders', ''],
  ['cost_other', 'Something else for the business', ''],
  ['unknown', 'I don’t know', 'we’ll ask the accountant'],
]
export const IN_ANSWERS = [
  ['sales', 'A customer paid us', 'payment for the company’s work or products'],
  ['director_in', 'Me (the director) putting money in', ''],
  ['loan', 'A loan', ''],
  ['other_income', 'Interest, a grant or other income', ''],
  ['cost_other', 'A refund of something we paid', ''],
  ['unknown', 'I don’t know', 'we’ll ask the accountant'],
]

/** The money in each category, for the bookkeeping report: [{key, label, total (GBP), items: groups}]. */
export function categorySummary(groups, choices, rates) {
  const r = (cur) => (cur === 'GBP' ? 1 : Number(rates?.[cur]?.avg) || 0)
  const out = {}
  for (const g of groups) {
    const key = choices[g.key] || g.category
    const gbp = r(g.currency) ? g.total / r(g.currency) : 0
    ;(out[key] ||= { key, label: CATEGORIES.find((c) => c.key === key)?.label || key, total: 0, items: [] }).items.push({ ...g, gbp })
    out[key].total += gbp
  }
  return Object.values(out).sort((x, y) => Math.abs(y.total) - Math.abs(x.total))
}

const PICK = {
  date: ['date time', 'completed date', 'transaction date', 'posted date', 'posting date', 'value date', 'date'],
  amount: ['amount', 'amount (gbp)', 'value', 'net amount'],
  moneyIn: ['paid in', 'money in', 'credit', 'credit amount', 'in'],
  moneyOut: ['paid out', 'money out', 'debit', 'debit amount', 'out'],
  payee: ['payee name', 'payee', 'counterparty', 'counter party', 'name'],
  payer: ['payer name', 'payer'],
  merchant: ['merchant', 'merchant name'],
  description: ['description', 'transaction description', 'details', 'narrative', 'memo', 'transaction details', 'type'],
  reference: ['payment reference', 'reference', 'notes'],
  balance: ['running balance', 'balance', 'balance (gbp)'],
  currency: ['currency', 'local currency'],
  id: ['transferwise id', 'transaction id', 'id'],
}

const clean = (v) => String(v ?? '').trim()
const money = (v) => {
  if (v === null || v === undefined || v === '') return null
  if (typeof v === 'number') return v
  const t = String(v).replace(/[£$€,\s]/g, '')
  const neg = /^\(.*\)$/.test(t) || /-$/.test(t)
  const x = Number(t.replace(/[()]/g, '').replace(/-$/, ''))
  return Number.isFinite(x) ? (neg ? -Math.abs(x) : x) : null
}

/** A statement date in ISO form: Excel serial numbers, 31-12-2025, 31/12/2025, 2025-12-31, "31 Dec 2025". */
export function toIso(v) {
  if (v === null || v === undefined || v === '') return null
  if (typeof v === 'number') {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v * 86400000))
    return d.toISOString().slice(0, 10)
  }
  const s = String(v).trim()
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (m) return `${m[1]}-${m[2]}-${m[3]}`
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/)
  if (m) {
    const y = m[3].length === 2 ? `20${m[3]}` : m[3]
    return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
  }
  const d = new Date(`${s} UTC`)
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10)
}

/** The time of day in a date cell, as HH:MM:SS (Excel serial fraction or "31-12-2025 15:16:28"), else ''. */
function timeOf(v) {
  if (typeof v === 'number') {
    const secs = Math.floor((v - Math.floor(v)) * 86400 + 1e-6)
    if (!secs) return ''
    return [Math.floor(secs / 3600), Math.floor((secs % 3600) / 60), secs % 60].map((x) => String(x).padStart(2, '0')).join(':')
  }
  const m = String(v ?? '').match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/)
  return m ? `${m[1].padStart(2, '0')}:${m[2]}:${m[3] || '00'}` : ''
}

function columns(header) {
  const h = header.map((x) => clean(x).toLowerCase())
  const find = (names) => {
    for (const n of names) {
      const i = h.indexOf(n)
      if (i >= 0) return i
    }
    return -1
  }
  return Object.fromEntries(Object.entries(PICK).map(([k, names]) => [k, find(names)]))
}

/** Rows of one sheet → statement lines. currency: for files without a currency column. */
export function linesFromRows(rows, fileName, fallbackCurrency = 'GBP') {
  const start = rows.findIndex((r) => {
    const c = columns(r)
    return c.date >= 0 && (c.amount >= 0 || c.moneyIn >= 0 || c.moneyOut >= 0)
  })
  if (start < 0) return { lines: [], error: `${fileName}: no Date and Amount columns found.` }
  const c = columns(rows[start])
  const nameCurrency = (fileName.match(/\b(GBP|USD|EUR|AED|CAD|AUD|PKR|INR)\b/i) || [])[1]
  const out = []
  rows.slice(start + 1).forEach((r, i) => {
    const date = toIso(r[c.date])
    let amount = c.amount >= 0 ? money(r[c.amount]) : null
    if (amount === null && (c.moneyIn >= 0 || c.moneyOut >= 0)) {
      const inn = money(r[c.moneyIn]) || 0
      const out_ = money(r[c.moneyOut]) || 0
      amount = inn - Math.abs(out_)
    }
    if (!date || amount === null || amount === 0) return
    const description = clean(r[c.description])
    const payee = clean(r[c.payee])
    const payer = clean(r[c.payer])
    const who = (amount > 0 ? payer || payee : payee || payer) || clean(r[c.merchant]) || description
    out.push({
      id: clean(r[c.id]) || `${date}|${amount}|${description}|${clean(r[c.balance])}`,
      date,
      time: timeOf(r[c.date]),
      order: i,
      amount,
      currency: (clean(r[c.currency]) || nameCurrency || fallbackCurrency).toUpperCase(),
      who,
      description,
      reference: clean(r[c.reference]),
      balance: c.balance >= 0 ? money(r[c.balance]) : null,
      file: fileName,
    })
  })
  return { lines: out, error: out.length ? null : `${fileName}: no transactions found.` }
}

/** Read one File (CSV, XLS, XLSX or PDF) into statement lines. */
export async function readStatement(file) {
  if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
    const { readPdfStatement } = await import('./pdfStatement')
    const pdf = await readPdfStatement(file)
    if (pdf.error) return { lines: [], error: pdf.error }
    const got = linesFromRows(pdf.rows, file.name)
    return { ...got, lines: got.lines.map((l) => ({ ...l, pdf: true })), warn: pdf.warn, checked: pdf.checked }
  }
  const buf = await file.arrayBuffer()
  const wb = XLSX.read(buf, { type: 'array', raw: /\.csv$/i.test(file.name) })
  const all = []
  let error = null
  for (const name of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: '' })
    const got = linesFromRows(rows, file.name)
    all.push(...got.lines)
    if (!got.lines.length) error = got.error
  }
  return { lines: all, error: all.length ? null : error }
}

/** Who a line is with, in a form that groups repeat payments ("Payoneer.com 808431211" → "payoneer.com"). */
export function payeeKey(line) {
  let s = line.who || line.description
  s = s.replace(/^card transaction of -?[\d.,]+ \w{3} issued by /i, '').replace(/^(sent money to|received money from) /i, '')
  s = s.replace(/\b(with reference|ref)\b.*$/i, '')
  return (
    s
      .toLowerCase()
      .replace(/[*#]/g, ' ')
      .replace(/\(fee:.*$/, ' ')
      .replace(/\+?\d[\d\s-]{3,}/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'unknown'
  )
}

const IN_RULES = [
  [/^converted |moved .* (to|from) |between (your|own) accounts|internal transfer/i, 'transfer'],
  [/hmrc|hm revenue/i, 'hmrc'],
  [/cashback|fee refund|refund of fee/i, 'cost_bank'],
  [/interest/i, 'other_income'],
  [/stripe|paypal|sumup|square|zettle|gocardless|shopify payments|amazon payments|etsy|ebay/i, 'sales'],
]
const RULES = [
  [/^converted |balance cashback|moved .* (to|from) |between (your|own) accounts|internal transfer/i, 'transfer'],
  [/hmrc|hm revenue|cumbernauld|shipley/i, 'hmrc'],
  [/companies ?house/i, 'cost_professional'],
  [/google ads|google \*ads|facebk|facebook|meta ads|reddit|linkedin ads|tiktok|bing ads|twitter ads|x corp/i, 'cost_marketing'],
  [/payoneer|upwork|fiverr|deel|toptal|freelancer|contra\b/i, 'cost_freelancers'],
  [/salary|payroll|wages|nest pensions/i, 'cost_staff'],
  [/aws|amazon web|google cloud|gsuite|google workspace|microsoft|github|vercel|heroku|digitalocean|shopify|apple\.com|adobe|notion|slack|zoom|openai|anthropic|godaddy|namecheap|hostinger|canva|figma|atlassian|cloudflare|netlify|dropbox|wix|squarespace/i, 'cost_software'],
  [/vodafone|\bee\b|\bo2\b|three\.co|bt group|virgin media|sky uk|vyke|giffgaff|regus|wework|rent/i, 'cost_office'],
  [/uber(?! eats)|bolt\.eu|trainline|tfl|ryanair|easyjet|british airways|emirates|booking\.com|airbnb|national rail|petrol|esso|shell /i, 'cost_travel'],
  [/accountan|solicitor|legal|information commissioner|\bico\b/i, 'cost_professional'],
  [/cashback|fee refund|wise charges|^wise$|stripe|sumup|square|zettle|paypal fee|bank charge|monthly fee|account fee/i, 'cost_bank'],
]

/** A first guess for a group of lines (the team confirms or changes it). */
export function guess(key, lines) {
  const text = `${key} ${lines.map((l) => `${l.description} ${l.reference}`).join(' ')}`
  const total = lines.reduce((s, l) => s + l.amount, 0)
  // the bank's own fees: decided by the payee alone (their lines repeat the reference of the payment they belong to)
  if (total < 0 && /^(wise|wise charges.*|monzo|starling|revolut|tide|bank charges?|service charges?|account fee|monthly fee)$/.test(key)) return { category: 'cost_bank', sure: true }
  for (const [re, cat] of total > 0 ? IN_RULES : RULES) if (re.test(text)) return { category: cat, sure: true }
  if (lines.every((l) => l.amount > 0)) return { category: /interest/i.test(text) ? 'other_income' : 'sales', sure: false }
  if (total === 0) return { category: 'transfer', sure: false }
  return { category: 'decide', sure: false }
}

/** Lines of all files, without repeats, inside the financial year; groups; accounts with balances. */
export function analyse(files, periodStart, periodEnd, rules = {}) {
  const seen = new Set()
  const all = []
  // the same Wise account as CSV and as PDF: the CSV line counts
  const inSheets = new Set(files.flatMap((f) => f.lines.filter((l) => !l.pdf).map((l) => `${l.currency}|${l.id}`)))
  for (const f of files) {
    for (const l of f.lines) {
      // a refunded transfer can share its id with the original: the amount tells them apart
      if (l.pdf && inSheets.has(`${l.currency}|${l.id}`)) continue
      const k = `${l.currency}|${l.id}|${l.amount}|${l.time}`
      if (seen.has(k)) continue
      seen.add(k)
      all.push(l)
    }
  }
  const byCurrency = {}
  for (const l of all) (byCurrency[l.currency] ||= []).push(l)
  const accounts = Object.entries(byCurrency).map(([currency, ls]) => {
    // in time order (statements are often newest first: same-day lines keep the running balance order)
    const sorted = [...ls].sort((x, y) => (x.date === y.date ? (x.time && y.time ? x.time.localeCompare(y.time) : y.order - x.order) : x.date.localeCompare(y.date)))
    const withBal = sorted.filter((l) => l.balance !== null)
    const before = withBal.filter((l) => l.date < periodStart)
    const upTo = withBal.filter((l) => l.date <= periodEnd)
    const firstIn = withBal.find((l) => l.date >= periodStart)
    const opening = before.length ? before[before.length - 1].balance : firstIn ? firstIn.balance - firstIn.amount : null
    const closing = upTo.length ? upTo[upTo.length - 1].balance : opening
    const inYear = sorted.filter((l) => l.date >= periodStart && l.date <= periodEnd)
    // a quiet month at either end is normal; a longer gap usually means a statement is missing
    const shift = (d, days) => new Date(Date.parse(`${d}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10)
    const covers = sorted.length ? sorted[0].date <= shift(periodStart, 31) : false
    const coversEnd = sorted.length ? sorted[sorted.length - 1].date >= shift(periodEnd, -31) : false
    return { currency, opening, closing, count: inYear.length, first: sorted[0]?.date, last: sorted[sorted.length - 1]?.date, coversStart: covers, coversEnd, hasBalance: withBal.length > 0 }
  })
  const inYear = all.filter((l) => l.date >= periodStart && l.date <= periodEnd)
  const groups = {}
  for (const l of inYear) {
    const key = `${l.currency}|${payeeKey(l)}`
    ;(groups[key] ||= { key, name: payeeKey(l), display: l.who || l.description, currency: l.currency, lines: [] }).lines.push(l)
  }
  const list = Object.values(groups).map((g) => {
    const total = g.lines.reduce((s, l) => s + l.amount, 0)
    const inn = g.lines.filter((l) => l.amount > 0).reduce((s, l) => s + l.amount, 0)
    // what was chosen for this payee last time (saved per company) wins over the guess
    const known = rules[g.name]
    const pick = known && CATEGORIES.some((c) => c.key === known) ? { category: known, sure: true, remembered: true } : guess(g.name, g.lines)
    return { ...g, total, moneyIn: inn, moneyOut: total - inn, ...pick }
  })
  list.sort((x, y) => Math.abs(y.total) - Math.abs(x.total))
  return { accounts, groups: list, lineCount: inYear.length }
}

/**
 * The guide's answers from the chosen categories. rates: {USD: {avg, start, end}} as "1 GBP = x"; GBP needs none.
 * Costs are positive; a refund in a cost group lowers that cost. The exchange difference is what is left of the change
 * in the bank balances (in pounds) after every line is counted, shown as other income (gain) or a cost (loss).
 */
export function totalsFrom(groups, choices, accounts, rates) {
  const r = (cur, k) => (cur === 'GBP' ? 1 : Number(rates?.[cur]?.[k]) || 0)
  const gbp = (amount, cur, k = 'avg') => (r(cur, k) ? amount / r(cur, k) : NaN)
  const sum = {}
  let counted = 0
  for (const g of groups) {
    const cat = choices[g.key] || g.category
    const v = gbp(g.total, g.currency)
    sum[cat] = (sum[cat] || 0) + v
    // money moved between the company's own accounts is not income or cost: what it gains or loses in the exchange
    // is part of the exchange difference
    if (cat !== 'transfer') counted += v
  }
  let change = 0
  for (const a of accounts) change += gbp(a.closing || 0, a.currency, 'end') - gbp(a.opening || 0, a.currency, 'start')
  const fx = change - counted
  const out = { sales: Math.round(sum.sales || 0), other_income: Math.round((sum.other_income || 0) + (fx > 0 ? fx : 0)) }
  for (const g of COST_GROUPS) out[`cost_${g.key}`] = Math.round(-(sum[`cost_${g.key}`] || 0) + (g.key === 'other' && fx < 0 ? -fx : 0))
  const bank = accounts.reduce((s, a) => s + gbp(a.closing || 0, a.currency, 'end'), 0)
  return {
    answers: {
      ...Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v ? String(v) : ''])),
      equipment: (sum.equipment || 0) < 0 ? 'yes' : 'no',
      equipment_cost: (sum.equipment || 0) < 0 ? String(Math.round(-sum.equipment)) : '',
      bank: String(Math.round(bank)),
      dividends: (sum.dividends || 0) < 0 ? String(Math.round(-sum.dividends)) : '',
    },
    info: {
      directorOut: Math.round(-(sum.director_out || 0)),
      directorIn: Math.round(sum.director_in || 0),
      hmrc: Math.round(-(sum.hmrc || 0)),
      loan: Math.round(sum.loan || 0),
      fx: Math.round(fx),
      undecided: groups.filter((g) => (choices[g.key] || g.category) === 'decide').length,
      unknown: groups.filter((g) => (choices[g.key] || g.category) === 'unknown').length,
      unknownAmount: Math.round(Math.abs(sum.unknown || 0)),
      bad: Number.isNaN(bank) || Number.isNaN(counted),
    },
  }
}
