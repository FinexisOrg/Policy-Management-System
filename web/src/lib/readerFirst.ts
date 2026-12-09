// Reader first, Claude only for what it can't read (Kumar, 9 Dec 2026). With Admin > Document reader set to Claude,
// the reader in the browser (its rules, the places taught for the insurer, OCR) reads every PI and Knowledge Bank
// document first. Claude is asked only when the reader did not recognise the document, and then fills only what the
// reader left blank (or, on a PI, only guessed with its general rules): the reader's own values always stay.
// After a person checks and saves the result, the reader learns where Claude's values sit (piTeach.learn,
// kbTeach.lessonsFrom), so the next document of that layout is read without Claude.
import { FIELDS, type Found } from './piExtract.ts'
import type { SummaryResult } from './kbExtract.ts'
import { FIN_AI_KEYS, type FinancingResult } from './kbFinancing.ts'
import { KB_AI_FACTS } from './kbAi.ts'
import { fmtNum } from './num.ts'

// ---------- PIs ----------

/** The main values of a PI. Not the currency, which cannot be taught (most PIs show it beside every amount). */
export const CORE_PI = ['insurer', 'policy_name', 'death_sa', 'policy_term', 'premium_term', 'annual_premium', 'total_premium']
/** How many main values the reader's own rules (or places taught for the insurer) must read for the PI's layout to
 *  count as recognised. Not all 7: many PIs never show some (a total premium, a premium term), and a layout the reader
 *  knows, or one it was taught, still leaves those blank. */
export const RECOGNISED_AT = 4

/** The labels of the main values the reader did not read with its own rules or taught places: blank, or read only
 *  by the general rules for unknown layouts. */
export function piGaps(found: Record<string, Found>): string[] {
  return CORE_PI.filter((k) => !found[k]?.value || found[k].guess).map((k) => FIELDS.find((f) => f.key === k)?.label ?? k)
}
/** True when the reader recognised the PI's layout: Claude is not needed. */
export const piRecognised = (found: Record<string, Found>) => CORE_PI.length - piGaps(found).length >= RECOGNISED_AT

/** Claude's cells added to the reader's. A cell is Claude's when the reader left it blank or only guessed it with its
 *  general rules; where Claude reads something else than a value the reader kept, a note says so. */
export function mergePi(own: Record<string, Found>, claude: Record<string, Found>): { found: Record<string, Found>; filled: string[]; differs: string[] } {
  const found = { ...own }
  const filled: string[] = [], differs: string[] = []
  const label = (k: string) => FIELDS.find((f) => f.key === k)?.label ?? k
  for (const [k, c] of Object.entries(claude)) {
    const o = own[k]
    if (!o?.value || o.guess) { found[k] = c; filled.push(label(k)); continue }
    if (o.value !== c.value) differs.push(`${label(k)} (Claude read ${c.value})`)
  }
  return { found, filled, differs }
}

// ---------- Knowledge Bank documents ----------

/** Why a Product Summary reading counts as not recognised: the plain names of what the reader is missing ([] = it is
 *  recognised). Missing = the product name, insurer, plan type or policy currency, or fewer than half the key facts.
 *  Entry ages are not counted: many real Singapore Product Summaries do not state them. */
export function summaryGaps(s: SummaryResult | undefined): string[] {
  if (!s) return ['the whole document']
  const out: string[] = []
  if (!s.record.name?.trim()) out.push('product name')
  if (!s.record.insurer?.trim()) out.push('insurer')
  if (!s.planType) out.push('plan type')
  if (!s.record.currencies?.length) out.push('policy currency')
  const keys = KB_AI_FACTS.filter((f) => !FIN_AI_KEYS.has(f.key)).map((f) => f.key)
  const got = keys.filter((k) => s.facts[k]?.v?.trim()).length
  if (got * 2 < keys.length) out.push(`most key facts (found ${fmtNum(got)} of ${fmtNum(keys.length)})`)
  return out
}

/** The same for a bank's financing document: the bank, the loan currencies, and rates or at least 3 facts. */
export function financingGaps(f: FinancingResult | undefined): string[] {
  if (!f) return ['the whole document']
  const out: string[] = []
  if (!f.record.insurer?.trim()) out.push('lender (bank)')
  if (!f.record.currencies?.length) out.push('loan currencies')
  if (!f.finRates.length && Object.keys(f.facts).length < 3) out.push('rates and facts')
  return out
}

const blank = (v: unknown) => v == null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length)

/** Claude's reading added to the reader's: only blanks are filled. Returns the merged reading and the keys Claude
 *  filled (record fields as autoPayload names them: entry_age, sa_min ...; fact keys). */
export function mergeSummary<T extends SummaryResult>(own: T, claude: SummaryResult): { summary: T; keys: string[] } {
  const summary: T = { ...own, record: { ...own.record }, facts: { ...own.facts }, filled: [...own.filled], notes: [...own.notes] }
  const keys: string[] = []
  const rec = summary.record as Record<string, unknown>
  const cr = claude.record as Record<string, unknown>
  if (blank(rec.entry_age_min) && blank(rec.entry_age_max) && !blank(cr.entry_age_min) && !blank(cr.entry_age_max)) {
    rec.entry_age_min = cr.entry_age_min; rec.entry_age_max = cr.entry_age_max; keys.push('entry_age')
  }
  for (const k of ['name', 'insurer', 'sa_min', 'sa_max', 'currencies', 'residency', 'dpi', 'jurisdiction', 'has_tpd', 'has_ci']) {
    if (blank(rec[k]) && !blank(cr[k])) { rec[k] = cr[k]; keys.push(k) }
  }
  for (const [k, f] of Object.entries(claude.facts)) if (!summary.facts[k]?.v?.trim() && f.v?.trim()) { summary.facts[k] = f; keys.push(k) }
  if (!summary.planType && claude.planType) {
    summary.planType = claude.planType; summary.kind = claude.kind; keys.push('product_type')
    summary.notes = summary.notes.filter((n) => !/what kind of plan|plan type/i.test(n))
  }
  if (keys.length) summary.filled.push(`by Claude: ${fmtNum(keys.length)} more`)
  return { summary, keys: [...new Set(keys)] }
}

/** The same for a financing document; its rates are Claude's only when the reader found none. */
export function mergeFinancing(own: FinancingResult, claude: FinancingResult): { financing: FinancingResult; keys: string[] } {
  const { summary, keys } = mergeSummary(own, claude)
  const financing: FinancingResult = { ...summary, finRates: own.finRates, source: own.source }
  if (!own.finRates.length && claude.finRates.length) { financing.finRates = claude.finRates; financing.source = claude.source; keys.push('_fin_rates') }
  return { financing, keys }
}
