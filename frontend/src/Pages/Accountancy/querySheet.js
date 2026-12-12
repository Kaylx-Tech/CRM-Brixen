/**
 * Year-end filing › the query sheet: the bank payments grouped by who was paid (left) and who paid (right), each with
 * what we think it is ("Sales ?") and an empty "Client comments" column, in the layout accountants send to clients
 * (navy title bar, grey headers, totals at the bottom). Written as a real .xlsx with its styles; the zip is built here
 * (stored, no compression) so no extra library is needed.
 */
import { CATEGORIES } from './bankImport'

const ANALYSIS = {
  sales: 'Sales',
  other_income: 'Other income',
  cost_staff: 'Salaries',
  cost_materials: 'Purchases',
  cost_freelancers: 'Freelancing cost',
  cost_software: 'Software / app development cost',
  cost_marketing: 'Advertisement cost',
  cost_office: 'Office / telephone cost',
  cost_travel: 'Travel cost',
  cost_professional: 'Accountancy / legal fees',
  cost_bank: 'Bank charges',
  cost_entertaining: 'Entertainment',
  cost_other: 'General expenses',
  equipment: 'Equipment (fixed asset)',
  director_out: 'Director’s drawings',
  director_in: 'Director’s loan',
  dividends: 'Dividend',
  loan: 'Loan',
  hmrc: 'HMRC',
}

/** {payments, receipts}: rows [{description, amount, currency, analysis}] largest first; transfers left out. */
export function querySheetRows(groups, choices = {}) {
  const payments = []
  const receipts = []
  for (const g of groups) {
    const cat = choices[g.key] || g.category
    if (cat === 'transfer') continue
    const confirmed = !!choices[g.key] || g.remembered
    let analysis = ANALYSIS[cat] || ''
    if (cat === 'cost_bank' && g.total > 0) analysis = 'Charges refund'
    if (analysis && !confirmed) analysis += ' ?'
    // "Payoneer.com 856384264" → "Payoneer.com", "*ANASHA JAE" → "ANASHA JAE", "Reddit Inc Ads REDDIT.COM" → "Reddit Inc Ads"
    let description = String(g.display || '')
      .replace(/^card transaction of -?[\d.,]+ \w{3} issued by /i, '')
      .replace(/^(sent money to|received money from) /i, '')
      .replace(/\s*\(fee:.*$/i, '')
      .replace(/^(paypal|pp|sq|sumup)\s*\*\s*/i, '')
      .replace(/^[*\s]+/, '')
      .replace(/\s+for:.*$/i, '')
      .replace(/\s+\+?\d[\d\s-]{4,}$/, '')
      .trim()
    if (/[a-z]/.test(description)) description = description.replace(/\s+[A-Z0-9][A-Z0-9.-]{3,}$/, '').trim()
    description = description || g.display
    const row = { description, amount: Math.round(g.total * 100) / 100, currency: g.currency, analysis, count: g.lines.length, key: g.key }
    ;(g.total < 0 ? payments : receipts).push(row)
  }
  const big = (x, y) => Math.abs(y.amount) - Math.abs(x.amount)
  return { payments: payments.sort(big), receipts: receipts.sort(big) }
}

export const categoryLabel = (key) => CATEGORIES.find((c) => c.key === key)?.label || key

// ── a small .xlsx writer ──────────────────────────────────────────────────────────────────────────────────────────

const xml = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const COLS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N']
// style ids (cellXfs below): 0 plain, 1 title, 2 header, 3 text, 4 amount, 5 total label, 6 total amount
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00;\\-#,##0.00"/></numFmts>
<fonts count="3"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="16"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF002060"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFA6A6A6"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"><color rgb="FF000000"/></left><right style="thin"><color rgb="FF000000"/></right><top style="thin"><color rgb="FF000000"/></top><bottom style="thin"><color rgb="FF000000"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="7">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="164" fontId="2" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`

function sheetXml(title, subtitle, { payments, receipts }, strings) {
  const rows = {}
  const sid = (v) => {
    const t = String(v ?? '')
    if (!strings.index.has(t)) {
      strings.index.set(t, strings.list.length)
      strings.list.push(t)
    }
    return strings.index.get(t)
  }
  const put = (col, row, cell) => ((rows[row] ||= {})[col] = cell)
  const text = (col, row, v, s = 3) => put(col, row, v === '' ? `<c r="${col}${row}" s="${s}"/>` : `<c r="${col}${row}" s="${s}" t="s"><v>${sid(v)}</v></c>`)
  const num = (col, row, v, s = 4) => put(col, row, `<c r="${col}${row}" s="${s}"><v>${Number(v) || 0}</v></c>`)
  const formula = (col, row, f, v) => put(col, row, `<c r="${col}${row}" s="6"><f>${f}</f><v>${v}</v></c>`)
  const blank = (col, row, s) => put(col, row, `<c r="${col}${row}" s="${s}"/>`)

  text('C', 3, title, 1)
  for (const c of ['D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M']) blank(c, 3, 1)
  if (subtitle) text('C', 4, subtitle, 0)
  const head = ['Description', 'Amount', 'Analysis', 'Source Bank', 'Client Comments']
  head.forEach((h, i) => {
    text(COLS[2 + i], 5, h, 2)
    text(COLS[8 + i], 5, h, 2)
  })
  const side = (list, first) => {
    list.forEach((r, i) => {
      const row = 6 + i
      text(COLS[first], row, r.description)
      num(COLS[first + 1], row, r.amount)
      text(COLS[first + 2], row, r.analysis)
      text(COLS[first + 3], row, r.currency)
      text(COLS[first + 4], row, '')
    })
  }
  side(payments, 2)
  side(receipts, 8)
  const last = 5 + Math.max(payments.length, receipts.length, 1)
  const totalRow = last + 2
  const sum = (list) => Math.round(list.reduce((s, r) => s + r.amount, 0) * 100) / 100
  // one currency per side adds up; with several, the total is per currency (in the label)
  const totals = (list, first, label) => {
    const curs = [...new Set(list.map((r) => r.currency))]
    curs.forEach((cur, i) => {
      const row = totalRow + i
      const rowsOf = list.map((r, j) => (r.currency === cur ? `${COLS[first + 1]}${6 + j}` : null)).filter(Boolean)
      text(COLS[first], row, `${label}${curs.length > 1 ? ` (${cur})` : ''}`, 5)
      formula(COLS[first + 1], row, curs.length > 1 ? `SUM(${rowsOf.join(',')})` : `SUM(${COLS[first + 1]}6:${COLS[first + 1]}${last})`, sum(list.filter((r) => r.currency === cur)))
    })
  }
  totals(payments, 2, 'Total Payments')
  totals(receipts, 8, 'Total Receipts')

  const body = Object.keys(rows)
    .map(Number)
    .sort((x, y) => x - y)
    .map((r) => `<row r="${r}" ht="${r === 3 ? 24 : 18}" customHeight="1">${COLS.filter((c) => rows[r][c]).map((c) => rows[r][c]).join('')}</row>`)
    .join('')
  const widths = [3.7, 3.7, 35, 13.3, 26, 12, 25, 3, 35, 13.3, 26, 12, 25]
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<dimension ref="A1:M${totalRow + 3}"/>
<sheetViews><sheetView workbookViewId="0" showGridLines="0"/></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
<sheetData>${body}</sheetData>
<mergeCells count="1"><mergeCell ref="C3:M3"/></mergeCells>
<pageSetup orientation="landscape"/>
</worksheet>`
}

const CRC = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
function crc32(bytes) {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** A zip (stored) of {name: text}. */
export function zip(files) {
  const enc = new TextEncoder()
  const parts = []
  const central = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const data = enc.encode(text)
    const fname = enc.encode(name)
    const crc = crc32(data)
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(4, 20, true)
    local.setUint16(8, 0, true)
    local.setUint32(14, crc, true)
    local.setUint32(18, data.length, true)
    local.setUint32(22, data.length, true)
    local.setUint16(26, fname.length, true)
    parts.push(new Uint8Array(local.buffer), fname, data)
    const cen = new DataView(new ArrayBuffer(46))
    cen.setUint32(0, 0x02014b50, true)
    cen.setUint16(4, 20, true)
    cen.setUint16(6, 20, true)
    cen.setUint32(16, crc, true)
    cen.setUint32(20, data.length, true)
    cen.setUint32(24, data.length, true)
    cen.setUint16(28, fname.length, true)
    cen.setUint32(42, offset, true)
    central.push(new Uint8Array(cen.buffer), fname)
    offset += 30 + fname.length + data.length
  }
  const size = central.reduce((s, p) => s + p.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, Object.keys(files).length, true)
  end.setUint16(10, Object.keys(files).length, true)
  end.setUint32(12, size, true)
  end.setUint32(16, offset, true)
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
}

/** The query sheet as an .xlsx Blob. */
export function querySheetFile(companyName, periodText, rows) {
  const title = `${String(companyName || '').toUpperCase()} - QUERY SHEET`
  const strings = { list: [], index: new Map() }
  const sheet = sheetXml(title, periodText, rows, strings)
  const sst = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.list.length}" uniqueCount="${strings.list.length}">${strings.list
    .map((t) => `<si><t xml:space="preserve">${xml(t)}</t></si>`)
    .join('')}</sst>`
  return zip({
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Query Sheet" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    'xl/styles.xml': STYLES,
    'xl/worksheets/sheet1.xml': sheet,
    'xl/sharedStrings.xml': sst,
  })
}

export function downloadQuerySheet(companyName, periodText, rows) {
  const url = URL.createObjectURL(querySheetFile(companyName, periodText, rows))
  const link = document.createElement('a')
  link.href = url
  link.download = `${companyName || 'Company'} - Query Sheet.xlsx`
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
