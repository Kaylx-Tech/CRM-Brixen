import { COST_GROUPS, n } from './yearEndPlan'

/**
 * File accounts › Manual filing, for someone who knows nothing about accounts: the few plain questions that the bank
 * statements and the Companies House record do not answer (manualQuestions), and the answers the accounts need made from
 * them (manualAnswers → plan() in yearEndPlan.js). No React here, so it can be tested on its own.
 *
 * The accounts are worked out so that they add up by themselves: money a customer still owed counts as a sale of this
 * year, a bill not paid yet or paid by the director counts as a cost, and what was owed at the start of the year is
 * followed to the end of it.
 */

const DAY = 86400000
const isoDay = (t) => new Date(t).toISOString().slice(0, 10)
const at = (d) => Date.parse(`${d}T00:00:00Z`)
const gbp = (v) => `£${Math.round(Math.abs(v)).toLocaleString('en-GB')}`
const ukDate = (d) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '')
const SMALL = 2 // pounds: rounding, not a question

/** Are these the company's first accounts? 'yes', 'no', or '' when Companies House has not said and nobody answered. */
export function firstYear(a, pre) {
  if (pre?.last_year) return 'no'
  if (pre?.first_accounts === true) return 'yes'
  if (pre?.first_accounts === false) return 'no'
  return a.first_year || ''
}

/** Last year's dates: up to the day before this year; the first accounts began on the day the company was set up. */
export function lastYearDates(pre) {
  if (!pre?.period_start) return { start: '', end: '' }
  const end = at(pre.period_start) - DAY
  const inc = pre.inc_date ? at(pre.inc_date) : NaN
  if (inc < end && end - inc <= 549 * DAY) return { start: pre.inc_date, end: isoDay(end) }
  const d = new Date(end + DAY)
  return { start: isoDay(Date.UTC(d.getUTCFullYear() - 1, d.getUTCMonth(), d.getUTCDate())), end: isoDay(end) }
}

// what the company had and owed at the start of the year, besides equipment
function atStart(a, pre, info) {
  if (firstYear(a, pre) !== 'no') return { owedIn: 0, owedOut: 0 }
  const b = pre.last_year?.balance_sheet
  const current = b ? n(b.current_assets) + n(b.prepayments) + n(b.called_up_not_paid) : n(a.prior_current)
  const owedOut = b ? n(b.creditors_within) + n(b.creditors_after) + n(b.accruals) + n(b.provisions) : n(a.prior_creditors)
  const bank = info?.noBalance ? n(a.bank_start) : n(info?.opening)
  return { owedIn: current - bank, owedOut }
}

/** How the money owed at the start, the director's money, loans and HMRC payments run through the year. */
function follow(a, pre, info) {
  const first = firstYear(a, pre) === 'yes'
  const { owedIn, owedOut } = atStart(a, pre, info)
  const hmrc = n(info?.hmrc)
  const loan = n(info?.loan)
  const taxSettled = Math.min(Math.max(hmrc, 0), owedOut)
  const loanSettled = Math.min(Math.max(-loan, 0), owedOut - taxSettled)
  const rest = owedOut - taxSettled - loanSettled
  const pocket = a.pocket === 'yes' ? n(a.pocket_amount) : 0
  // the shares of a new company are paid for out of what the director put in (a share capital of £1 is left alone)
  const shares = first && n(a.share_capital || 1) > SMALL ? n(a.share_capital) : 0
  const put = (rest > SMALL && a.start_owed === 'director' ? rest : 0) + n(info?.directorIn) - n(info?.directorOut) + pocket
  const sharesPaid = Math.min(Math.max(put, 0), shares)
  return { owedIn, rest, hmrcExtra: hmrc - taxSettled, newLoan: Math.max(loan, 0), pocket, shares, unpaidShares: shares - sharesPaid, director: put - sharesPaid }
}

/**
 * The questions still worth asking, in order: [{key, type, label, hint, options, amount}]. type: 'yesno' (with `amount`:
 * the box shown after Yes), 'choice' (options [[value, label]]), 'amount', 'count' or 'text'.
 * profit: this year's profit as far as it is known.
 */
export function manualQuestions(a, pre, info, { dormant = false, profit = 0 } = {}) {
  const q = []
  const first = firstYear(a, pre)
  const last = ukDate(pre.period_end)
  if (dormant) q.push({ key: 'ever_traded', type: 'yesno', label: 'Has the company ever done any business?', hint: 'Sold something, been paid, or paid a bill, at any time since it was set up.' })
  if (!pre.last_year && pre.first_accounts !== true && pre.first_accounts !== false) q.push({ key: 'first_year', type: 'yesno', label: 'Are these the company’s first accounts?', hint: 'Yes if it has never sent accounts to Companies House before.' })
  // a company that never traded had the same last year as this year
  if (first === 'no' && !pre.last_year && !(dormant && a.ever_traded !== 'yes')) q.push({ key: 'prior', type: 'last_year' })
  if (dormant) {
    if (a.ever_traded === 'no') {
      q.push({ key: 'share_capital', type: 'amount', label: 'How much are all the company’s shares worth?', hint: 'Usually £1 or £100. It is on the papers from when the company was set up.' })
      q.push({ key: 'shares_paid', type: 'yesno', label: 'Is that share money in a company bank account?', hint: 'No if the company has no bank account.' })
    }
  } else {
    if (info?.noBalance) {
      q.push({ key: 'bank', type: 'amount', label: `How much was in the bank on ${last}?`, hint: 'The statement did not print it. Add all the company’s accounts together, in pounds.' })
      if (first === 'no') q.push({ key: 'bank_start', type: 'amount', label: `How much was in the bank on ${ukDate(pre.period_start)}?`, hint: 'The first day of the year.' })
    }
    const f = follow(a, pre, info)
    const known = first === 'yes' || !!pre.last_year || (String(a.prior_current ?? '').trim() !== '' && String(a.prior_creditors ?? '').trim() !== '')
    if (known && f.owedIn > SMALL)
      q.push({ key: 'start_due', type: 'yesno', label: `Last year ${gbp(f.owedIn)} was still owed to the company. Was it paid this year?` })
    if (known && f.rest > SMALL)
      q.push({
        key: 'start_owed',
        type: 'choice',
        label: `Last year the company still owed ${gbp(f.rest)}. What happened to it?`,
        options: [
          ['paid', 'The company paid it'],
          ['owed', 'It is still owed'],
          ['director', 'It is owed to the director'],
        ],
      })
    if (Math.abs(f.hmrcExtra) > SMALL)
      q.push({
        key: 'hmrc_for',
        type: 'choice',
        label: `The bank shows ${gbp(f.hmrcExtra)} ${f.hmrcExtra > 0 ? 'paid to' : 'received from'} HMRC. What was it for?`,
        options: [...(f.hmrcExtra > 0 ? [['ct', 'Corporation Tax']] : []), ['staff', 'Tax for staff wages (PAYE)'], ['vat', 'VAT'], ['other', 'A penalty or something else']],
      })
    q.push({ key: 'late_customers', type: 'yesno', label: `On ${last}, did any customer still have to pay the company?`, hint: 'For work done or goods sold before that day.', amount: { key: 'late_customers_amount', label: 'How much in total?' } })
    q.push({ key: 'late_bills', type: 'yesno', label: `On ${last}, did the company have bills it had not paid yet?`, hint: 'For example the accountant or a supplier. Not tax.', amount: { key: 'late_bills_amount', label: 'How much in total?' } })
    q.push({ key: 'pocket', type: 'yesno', label: 'Did the director pay any company costs with their own money?', hint: 'And the company has not paid it back.', amount: { key: 'pocket_amount', label: 'How much in total?' } })
    if (f.director < -SMALL)
      q.push({
        key: 'director_took',
        type: 'choice',
        label: `The director took ${gbp(f.director)} more than they put in. What was it?`,
        options: [
          ['dividend', 'Their share of the profit (dividend)'],
          ['salary', 'Salary'],
          ['back', 'They must pay it back'],
        ],
      })
    if (first === 'yes') q.push({ key: 'share_capital', type: 'amount', label: 'How much are all the company’s shares worth?', hint: 'Usually £1 or £100. It is on the papers from when the company was set up.' })
    if (first === 'no' && !pre.last_year) q.push({ key: 'losses', type: 'yesno', label: 'Did the company lose money in earlier years?', hint: 'A loss from before lowers this year’s tax.', amount: { key: 'losses_amount', label: 'How much loss is left to use?', hint: 'On last year’s tax return. Put 0 if you do not know.' } })
    // other companies share the lower tax band, which starts to matter only with a larger profit
    if (profit > 10000) q.push({ key: 'associated', type: 'yesno', label: 'Does the owner have any other company?', hint: 'It can change the tax.', amount: { key: 'associated_count', label: 'How many others?', count: true } })
    q.push({ key: 'employees', type: 'count', label: 'How many people worked in the company?', hint: 'Count the director too.' })
  }
  if (!String(pre.director || '').trim()) q.push({ key: 'director', type: 'text', label: 'What is the director’s full name?' })
  return q
}

/** Has this question got its answer? */
export function answered(q, a) {
  const has = (k) => String(a[k] ?? '').trim() !== ''
  if (q.type === 'last_year') return ['prior_fixed', 'prior_current', 'prior_creditors'].every(has)
  if (q.type === 'text') return has(q.key) && String(a[q.key]).trim().length > 1
  if (q.type === 'yesno') return has(q.key) && (a[q.key] !== 'yes' || !q.amount || has(q.amount.key))
  return has(q.key)
}

/** The answers plan() needs, made from the simple ones and the bank. `stops`: why this cannot be done here. */
export function manualAnswers(a, pre, info, dormant, today) {
  const first = firstYear(a, pre)
  const dates = lastYearDates(pre)
  const out = {
    ...a,
    first_year: first,
    approval_date: today, // the director approves them on the day they are checked here
    prior_start: dates.start,
    prior_end: dates.end,
  }
  if (dormant) {
    out.employees = '0'
    if (a.ever_traded === 'yes') {
      if (first === 'yes') return { answers: out, stops: ['A company that did business in its first year is not dormant. Go back to File Accounts and choose Micro-entity accounts.'] }
      // nothing happened this year: everything is as it was
      const b = pre.last_year?.balance_sheet
      out.bank = String(b ? n(b.current_assets) + n(b.prepayments) + n(b.called_up_not_paid) : n(a.prior_current))
      out.bills_unpaid = String(b ? n(b.creditors_within) + n(b.creditors_after) + n(b.accruals) + n(b.provisions) : n(a.prior_creditors))
    } else {
      const shares = n(a.share_capital || 1)
      const paid = a.shares_paid !== 'no'
      out.bank = String(paid ? shares : 0)
      out.prior_current = out.bank
      out.prior_unpaid = paid ? '' : String(shares)
      out.prior_fixed = ''
      out.prior_creditors = ''
    }
    return { answers: out, stops: [] }
  }
  const f = follow(a, pre, info)
  const stops = []
  const add = (key, v) => {
    if (v) out[key] = String(n(out[key]) + v)
  }
  // every total is rounded to whole pounds: the pound or two this leaves over goes into the other costs
  if (!info?.noBalance && info?.opening !== undefined) {
    const spent = COST_GROUPS.reduce((s, g) => s + n(a[`cost_${g.key}`]), 0) + (a.equipment === 'yes' ? n(a.equipment_cost) : 0) + n(a.dividends)
    const flows = n(a.sales) + n(a.other_income) - spent + n(info.directorIn) - n(info.directorOut) - n(info.hmrc) + n(info.loan)
    const drift = n(a.bank) - n(info.opening) - flows
    if (Math.abs(drift) <= 10) add('cost_other', -drift)
  }
  const lateCustomers = a.late_customers === 'yes' ? n(a.late_customers_amount) : 0
  const lateBills = a.late_bills === 'yes' ? n(a.late_bills_amount) : 0
  out.customers_owe = ''
  out.bills_unpaid = ''
  out.director_owed = ''
  out.director_owes = ''
  out.old_tax_owed = ''
  out.tax_paid = ''
  out.tax_paid_in_year = ''
  add('sales', lateCustomers)
  add('customers_owe', lateCustomers)
  add('cost_other', lateBills + f.pocket)
  add('bills_unpaid', lateBills + f.newLoan)
  if (f.owedIn > SMALL) {
    if (a.start_due === 'no') add('customers_owe', f.owedIn)
    else {
      if (n(a.sales) < f.owedIn) stops.push(`You said customers paid the ${gbp(f.owedIn)} they owed from last year, but the bank shows only ${gbp(n(a.sales))} from customers. Go back and check that answer.`)
      add('sales', -f.owedIn) // last year's sale, paid this year
    }
  }
  if (f.rest > SMALL) {
    if (a.start_owed === 'paid') {
      const spent = COST_GROUPS.reduce((s, g) => s + n(a[`cost_${g.key}`]), 0)
      if (spent < f.rest) stops.push(`You said the company paid the ${gbp(f.rest)} it owed from last year, but the bank shows only ${gbp(spent)} of costs. Go back and check that answer.`)
      add('cost_other', -f.rest) // last year's cost, paid this year
    } else if (a.start_owed !== 'director') add('bills_unpaid', f.rest)
  }
  if (Math.abs(f.hmrcExtra) > SMALL) {
    if (a.hmrc_for === 'ct') {
      out.tax_paid = String(f.hmrcExtra)
      out.tax_paid_in_year = out.tax_paid
    } else if (a.hmrc_for === 'staff') add('cost_staff', f.hmrcExtra)
    else {
      add('cost_other', f.hmrcExtra)
      if (f.hmrcExtra > 0) out.not_allowed = String(f.hmrcExtra) // a penalty is a cost, but does not lower the tax
    }
    if (a.hmrc_for === 'vat') stops.push('The company pays VAT. Its sales and costs must be shown without VAT, so please ask an accountant to finish this one.')
  }
  out.unpaid_shares = String(f.unpaidShares)
  // what the director still has to pay for their shares is shown as shares not paid, not as money taken
  const director = f.director
  if (director > 0) out.director_owed = String(director)
  else if (director < -SMALL) {
    if (a.director_took === 'dividend') add('dividends', -director)
    else if (a.director_took === 'salary') add('cost_staff', -director)
    else out.director_owes = String(-director)
  }
  out.losses = a.losses || (pre.losses_forward > 0 ? 'yes' : 'no')
  out.associated = a.associated || 'no'
  return { answers: out, stops }
}
