// The Knowledge Bank as the PI request form uses it: the products in search (every plan type), their documents and premium rates,
// the client-needs filters (wireframe 4) and the side-by-side comparison rows (wireframe 5).
// Facts only: nothing here ranks products or says which suits the client (no advice, MAS).
import { supabase } from './supabase'
import { fmtNum, groupMoneyInText, plain } from './num.ts'
import { FINANCING, ILP_NOTE, mixedNote, planKey, planLabel } from './families.ts'

export interface KbFact { v: string; doc?: string; page?: number }
export interface KbProduct {
  id: string; insurer: string; name: string; product_type: string; category: string; dpi: boolean; jurisdiction: string
  currencies: string[]; entry_age_min: number; entry_age_max: number; residency: string[]
  sa_min: number | null; sa_max: number | null; has_tpd: boolean; has_ci: boolean
  facts: Record<string, KbFact | undefined>; version: number; is_sample: boolean
  /** Read from an uploaded document by the reader; nobody has reviewed the values yet. */
  auto_read?: boolean
  /** False when the documents do not state the entry ages (the age filter then skips the product). Missing before 1u-upgrade.sql. */
  ages_stated?: boolean
}
export interface KbDocument { id: string; product_id: string; title: string; doc_type: string; version: string; effective_from: string | null; valid_until: string | null }
export interface KbRate { product_id: string; age: number; gender: string; smoker: boolean; rate: number; ci_rate: number | null }
export interface Kb { products: KbProduct[]; docs: Record<string, KbDocument>; rates: KbRate[] }

export async function loadKb(): Promise<Kb> {
  const [p, d, r] = await Promise.all([
    supabase.from('kb_checked_products').select('*').order('insurer').order('name'),
    supabase.from('kb_checked_documents').select('*'),
    supabase.from('kb_checked_rates').select('*'),
  ])
  return forMatrix({
    products: ((p.data as KbProduct[]) ?? []).map((x) => ({ ...x, sa_min: x.sa_min == null ? null : Number(x.sa_min), sa_max: x.sa_max == null ? null : Number(x.sa_max) })),
    docs: Object.fromEntries(((d.data as KbDocument[]) ?? []).map((x) => [x.id, x])),
    rates: ((r.data as KbRate[]) ?? []).map((x) => ({ ...x, rate: Number(x.rate), ci_rate: x.ci_rate == null ? null : Number(x.ci_rate) })),
  })
}

/** The Knowledge Bank document type of a bank's premium financing document. */
export const FINANCING_DOC_TYPE = 'Product Financing'
/** Premium financing never appears in Compare products or the Product Comparison Matrix (Kumar, 25 Nov and 3 Dec 2026):
 *  no Premium financing records, and no Product Financing documents as a value's source. They stay in the Knowledge Bank.
 *  The database view leaves the records out too (1x-upgrade.sql); this also covers a database without it. */
export function forMatrix(kb: Kb): Kb {
  const products = kb.products.filter((p) => planKey(p.product_type) !== FINANCING)
  const ids = new Set(products.map((p) => p.id))
  const docs = Object.fromEntries(Object.entries(kb.docs).filter(([, x]) => x.doc_type !== FINANCING_DOC_TYPE))
  return { products, docs, rates: kb.rates.filter((x) => ids.has(x.product_id)) }
}

export const productLabel = (p: { insurer: string; name: string }) => `${p.insurer} · ${p.name}`

/** Wireframe 4, fields 1 to 8, filled in from the request form. */
export interface Needs {
  profile: string
  age: number | null          // age next birthday
  residency: string
  currency: string
  mode: 'coverage' | 'budget'
  amount: number              // sum assured, or premium a year
  insurer: string             // 'All' or a name
  category: string            // 'All', 'Insurance', 'Investment'
  /** Plan type (families.ts key) or 'All'. Missing in needs saved before plan types came in: read as 'All'. */
  family?: string
  jurisdiction: string        // 'All', 'Onshore', 'Offshore'
  gender: string
  smoker: boolean
  ci: boolean                 // the form asks for critical illness cover
}

/** Indicative annual premium for the sum assured, from the rate sheet (null when there is no rate). */
export function premiumFor(kb: Kb, p: KbProduct, n: Needs, sumAssured: number): number | null {
  if (n.age == null) return null
  const r = kb.rates.find((x) => x.product_id === p.id && x.age === n.age && x.gender === n.gender && x.smoker === n.smoker)
  if (!r) return null
  const extra = n.ci ? r.ci_rate : 0
  if (n.ci && extra == null) return null
  return (sumAssured / 1000) * (r.rate + (extra ?? 0))
}
/** Budget mode: the cover the budget buys, capped at the product's maximum. */
export function coverFor(kb: Kb, p: KbProduct, n: Needs): number | null {
  const per1000 = premiumFor(kb, p, n, 1000)
  if (!per1000) return null
  const cover = Math.floor((n.amount / per1000) * 1000 / 1000) * 1000
  return p.sa_max ? Math.min(cover, p.sa_max) : cover
}

/** "Any" in the currency and residency filters (the Product Comparison Matrix page starts with every product shown). */
export const ANY = 'All'
/** The currency a premium is shown in: the filter's, else the product's first policy currency. */
export const curOf = (p: KbProduct, n: Needs) => (n.currency && n.currency !== ANY ? n.currency : p.currencies[0] ?? '')

/** The filters a product can fail, by name as on screen (for "3 products hidden by the Currency filter"). */
export type FilterName = 'Age' | 'Residency' | 'Currency' | 'Critical illness cover' | 'Insurer' | 'Insurance or investment' | 'Plan type'
  | 'Onshore / offshore' | 'Sum assured' | 'Budget'
/** Why a product does not fit the needs, with the filter that hides it (empty = it fits). */
export function misses(kb: Kb, p: KbProduct, n: Needs): { filter: FilterName; why: string }[] {
  const out: { filter: FilterName; why: string }[] = []
  const add = (filter: FilterName, why: string) => out.push({ filter, why })
  const money = (x: number) => `${p.currencies[0] ?? ''} ${fmtNum(x)}`
  if (n.age != null && (n.age < p.entry_age_min || n.age > p.entry_age_max)) add('Age', `entry age ${plain(p.entry_age_min)} to ${plain(p.entry_age_max)}`)
  if (n.residency && n.residency !== ANY && p.residency.length && !p.residency.includes(n.residency)) add('Residency', `not open to: ${n.residency.toLowerCase()}`)
  if (n.currency && n.currency !== ANY && !p.currencies.includes(n.currency)) add('Currency', `no ${n.currency} policies (${p.currencies.join(', ') || 'no currency'} only)`)
  if (n.ci && !p.has_ci) add('Critical illness cover', 'no critical illness cover')
  if (n.insurer !== 'All' && p.insurer !== n.insurer) add('Insurer', 'other insurer')
  if (n.category !== 'All' && p.category !== n.category) add('Insurance or investment', `${p.category.toLowerCase()} product`)
  if (n.family && n.family !== 'All' && planKey(p.product_type) !== n.family) add('Plan type', `plan type ${planLabel(p.product_type)}`)
  if (n.jurisdiction !== 'All' && p.jurisdiction !== n.jurisdiction) add('Onshore / offshore', p.jurisdiction.toLowerCase())
  if (n.mode === 'coverage' && n.amount > 0) {
    if (p.sa_min != null && n.amount < p.sa_min) add('Sum assured', `minimum sum assured ${money(p.sa_min)}`)
    if (p.sa_max != null && n.amount > p.sa_max) add('Sum assured', `maximum sum assured ${money(p.sa_max)}`)
  }
  if (n.mode === 'budget' && n.amount > 0) {
    const c = coverFor(kb, p, n)
    if (c != null && p.sa_min != null && c < p.sa_min) add('Budget', `the budget buys less than the minimum sum assured (${money(p.sa_min)})`)
  }
  return out
}
/** Why a product does not fit the needs (empty = it fits). */
export const whyNot = (kb: Kb, p: KbProduct, n: Needs): string[] => misses(kb, p, n).map((m) => m.why)

/** How many products each filter hides, most first: "4 by Currency (SGD), 1 by Sum assured". A product hidden by two
 *  filters counts under each. */
export function hiddenBy(kb: Kb, n: Needs): { filter: FilterName; count: number }[] {
  const by = new Map<FilterName, number>()
  for (const p of kb.products) for (const f of new Set(misses(kb, p, n).map((m) => m.filter))) by.set(f, (by.get(f) ?? 0) + 1)
  return [...by].map(([filter, count]) => ({ filter, count })).sort((a, b) => b.count - a.count)
}
/** The same needs with every filter that can hide a product set to "any" (gender, smoker and the amount's mode stay). */
export const clearedNeeds = (n: Needs): Needs => ({ ...n, age: null, residency: ANY, currency: ANY, amount: 0, insurer: 'All', category: 'All',
  family: 'All', jurisdiction: 'All', ci: false })

/** The plan types a row applies to (families.ts keys). A row without `only` applies to every plan type. */
const LIFE = ['Term life', 'Critical illness', 'Whole life', 'Mortgage cover', 'Investment-linked', 'Universal life', 'Endowment', 'Retirement and annuity']
const PROTECTION = ['Term life', 'Critical illness', 'Whole life', 'Health', 'Personal accident', 'Disability income', 'Long-term care', 'Mortgage cover']
const INVESTING = ['Investment-linked', 'Universal life']

/** Wireframe 5: the ten categories and their rows, shared by every plan type, plus rows only some plan types have
 *  (`only`). Keys starting with "_" are worked out from the product record. In a comparison, a row that applies to
 *  none of the products compared is left out, and a product it does not apply to shows "Not applicable". */
export const FACT_ROWS: { cat: string; label: string; key: string; only?: string[] }[] = [
  { cat: 'Product information', label: 'Insurer', key: '_insurer' },
  { cat: 'Product information', label: 'Product type', key: '_type' },
  { cat: 'Product information', label: 'Onshore / offshore', key: '_juris' },
  { cat: 'Product information', label: 'Policy currency', key: '_cur' },
  { cat: 'Eligibility', label: 'Entry age', key: '_age' },
  { cat: 'Eligibility', label: 'Who can apply', key: '_res' },
  { cat: 'Eligibility', label: 'Sum assured', key: '_sa' },
  { cat: 'Eligibility', label: 'Underwriting', key: 'uw' },
  { cat: 'Premium', label: 'Indicative annual premium', key: '_prem' },
  { cat: 'Premium', label: 'Premium term', key: 'premTerm' },
  { cat: 'Premium', label: 'Premium rates', key: 'guaranteed', only: PROTECTION },
  { cat: 'Premium', label: 'Payment modes', key: 'modes' },
  { cat: 'Coverage', label: 'Cover until', key: 'coverTo' },
  { cat: 'Coverage', label: 'Death', key: 'death', only: [...LIFE, 'Personal accident'] },
  { cat: 'Coverage', label: 'Terminal illness', key: 'ti', only: LIFE },
  { cat: 'Coverage', label: 'Total and permanent disability', key: 'tpd', only: [...LIFE, 'Personal accident', 'Disability income'] },
  { cat: 'Coverage', label: 'Critical illness', key: 'ci', only: LIFE },
  { cat: 'Coverage', label: 'Early critical illness', key: 'eci', only: LIFE },
  { cat: 'Coverage', label: 'Accidental death', key: 'ad' },
  { cat: 'Coverage', label: 'Hospital and surgical benefits', key: 'hospital', only: ['Health'] },
  { cat: 'Coverage', label: 'Deductible and co-insurance', key: 'deduct', only: ['Health'] },
  { cat: 'Coverage', label: 'Accident benefits', key: 'paBen', only: ['Personal accident'] },
  { cat: 'Coverage', label: 'Monthly benefit', key: 'income', only: ['Disability income', 'Long-term care'] },
  { cat: 'Product features', label: 'Conversion option', key: 'conversion', only: ['Term life', 'Critical illness', 'Mortgage cover'] },
  { cat: 'Product features', label: 'Renewal', key: 'renew', only: PROTECTION },
  { cat: 'Product features', label: 'Increase cover without medical', key: 'inc', only: [...LIFE, 'Disability income'] },
  { cat: 'Investment features', label: 'Investment component', key: 'invest' },
  { cat: 'Investment features', label: 'Policy / account value', key: 'account', only: INVESTING },
  { cat: 'Investment features', label: 'Guaranteed minimum crediting rate', key: 'minRate', only: ['Universal life'] },
  { cat: 'Investment features', label: 'Fund choices', key: 'funds', only: ['Investment-linked'] },
  { cat: 'Investment features', label: 'Bonuses', key: 'bonus', only: ['Whole life', 'Endowment', 'Retirement and annuity'] },
  { cat: 'Investment features', label: 'Maturity benefit', key: 'maturity', only: ['Endowment', 'Retirement and annuity', 'Whole life'] },
  { cat: 'Investment features', label: 'Income payouts', key: 'payout', only: ['Retirement and annuity', 'Universal life', 'Endowment', 'Investment-linked'] },
  { cat: 'Investment features', label: 'Cash / surrender value', key: 'cash' },
  { cat: 'Charges', label: 'Total distribution cost', key: 'dist' },
  { cat: 'Charges', label: 'Surrender charges', key: 'surrCharge', only: [...INVESTING, 'Endowment'] },
  { cat: 'Charges', label: 'Other fees', key: 'fees' },
  { cat: 'Policy conditions', label: 'Free-look period', key: 'freelook' },
  { cat: 'Policy conditions', label: 'Grace period', key: 'grace' },
  { cat: 'Policy conditions', label: 'Reinstatement', key: 'reinstate' },
  { cat: 'Policy conditions', label: 'Main exclusions', key: 'excl' },
  // Premium financing (a bank loan for a policy's premium): its own rows, and only "Other fees", "Special provisions"
  // and "Important considerations" of the rows above.
  { cat: 'Premium financing', label: 'Policies it can finance', key: 'finPolicies', only: [FINANCING] },
  { cat: 'Premium financing', label: 'Pricing', key: 'finPricing', only: [FINANCING] },
  { cat: 'Premium financing', label: 'Spread', key: 'finSpread', only: [FINANCING] },
  { cat: 'Premium financing', label: 'Cost of funds (COF)', key: 'finCof', only: [FINANCING] },
  { cat: 'Premium financing', label: 'Repricing', key: 'finReprice', only: [FINANCING] },
  { cat: 'Premium financing', label: 'Financing tenors', key: 'finTenor', only: [FINANCING] },
  { cat: 'Premium financing', label: 'Quantum of finance (how much can be borrowed)', key: 'finQuantum', only: [FINANCING] },
  { cat: 'Premium financing', label: 'Cancellation fee', key: 'finCancel', only: [FINANCING] },
  { cat: 'Premium financing', label: 'Margin call and close out', key: 'finMargin', only: [FINANCING] },
  { cat: 'Premium financing', label: 'Key risks', key: 'finRisks', only: [FINANCING] },
  { cat: 'Premium financing', label: 'Conditions on the rates', key: 'finTerms', only: [FINANCING] },
  { cat: 'Special provisions', label: 'Special provisions', key: 'special' },
  { cat: 'Important considerations', label: 'Important considerations', key: 'consider' },
]
/** Does this row apply to this plan type? */
/** The rows without `only` that a premium financing record has (the rest are about policies). */
const FINANCING_ALSO = new Set(['_insurer', '_type', '_cur', 'fees', 'special', 'consider'])
export const rowApplies = (row: { key?: string; only?: string[] }, type: string | null | undefined) =>
  planKey(type) === FINANCING ? !!row.only?.includes(FINANCING) || (!row.only && FINANCING_ALSO.has(row.key ?? ''))
    : !row.only || row.only.includes(planKey(type))
/** A row that does not apply to a product's plan type. */
export const NOT_APPLICABLE = 'Not applicable'
export const NOT_AVAILABLE = 'Not available'
/** A fact an auto-read product's document reader did not find: it may still be in the document. */
export const NOT_READ = 'Not found by the reader. See the Product Summary'
export const AUTO_TAG = 'Auto-read, not yet reviewed'
/** A product whose documents do not state its entry ages: 18 to 55 is assumed and used by the age filter (Kumar, 2 Dec 2026). */
export const AGES_NOT_STATED = 'Entry ages assumed, not stated in the document'
export const AGES_NOTE = 'Products marked "Entry ages assumed" do not state their entry ages in the Product Summary: 18 to 55 is assumed. Confirm the entry ages with the insurer.'
/** The entry ages, saying when they are the assumed ones. */
export const agesText = (p: Pick<KbProduct, 'entry_age_min' | 'entry_age_max' | 'ages_stated'>) =>
  p.ages_stated === false ? `Assumed: ${plain(p.entry_age_min)} to ${plain(p.entry_age_max)} (age next birthday), not stated in the document`
    : `${plain(p.entry_age_min)} to ${plain(p.entry_age_max)} (age next birthday)`
/** Products the "Exclude sample products" switch leaves out (the made-up "(sample)" products from 3c-sample-products.sql). */
export const withoutSamples = (kb: Kb, exclude: boolean): Kb => (exclude ? { ...kb, products: kb.products.filter((p) => !p.is_sample) } : kb)
/** What a blank cell says for this product. */
export const blankText = (p: KbProduct) => (p.auto_read ? NOT_READ : NOT_AVAILABLE)

export interface Cell { text: string; source: string }

const fmtDate = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleDateString('en-SG', { day: 'numeric', month: 'short', year: 'numeric' }) : ''
function sourceOf(kb: Kb, docId: string | undefined, page?: number) {
  const d = docId ? kb.docs[docId] : undefined
  if (!d) return ''
  return `${d.title}${page ? `, p.${plain(page)}` : ''}${d.effective_from ? ` · effective ${fmtDate(d.effective_from)}` : ''}`
}

/** One cell of the comparison: the value and where it came from. */
export function cellOf(kb: Kb, p: KbProduct, key: string, n: Needs): Cell {
  const ps = p.facts._ps?.doc ?? undefined
  const rs = p.facts._rs?.doc ?? undefined
  const fromPs = (text: string) => ({ text, source: sourceOf(kb, ps) })
  const money = (x: number | null) => x == null ? '' : `${p.currencies[0] ?? ''} ${fmtNum(x)}`
  switch (key) {
    case '_insurer': return fromPs(p.insurer)
    case '_type': return fromPs(`${planLabel(p.product_type)}${p.dpi ? ' (Direct Purchase Insurance)' : ''}`)
    case '_juris': return fromPs(p.jurisdiction)
    case '_cur': return fromPs(p.currencies.join(', '))
    case '_age': return fromPs(agesText(p))
    case '_res': return fromPs(p.residency.join('; '))
    case '_sa': return fromPs(p.sa_min != null || p.sa_max != null ? `${money(p.sa_min) || 'Any'} to ${money(p.sa_max) || 'no stated maximum'}` : '')
    case '_prem': {
      const sa = n.mode === 'coverage' ? n.amount : coverFor(kb, p, n)
      const prem = sa ? premiumFor(kb, p, n, sa) : null
      if (prem == null) return { text: '', source: sourceOf(kb, rs) }
      const who = `age ${plain(n.age)}, ${n.gender.toLowerCase()}, ${n.smoker ? 'smoker' : 'non-smoker'}`
      return { text: `${curOf(p, n)} ${fmtNum(Math.round(prem))} a year for ${curOf(p, n)} ${fmtNum(sa)} cover (${who}, paying to age 65${n.ci ? ', with critical illness rider' : ''}). Indicative only; the PI gives the actual premium.`, source: sourceOf(kb, rs) }
    }
    default: {
      const f = p.facts[key]
      const row = FACT_ROWS.find((r) => r.key === key)
      // A value found is always shown; a blank row the plan type does not have says so (not "not found").
      if (!f?.v && row && !rowApplies(row, p.product_type)) return { text: `${NOT_APPLICABLE} (${planLabel(p.product_type)})`, source: '' }
      if (key === 'invest' && !f && planKey(p.product_type) === 'Term life') return { text: `${NOT_AVAILABLE} (term plan)`, source: sourceOf(kb, ps) }
      return { text: groupMoneyInText(f?.v ?? ''), source: f ? sourceOf(kb, f.doc, f.page) : '' }
    }
  }
}

/** Every row for the chosen products, with a flag for rows whose values differ. Rows that apply to none of the
 *  products' plan types (and hold no value) are left out. */
export function comparisonRows(kb: Kb, products: KbProduct[], n: Needs) {
  return FACT_ROWS.filter((row) => products.some((p) => rowApplies(row, p.product_type) || p.facts[row.key]?.v)).map((row) => {
    const cells = products.map((p) => cellOf(kb, p, row.key, n))
    const differ = cells.some((c) => c.text !== cells[0].text)
    return { ...row, cells, differ }
  })
}

export const DISCLAIMER = 'Factual comparison only. Product features are taken from each insurer\'s documents in the Knowledge Bank. ' +
  'It is not a recommendation and does not consider the client\'s financial situation or needs. Read the Product Summary and ' +
  'Policy Illustration before deciding. Premiums are indicative; the PI gives the actual premium.'
/** Notes under the disclaimer for the products compared: different plan types, and investment-linked policies. */
export function compareNotes(products: KbProduct[]): string[] {
  const types = products.map((p) => planKey(p.product_type))
  const out: string[] = []
  if (new Set(types).size > 1) out.push(mixedNote(types))
  if (types.includes('Investment-linked')) out.push(ILP_NOTE)
  return out
}
/** Added under the disclaimer when an auto-read product is compared. */
export const AUTO_NOTE = 'Products marked "Auto-read, not yet reviewed" were read from the insurer\'s documents by the system and no one has ' +
  'checked the values yet. They may be incomplete or wrong: confirm them in the Product Summary before relying on them.'
