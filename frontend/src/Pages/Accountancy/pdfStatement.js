/**
 * Year-end filing › bank statements as PDF: reads the text of a statement PDF in the browser (pdf.js, loaded only when
 * a PDF is chosen), finds the transaction table and turns it into rows for bankImport.js (Date, Description, Money
 * Out, Money In, Balance). Works with the usual layouts: a header row naming the columns (Paid out / Paid in / Balance,
 * Debit / Credit, Withdrawals / Deposits…), dates on the first line of each day or on every line, descriptions over
 * several lines. The running balance is used to check every amount (and to tell money in from money out when the
 * columns cannot be told apart). A scanned statement (a picture, no text) cannot be read: the reader says so.
 */

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 }
const MONTH_RE = '(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*'
const DATE_RES = [
  // 01/02/2025, 1-2-25, 01.02.2025
  { re: /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/, parse: (m) => [m[3], m[2], m[1]] },
  // 2025-02-01
  { re: /^(\d{4})-(\d{2})-(\d{2})\b/, parse: (m) => [m[1], m[2], m[3]] },
  // 01 Feb 2025, 1 February 25, 01-Feb-2025, 01Feb25
  { re: new RegExp(`^(\\d{1,2})[ -]?${MONTH_RE}[ ,-]*(\\d{2,4})\\b`, 'i'), parse: (m) => [m[3], MONTHS[m[2].toLowerCase().slice(0, 3)] || MONTHS[m[2].toLowerCase()], m[1]] },
  // Feb 01, 2025
  { re: new RegExp(`^${MONTH_RE} (\\d{1,2}),? (\\d{4})\\b`, 'i'), parse: (m) => [m[3], MONTHS[m[1].toLowerCase().slice(0, 3)], m[2]] },
  // 01 Feb (no year: filled in from the statement)
  { re: new RegExp(`^(\\d{1,2})[ -]${MONTH_RE}\\b(?![ -]?\\d)`, 'i'), parse: (m) => [null, MONTHS[m[2].toLowerCase().slice(0, 3)], m[1]] },
]
const AMOUNT_RE = /^\(?[-+]?\s?[£$€]?\s?-?(\d{1,3}([, ]\d{2,3})+|\d+)\.\d{2}\)?\s?(CR|DR|DB|C|D|-)?$/i

// compared without spaces and signs: some banks print "£ Paid out" or "Pay m e nt t y pe and de t ails"
const HEADERS = {
  date: /^(date|postingdate|posteddate|transactiondate|txndate|transdate|bookingdate)$/,
  description: /^(description|details|particulars|narrative|narration|transaction|transactions|transactiondetails|transactiondescription|paymenttypeanddetails|paymentdetails|reference|memo)$/,
  out: /^(paidout|moneyout|out|debit|debits|withdrawal|withdrawals|withdrawn|payments?|debitamount|dr|amountout|outgoing|spent)$/,
  in: /^(paidin|moneyin|in|credit|credits|deposits?|receipts?|creditamount|cr|amountin|incoming|received)$/,
  amount: /^(amount|value)$/,
  balance: /^(balance|runningbalance|accountbalance|availablebalance)$/,
}
const compact = (t) =>
  String(t || '')
    .replace(/\((UTC|GBP|USD|EUR|PKR|AED|£|\$|€)\)|\b(GBP|USD|EUR|PKR)\b/gi, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '')
const BALANCE_TEXT = /^[*\s]*(statement\s*)?(balance\s*(brought|carried)\s*forward|brought\s*forward|carried\s*forward|opening\s*balance|closing\s*balance|start(ing)?\s*balance|end(ing)?\s*balance|balance\s*[bc]\/?f(wd)?)/i
// HSBC, Barclays… print how it was paid in front of the name
const TYPE_CODE = /^(BP|CR|VIS|DD|SO|OBP|ATM|TFR|DR|CHQ|FPI|FPO|BGC|STO|DEB|\)\)\))\s+(?=\S)/

export function parseDate(text, year) {
  const t = String(text || '').trim()
  for (const { re, parse } of DATE_RES) {
    const m = t.match(re)
    if (!m) continue
    let [y, mo, d] = parse(m)
    y = y ? (String(y).length === 2 ? `20${y}` : String(y)) : year ? String(year) : null
    mo = Number(mo)
    d = Number(d)
    if (!y || !mo || mo > 12 || !d || d > 31) continue
    return { iso: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`, len: m[0].length, hasYear: !!parse(m)[0] }
  }
  return null
}

export function parseAmount(text) {
  const t = String(text || '').trim()
  if (!AMOUNT_RE.test(t)) return null
  const neg = /^\(.*\)$/.test(t) || /-/.test(t) || /(DR|DB|D)$/i.test(t)
  const v = Number(t.replace(/[^\d.]/g, ''))
  return Number.isFinite(v) ? (neg ? -v : v) : null
}

/** Text items of every page → lines [{page, y, items: [{str, x, end}]}], top to bottom. */
export function toLines(pages) {
  const out = []
  pages.forEach((items, page) => {
    const rows = []
    for (const it of items) {
      const str = String(it.str || '').trim()
      // words for screen readers are printed with no width (Lloyds and Halifax: "Money In (£) blank.")
      if (!str || (str.length > 2 && it.w < 0.5)) continue
      let row = rows.find((r) => Math.abs(r.y - it.y) <= 2.5)
      if (!row) rows.push((row = { page, y: it.y, items: [] }))
      row.items.push({ str, x: it.x, end: it.x + it.w })
    }
    rows.sort((a, b) => b.y - a.y)
    const lines = []
    for (const r of rows) {
      r.items.sort((a, b) => a.x - b.x)
      // an amount printed a little higher or lower than its line belongs to it
      const above = lines[lines.length - 1]
      const apart = above && above.y - r.y <= 4.5 && r.items.every((i) => above.items.every((j) => i.x > j.end + 1 || i.end < j.x - 1))
      if (apart) above.items = [...above.items, ...r.items].sort((a, b) => a.x - b.x)
      else lines.push(r)
    }
    for (const r of lines) {
      // pieces of one word or number printed separately ("1,2" "34.56") are joined when they touch
      const merged = []
      for (const it of r.items) {
        const prev = merged[merged.length - 1]
        if (prev && it.x - prev.end < 1.2) {
          prev.str += it.str
          prev.end = it.end
        } else merged.push({ ...it })
      }
      r.items = merged.map((i) => ({ ...i, str: i.str.replace(/(?<=[\w)])\.$/, '') })).filter((i) => i.str)
      out.push(r)
    }
  })
  return out
}

function headerOf(line) {
  const cols = {}
  for (const c of line.items) {
    const t = compact(c.str)
    for (const [k, re] of Object.entries(HEADERS)) if (!cols[k] && re.test(t)) cols[k] = { x: c.x, end: c.end }
    if (t === 'type' || t === 'transactiontype') cols.type = { x: c.x, end: c.end }
    // Starling: "End of day account balance" over three lines
    if (t === 'account' && cols.in && cols.out) cols.balance = cols.balance || { x: c.x, end: c.end }
  }
  // Wise: Description, Incoming, Outgoing, Amount (the balance), with the date under the description
  if (cols.in && cols.out && cols.amount && !cols.balance) {
    cols.balance = cols.amount
    delete cols.amount
  }
  if (!cols.out && !cols.in && !cols.amount) return null
  if (cols.date) return cols
  return cols.description && cols.in && cols.out && cols.balance ? { ...cols, dateBelow: true } : null
}

/** Wise statements of 2024 and before have no heading row: the columns come from the lines above "Transaction: …". */
function oldWise(lines) {
  const first = lines.filter((l, i) => /\bTransaction: /.test(lines[i + 1]?.items.map((x) => x.str).join(' ') || '') && l.items.length > 2)
  if (!first.length) return null
  const balance = Math.max(...first.map((l) => l.items[l.items.length - 1].end))
  const amount = Math.max(...first.map((l) => l.items[l.items.length - 2].end))
  return { description: { x: first[0].items[0].x, end: first[0].items[0].end }, amount: { x: amount - 60, end: amount }, balance: { x: balance - 10, end: balance }, dateBelow: true }
}

const CURRENCIES = [
  [/\b(GBP|USD|EUR|AED|CAD|AUD) (statement|on \d)/i, 1],
  [/\b(account\s*)?currency\b[^A-Z]{0,40}\b(GBP|USD|EUR|PKR|AED|INR|CAD|AUD)\b/i, 2],
  [/\b(pak(istani)? rupees?|PKR)\b/i, 'PKR'],
]
function currencyOf(text) {
  for (const [re, get] of CURRENCIES) {
    const m = text.match(re)
    if (m) return typeof get === 'number' ? m[get].toUpperCase() : get
  }
  return /£|sort\s*code/i.test(text) ? 'GBP' : /€/.test(text) ? 'EUR' : null
}

/** The table's lines: {date, text, money: {out, in, amount}, balance, balanceText}. Nothing outside the tables. */
function tableLines(lines, currency, learn) {
  const foreign = { GBP: /^[-+(]*[$€]/, USD: /^[-+(]*[£€]/, EUR: /^[-+(]*[£$]/ }[currency]
  const years = [...lines.flatMap((l) => l.items.map((i) => i.str)).join(' ').matchAll(/\b(20\d{2})\b/g)].map((m) => Number(m[1]))
  const year = years.length ? Math.min(...years.slice(0, 40)) : new Date().getFullYear()
  const headed = new Set(lines.filter(headerOf).map((l) => l.page))
  // pages that carry the table on without a heading of their own; summaries, pots and small print do not
  const carries = new Set(lines.filter((l) => parseDate(l.items.map((i) => i.str).join(' '), year) && l.items.some((i) => parseAmount(i.str) !== null)).map((l) => l.page))
  let cols = headed.size ? null : oldWise(lines)
  if (cols) for (const l of lines) carries.add(l.page)
  // where the amounts really stand (some banks print them well to the side of their heading), left to right
  const printed = lines.flatMap((l) => (parseDate(l.items.map((i) => i.str).join(' '), year) ? l.items.filter((i) => parseAmount(i.str) !== null) : []))
  const found = {}
  const edges = (n) => {
    if (found[n] !== undefined) return found[n]
    found[n] = null
    for (const side of ['end', 'x']) {
      const at = []
      for (const i of [...printed].sort((a, b) => a[side] - b[side])) {
        const c = at[at.length - 1]
        if (c && i[side] - c.max <= 4) {
          c.max = i[side]
          c.n += 1
        } else at.push({ min: i[side], max: i[side], n: 1 })
      }
      const real = at.filter((c) => c.n >= Math.max(2, printed.length * 0.02))
      if (real.length === n && n > 1) {
        found[n] = { side, at: real.map((c) => (c.min + c.max) / 2) }
        break
      }
    }
    return found[n]
  }
  let inTable = false
  let page = -1
  let last = null
  const out = []
  for (const line of lines) {
    if (line.page !== page) {
      page = line.page
      inTable = !!cols && !headed.has(page) && (carries.has(page) || cols.dateBelow)
      out.push({ pageBreak: true })
    }
    const h = headerOf(line)
    if (h) {
      cols = h
      inTable = true
      continue
    }
    if (!inTable) continue
    const row = { date: null, words: [], money: {}, balance: null, y: line.y, dateBelow: !!cols.dateBelow }
    let cells = line.items
    const d = parseDate(cells.map((c) => c.str).join(' '), last ? Number(last.slice(0, 4)) : year)
    if (d && (cols.dateBelow || cells[0].x < (cols.description ? cols.description.x : cols.date.end + 30))) {
      let iso = d.iso
      if (!d.hasYear && last && Number(last.slice(5, 7)) === 12 && Number(iso.slice(5, 7)) === 1) iso = `${Number(last.slice(0, 4)) + 1}${iso.slice(4)}`
      row.date = iso
      last = iso
      let used = 0
      const rest = []
      for (const c of cells) {
        if (used >= d.len) rest.push(c)
        else if (used + c.str.length > d.len + 1) {
          const left = c.str.slice(Math.max(0, d.len - used)).trim()
          if (left) rest.push({ ...c, str: left })
        }
        used += c.str.length + 1
      }
      cells = rest
    }
    const moneyKeys = ['out', 'in', 'amount', 'balance'].filter((k) => cols[k])
    const leftmost = Math.min(...moneyKeys.map((k) => cols[k].x))
    for (const c of cells) {
      // "Revolut Rate £1.00 = $1.34 … $10.00": the price in another currency, not a payment of its own
      if (foreign && foreign.test(c.str) && parseAmount(c.str) !== null) continue
      if (/^(OD|O\/D|D|DR)$/.test(c.str) && row.balance !== null && c.x >= cols.balance.x) {
        row.balance = -Math.abs(row.balance) // overdrawn
        continue
      }
      const v = parseAmount(c.str)
      if (v !== null && c.end > leftmost - 25) {
        const places = learn ? edges(moneyKeys.length) : null
        let best = null
        for (const k of moneyKeys) {
          const i = [...moneyKeys].sort((m, n) => cols[m].x - cols[n].x).indexOf(k)
          const dist = places ? Math.abs(c[places.side] - places.at[i]) : Math.min(Math.abs(c.x - cols[k].x), Math.abs(c.end - cols[k].end))
          if (!best || dist < best.dist) best = { k, dist }
        }
        if (best.k === 'balance') row.balance = row.balance ?? v
        else row.money[best.k] = row.money[best.k] ?? v
      } else if (cols.type && Math.abs(c.x - cols.type.x) < 6 && c.end < leftmost) continue
      else if (!parseDate(c.str, year) || c.str.length > 12) row.words.push(c.str)
    }
    row.text = row.words.join(' ').replace(/\s+/g, ' ').trim()
    if (row.text.length <= 1) row.text = ''
    // words that start well to the left of the description are small print, not part of a payment
    if (!row.date && cols.description && line.items[0].x < cols.description.x - 25) row.margin = true
    row.hasMoney = Object.keys(row.money).length > 0
    row.balanceText = BALANCE_TEXT.test(row.text)
    if (row.date || row.text || row.hasMoney || row.balance !== null) out.push(row)
  }
  return out
}

/** Lines of a statement → rows for bankImport.js, with how many balances were checked and which did not agree. */
export function statementRows(allLines) {
  // Monzo prints each savings pot as a statement of its own after the account: not this account's lines
  let pot = false
  const lines = allLines.filter((l) => {
    const t = l.items.map((i) => i.str).join(' ')
    if (/^pot statement$/i.test(t)) pot = true
    else if (/account statement$/i.test(t)) pot = false
    return !pot
  })
  // amounts under their headings, or where most of them stand: whichever way more balances agree
  const score = (r) => r.checked - r.wrong.length * 2
  const byHeading = read(lines, false)
  if (byHeading.count && !byHeading.wrong.length && byHeading.checked) return byHeading
  const learned = read(lines, true)
  return score(learned) > score(byHeading) ? learned : byHeading
}

function read(lines, learn) {
  const currency = currencyOf(lines.map((l) => l.items.map((i) => i.str).join(' ')).join('\n'))
  const rows = tableLines(lines, currency, learn)
  const dated = rows.filter((r) => r.date && !r.balanceText)
  // where the words are: before the amounts (HSBC: the date and name, then the reference with the amount) or after
  const dateBelow = rows.some((r) => r.dateBelow)
  const before = !dateBelow && dated.filter((r) => !r.hasMoney).length > dated.filter((r) => r.hasMoney).length
  // a line of words belongs to the line it is printed closest to
  const gap = (i, j) => (rows[j] && !rows[j].pageBreak && rows[j].y !== undefined ? Math.abs(rows[i].y - rows[j].y) : 999)
  const list = []
  let pending = []
  let date = null
  let open = null
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]
    if (r.pageBreak) {
      pending = []
      open = null
      continue
    }
    if (dateBelow && r.date && !r.hasMoney) {
      if (open && !open.date) {
        open.date = r.date
        open.id = (r.text.match(/Transaction: (\S+)/) || [])[1]
        open.reference = (r.text.match(/Reference: (.+)$/) || [])[1]
      }
      open = null
      continue
    }
    if (r.date) date = r.date
    if (r.balanceText) {
      if (r.balance !== null) list.push({ balanceOnly: r.balance })
      pending = []
      open = null
      continue
    }
    if (r.hasMoney) {
      const parts = before ? [...pending, r.text].filter(Boolean) : [r.text].filter(Boolean)
      if (!before && pending.length) parts.unshift(...pending)
      open = { date: dateBelow ? null : date, parts, money: r.money, balance: r.balance }
      pending = []
      if (date || dateBelow) list.push(open)
      continue
    }
    if (r.balance !== null) {
      const t = list[list.length - 1]
      if (t && !t.balanceOnly && t.balance === null) t.balance = r.balance
      else list.push({ balanceOnly: r.balance })
      if (!r.text) continue
    }
    if (!r.text) continue
    if (r.margin && !r.date) {
      open = null
      continue
    }
    if (before || r.date || gap(i, i + 1) < gap(i, i - 1) - 0.5) pending.push(r.text)
    else if (open && open.parts.length < 4 && gap(i, i - 1) <= 16) open.parts.push(r.text)
    else open = null // small print under the table
  }
  const items = list.filter((t) => 'balanceOnly' in t || t.date)
  // oldest or newest first: whichever way the balances agree
  const down = settle(items, before, currency)
  const up = settle([...items].reverse(), before, currency)
  const tx = items.filter((t) => t.date)
  const newestFirst = tx.length > 1 && tx[0].date > tx[tx.length - 1].date
  if (up.checked === down.checked) return newestFirst ? up : down
  return up.checked > down.checked ? up : down
}

const cents = (v) => Math.round(v * 100)

/** Signs and running balance (lines oldest first); every printed balance is checked against the lines before it. */
function settle(list, before, currency) {
  const items = list.map((t) => ({ ...t }))
  let segment = []
  let prev = null
  let checked = 0
  const wrong = []
  const close = (balance) => {
    if (prev !== null && segment.length) {
      const diff = cents(balance) - prev
      const sum = segment.reduce((n, t) => n + cents(t.amount), 0)
      if (sum === diff) checked += 1
      else if (segment.length === 1 && Math.abs(diff) === Math.abs(sum)) {
        segment[0].amount = -segment[0].amount // one Amount column without signs: the balance tells which way
        checked += 1
      } else wrong.push({ date: segment[segment.length - 1].date, text: segment[segment.length - 1].parts[0] || '', by: (diff - sum) / 100 })
    }
    prev = cents(balance)
    segment = []
  }
  for (const t of items) {
    if ('balanceOnly' in t) {
      close(t.balanceOnly)
      continue
    }
    const m = t.money
    t.amount = m.out !== undefined || m.in !== undefined ? Math.abs(m.in || 0) - Math.abs(m.out || 0) : m.amount
    segment.push(t)
    if (t.balance !== null) close(t.balance)
  }
  // a running balance on every line (also what keeps two equal payments on one day apart)
  const ordered = items.filter((t) => !('balanceOnly' in t) && t.amount)
  let run = null
  for (let i = 0; i < ordered.length; i++) {
    if (ordered[i].balance !== null) run = cents(ordered[i].balance)
    else if (run !== null) run += cents(ordered[i].amount)
    ordered[i].run = run
  }
  for (let i = ordered.length - 2; i >= 0; i--) {
    if (ordered[i].run === null && ordered[i + 1].run !== null) ordered[i].run = ordered[i + 1].run - cents(ordered[i + 1].amount)
  }
  const body = []
  const head = ['Date', 'Payee Name', 'Description', 'Reference', 'Money Out', 'Money In', 'Balance', 'Currency', 'Transaction ID']
  ordered.forEach((t, i) => {
    const parts = t.parts.map((x) => x.replace(TYPE_CODE, '').trim()).filter(Boolean)
    const name = before && parts.length > 1 ? parts[0] : ''
    const description = parts.join(' ') || '(no description)'
    const reference = t.reference || (name ? parts.slice(1).join(' ') : '')
    const amount = Math.round(t.amount * 100) / 100
    body.push([t.date, name, description, reference, amount < 0 ? -amount : '', amount > 0 ? amount : '', t.run === null ? `line ${i + 1}` : t.run / 100, currency || '', t.id || ''])
  })
  // newest first, as in the banks' own CSV files (bankImport.js puts same-day lines in order from that)
  return { rows: [head, ...body.reverse()], checked, wrong, count: body.length }
}

let pdfjsPromise = null
async function pdfjs() {
  if (!pdfjsPromise) {
    // ?worker: built as a plain .js file (some servers send .mjs with a type browsers refuse)
    pdfjsPromise = Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?worker')]).then(([lib, worker]) => {
      lib.GlobalWorkerOptions.workerPort = new worker.default()
      return lib
    })
  }
  return pdfjsPromise
}

/** pdf bytes → text items per page [{str, x, y, w}]. lib: pdf.js (passed in by tests). */
export async function pdfItems(data, lib) {
  const pdf = await (lib || (await pdfjs())).getDocument({ data, isEvalSupported: false }).promise
  const pages = []
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p)
    const content = await page.getTextContent()
    const items = content.items.filter((it) => String(it.str || '').trim())
    // a page printed sideways: turn it so that lines run left to right
    const up = items.filter((it) => it.transform[1] > Math.abs(it.transform[0])).length > items.length / 2
    const down = items.filter((it) => -it.transform[1] > Math.abs(it.transform[0])).length > items.length / 2
    pages.push(
      items.map((it) => {
        const [x, y] = [it.transform[4], it.transform[5]]
        return { str: it.str, x: up ? y : down ? -y : x, y: up ? -x : down ? x : y, w: it.width }
      })
    )
  }
  return pages
}

/** A statement PDF File → {rows, error}. rows go to bankImport.linesFromRows. */
export async function readPdfStatement(file) {
  let pages
  try {
    pages = await pdfItems(new Uint8Array(await file.arrayBuffer()))
  } catch (e) {
    if (/password/i.test(String(e?.message || e))) return { rows: [], error: `${file.name}: this PDF has a password. Download it again without one.` }
    return { rows: [], error: `${file.name}: this PDF could not be opened.` }
  }
  if (!pages.some((items) => items.some((i) => String(i.str || '').trim()))) {
    return { rows: [], error: `${file.name}: this PDF is a scanned picture with no text in it. Download the statement from online banking (PDF, CSV or Excel).` }
  }
  const got = statementRows(toLines(pages))
  if (!got.count) return { rows: [], error: `${file.name}: no transactions could be read in this PDF. Download the statement as CSV or Excel instead.` }
  const warn = got.wrong.length > 0 ? `The amounts do not add up to the balance printed on the statement in ${got.wrong.length} place${got.wrong.length > 1 ? 's' : ''} (first on ${got.wrong[0].date.split('-').reverse().join('/')}). Check them, or use the CSV or Excel statement.` : null
  return { rows: got.rows, error: null, warn, checked: got.checked }
}
