/**
 * The guided year-end filing (YearEndFiling.jsx) in plain arithmetic: turns simple answers ("how much came in", "how
 * much was in the bank on the last day") into the Companies House accounts and the CT600 data the filing screens
 * send, plus the checks that stop a filing that would be wrong. No React here, so it can be tested on its own.
 *
 * Treatment (the usual choices for a small company, said on screen where they matter):
 *   equipment is a fixed asset written down by 25% a year (reducing balance); the tax claim is the full cost of this
 *   year's equipment (Annual Investment Allowance), equipment from earlier years having been claimed already;
 *   entertaining is a cost in the accounts but not allowed for tax; Corporation Tax for the year is a creditor.
 */

export const COST_GROUPS = [
  { key: 'staff', label: 'Salaries on payroll', hint: 'Wages paid through PAYE, including a director’s salary.', pl: 'staff_costs' },
  { key: 'materials', label: 'Goods and materials', hint: 'Stock or materials bought to sell or to make what you sell.', pl: 'raw_materials' },
  { key: 'freelancers', label: 'Freelancers and contractors', hint: 'People or companies paid for work, not on payroll (Upwork, Payoneer, agencies).' },
  { key: 'software', label: 'Software, apps and websites', hint: 'Subscriptions, hosting, app or web development.' },
  { key: 'marketing', label: 'Advertising and marketing', hint: 'Google, Meta or Reddit ads, promotion.' },
  { key: 'office', label: 'Office, phone and internet', hint: 'Rent, utilities, phone and internet bills.' },
  { key: 'travel', label: 'Travel for work', hint: 'Train, flights, hotels and fuel for business trips.' },
  { key: 'professional', label: 'Accountant, legal and filing fees', hint: 'Accountancy, legal, Companies House fees.' },
  { key: 'bank', label: 'Bank and payment fees', hint: 'Bank charges, Stripe, PayPal or Wise fees.' },
  { key: 'entertaining', label: 'Client meals, drinks and gifts', hint: 'A cost in the accounts, but the tax rules do not allow it.' },
  { key: 'other', label: 'Anything else for the business', hint: 'Other business costs not listed above.' },
]

const DEPRECIATION_RATE = 0.25

export const n = (v) => {
  const t = String(v ?? '').replace(/[£,\s]/g, '')
  if (!t) return 0
  const x = Math.round(Number(t))
  return Number.isFinite(x) ? x : NaN
}

const iso = (d) => d.toISOString().slice(0, 10)
const ukDate = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
const addMonths = (dateText, months, days = 0) => {
  const d = new Date(`${dateText}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return null
  const day = d.getUTCDate()
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1))
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  // a period that ends on the last day of a month has its deadlines on the last day of a month too (30 April → 31 January)
  const atMonthEnd = day === new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
  target.setUTCDate((atMonthEnd ? last : Math.min(day, last)) + days)
  return iso(target)
}
const monthsLate = (due, today) => {
  if (!due || today <= due) return 0
  const a = new Date(`${due}T00:00:00Z`)
  const b = new Date(`${today}T00:00:00Z`)
  return (b - a) / (30.44 * 24 * 3600 * 1000)
}

/** Filing and payment dates for a period, and the late-filing penalties that apply on a given day. */
export function deadlines(periodEnd, today, firstAccounts = false, incDate = null) {
  if (!periodEnd) return null
  let accounts = addMonths(periodEnd, 9)
  if (firstAccounts && incDate && periodEnd >= addMonths(incDate, 12)) {
    // first accounts for more than 12 months: 21 months after incorporation, or 3 months after the year end if that is later
    const a = addMonths(incDate, 21)
    const b = addMonths(periodEnd, 3)
    accounts = a > b ? a : b
  }
  const ct600 = addMonths(periodEnd, 12)
  const payTax = addMonths(periodEnd, 9, 1)
  const late = monthsLate(accounts, today)
  const chPenalty = late <= 0 ? 0 : late <= 1 ? 150 : late <= 3 ? 375 : late <= 6 ? 750 : 1500
  const ctLate = monthsLate(ct600, today)
  const ctPenalty = ctLate <= 0 ? 0 : ctLate <= 3 ? 100 : 200
  return { accounts, ct600, payTax, chPenalty, ctPenalty, taxLate: payTax && today > payTax }
}

/**
 * Everything the guide works out from the answers. tax: Corporation Tax for the year from the server (pounds).
 * returns: the tax returns these accounts need, from the server: [{period_start, period_end, owed}]. Accounts for more
 * than 12 months need two, and each one's tax has its own date.
 */
export function plan(a, pre = {}, tax = 0, today = iso(new Date()), returns = []) {
  const dormant = a.traded === 'no'
  const last = pre.last_year || null
  const lastBs = (last && last.balance_sheet) || {}
  const firstYear = a.first_year === 'yes'
  const hasPrior = !firstYear
  const prior = last
    ? {
        called_up_not_paid: n(lastBs.called_up_not_paid),
        fixed_assets: n(lastBs.fixed_assets),
        current_assets: n(lastBs.current_assets),
        prepayments: n(lastBs.prepayments),
        creditors_within: n(lastBs.creditors_within),
        creditors_after: n(lastBs.creditors_after),
        provisions: n(lastBs.provisions),
        accruals: n(lastBs.accruals),
        equity: n(lastBs.equity),
      }
    : {
        called_up_not_paid: n(a.prior_unpaid),
        fixed_assets: n(a.prior_fixed),
        current_assets: n(a.prior_current),
        creditors_within: n(a.prior_creditors),
        equity: n(a.prior_unpaid) + n(a.prior_fixed) + n(a.prior_current) - n(a.prior_creditors),
      }
  const priorPl = last && last.pl ? last.pl : { turnover: n(a.prior_sales), other_charges: n(a.prior_costs), tax: n(a.prior_tax) }
  const priorStart = last ? last.period_start : a.prior_start
  const priorEnd = last ? last.period_end : a.prior_end

  const sales = dormant ? 0 : n(a.sales)
  const otherIncome = dormant ? 0 : n(a.other_income)
  const costs = {}
  let costTotal = 0
  for (const g of COST_GROUPS) {
    costs[g.key] = dormant ? 0 : n(a[`cost_${g.key}`])
    costTotal += costs[g.key] || 0
  }
  const newEquipment = !dormant && a.equipment === 'yes' ? n(a.equipment_cost) : 0
  const oldEquipment = hasPrior ? prior.fixed_assets || 0 : 0
  const pool = oldEquipment + newEquipment
  const depreciation = dormant ? 0 : Math.round(pool * DEPRECIATION_RATE) // nothing is written down in a dormant year
  const fixedAssets = pool - depreciation
  const profitBeforeTax = sales + otherIncome - costTotal - depreciation
  const taxForYear = dormant ? 0 : Math.max(Math.round(Number(tax) || 0), 0)
  const profitAfterTax = profitBeforeTax - taxForYear
  const taxPaid = dormant ? 0 : n(a.tax_paid)
  const taxStillOwed = Math.max(taxForYear - taxPaid, 0)
  // the balance sheet is a picture of the last day: only tax paid by then lowers what was owed (most companies pay
  // after the year end), and tax paid above the year's tax is money HMRC owes back
  const taxPaidInYear = Math.min(dormant ? 0 : n(a.tax_paid_in_year), taxPaid)
  const taxOwedAtEnd = Math.max(taxForYear - taxPaidInYear, 0)
  const taxRefundDue = Math.max(taxPaidInYear - taxForYear, 0)

  const shareCapital = n(a.share_capital || 1)
  const unpaidShares = a.unpaid_shares !== undefined ? n(a.unpaid_shares) : a.shares_paid === 'no' ? shareCapital : 0
  const cash = n(a.bank)
  const debtors = n(a.customers_owe) + n(a.director_owes) + taxRefundDue
  const creditors = n(a.bills_unpaid) + n(a.director_owed) + n(a.old_tax_owed) + taxOwedAtEnd
  const current = {
    called_up_not_paid: unpaidShares,
    fixed_assets: fixedAssets,
    current_assets: cash + debtors,
    creditors_within: creditors,
  }
  const netAssets = unpaidShares + fixedAssets + cash + debtors - creditors
  current.equity = netAssets

  const dividends = dormant ? 0 : n(a.dividends)
  const openingEquity = hasPrior ? prior.equity : 0
  const newShares = firstYear ? shareCapital : 0
  const expectedEquity = openingEquity + newShares + profitAfterTax - dividends
  const gap = netAssets - expectedEquity

  const due = deadlines(pre.period_end, today, firstYear, pre.inc_date)
  const payments = (returns.length > 1 ? returns.filter((r) => r.owed > 0) : taxStillOwed > 0 ? [{ period_end: pre.period_end, owed: taxStillOwed }] : []).map((r) => ({
    ...r,
    by: addMonths(r.period_end, 9, 1),
  }))
  const stops = []
  const warnings = []
  const bad = Object.entries({ ...a }).some(([k, v]) => /^(sales|other_income|cost_|equipment_cost|equipment_early|bank|customers_owe|director_owe|bills_unpaid|old_tax_owed|tax_paid|tax_paid_in_year|dividends|share_capital|prior_(fixed|current|creditors|sales|costs|tax)|losses_amount|associated_count)$/.test(k) && Number.isNaN(n(v)))
  if (bad) stops.push('Some amounts are not numbers. Type whole pounds, like 1250.')
  if (n(a.director_owes) > 0) {
    stops.push(
      'A director owes the company money at the year end. The accounts need a note about it and the tax return needs the CT600A pages (and maybe s455 tax). Please ask an accountant to finish this one.',
    )
  }
  if (Math.abs(gap) > 2 && !Number.isNaN(gap)) {
    stops.push(
      `The figures do not add up by £${Math.abs(gap).toLocaleString('en-GB')}. What the company owns and owes on the last day should equal last year's total plus this year's profit, minus dividends. Usually a sale or cost is missing, or the bank balance is wrong. Check the answers, or ask an accountant.`,
    )
  }
  const retainedBefore = hasPrior ? openingEquity - shareCapital : 0
  if (!dormant && dividends > 0 && retainedBefore + profitAfterTax < dividends) {
    stops.push('The dividends paid are more than the profits the company has made. That is not allowed. Please ask an accountant.')
  }
  if (dormant && n(a.bank) !== shareCapital - unpaidShares) {
    warnings.push('For a dormant company the bank balance usually equals the share money paid in.')
  }
  if (due) {
    if (due.chPenalty) warnings.push(`The accounts were due by ${ukDate(due.accounts)}. Companies House charges a late filing penalty of about £${due.chPenalty}.`)
    if (due.ctPenalty) warnings.push(`The tax return was due by ${ukDate(due.ct600)}. HMRC charges a late filing penalty of about £${due.ctPenalty}.`)
    for (const x of payments) if (x.by && today > x.by) warnings.push(`£${Math.round(x.owed).toLocaleString('en-GB')} of tax was due by ${ukDate(x.by)}. HMRC adds interest until it is paid.`)
  }
  if (n(a.old_tax_owed) > 0) warnings.push('Tax from an earlier year is still unpaid: pay it to HMRC to stop interest.')

  const employees = n(a.employees)
  const director = (a.director || pre.director || '').trim()
  const accountsCommon = {
    period_start: pre.period_start,
    period_end: pre.period_end,
    approval_date: a.approval_date,
    director,
    employees,
    current,
    ...(hasPrior
      ? { prior_start: priorStart, prior_end: priorEnd, prior: prior, prior_employees: last && last.employees != null ? last.employees : employees }
      : { prior_start: '', prior_end: '' }),
  }
  const pl = dormant
    ? {}
    : {
        turnover: sales,
        other_income: otherIncome,
        raw_materials: costs.materials,
        staff_costs: costs.staff,
        depreciation,
        other_charges: costTotal - costs.materials - costs.staff,
        tax: taxForYear,
      }
  const ch = {
    company_name: pre.company_name,
    company_number: pre.company_number,
    auth_code: a.auth_code || pre.auth_code || '',
    kind: dormant ? 'dormant' : 'micro',
    never_traded: dormant && a.ever_traded === 'no',
    include_pl: false,
    ...accountsCommon,
    pl,
    pl_prior: hasPrior && !dormant ? priorPl : {},
  }
  const comp = {
    profit_before_tax: profitBeforeTax,
    turnover: sales,
    depreciation,
    entertaining: (costs.entertaining || 0) + (dormant ? 0 : n(a.not_allowed)),
    capital_allowances: newEquipment,
    losses_brought_forward: a.losses === 'yes' ? n(a.losses_amount) : 0,
    associated_companies: a.associated === 'yes' ? n(a.associated_count) : 0,
    tax_already_paid: taxPaid,
    // two returns: the claim for equipment goes in the return for the time it was bought
    capital_allowances_first: newEquipment ? n(a.equipment_early) : 0,
  }
  const ct = {
    company_name: pre.company_name,
    company_number: pre.company_number,
    utr: a.utr || pre.utr || '',
    kind: dormant ? 'dormant' : 'trading',
    never_traded: dormant && a.ever_traded === 'no',
    period_start: pre.period_start,
    period_end: pre.period_end,
    principal_activity: a.activity || '',
    declarant_name: director,
    declarant_status: 'Director',
    exports: dormant ? '' : a.exports || '',
    trade_start: firstYear && a.trade_start > pre.period_start && a.trade_start <= pre.period_end ? a.trade_start : '',
    loan_to_participators: n(a.director_owes) > 0,
    accounts: { ...accountsCommon, pl, pl_prior: hasPrior && !dormant ? priorPl : {} },
    comp: dormant ? {} : comp,
  }
  return {
    dormant,
    sales,
    otherIncome,
    costTotal,
    depreciation,
    profitBeforeTax,
    taxForYear,
    taxStillOwed,
    taxOwedAtEnd,
    taxRefundDue,
    profitAfterTax,
    netAssets,
    gap,
    hasPrior,
    // for the bookkeeping report
    costs,
    fixedAssets,
    cash,
    customersOwe: n(a.customers_owe),
    directorOwes: n(a.director_owes),
    billsUnpaid: n(a.bills_unpaid),
    directorOwed: n(a.director_owed),
    oldTaxOwed: n(a.old_tax_owed),
    unpaidShares,
    shareCapital,
    openingEquity,
    dividends,
    due,
    payments,
    stops,
    warnings,
    ch,
    ct,
    taxInput: { ...ct, accounts: { ...ct.accounts, pl: { ...pl, tax: 0 } } },
  }
}
