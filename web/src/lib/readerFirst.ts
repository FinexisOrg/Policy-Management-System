// Reader first, Claude only for what it can't read (Kumar, 9 Dec 2026). With Admin > Document reader set to Claude,
// the reader in the browser (its rules, the places taught for the insurer, OCR) reads every PI and Knowledge Bank
// document first. Claude is asked only when the reader did not recognise the document, and then fills only what the
// reader left blank (or, on a PI, only guessed with its general rules): the reader's own values always stay.
// After a person checks and saves the result, the reader learns where Claude's values sit (piTeach.learn,
// kbTeach.lessonsFrom), so the next document of that layout is read without Claude.
import { FIELDS, type Found } from './piExtract.ts'
import { MAIN_PI } from './piTeach.ts'
import type { SummaryResult } from './kbExtract.ts'
import { FIN_AI_KEYS, type FinancingResult } from './kbFinancing.ts'
import { KB_AI_FACTS } from './kbAi.ts'
import { fmtNum, plain } from './num.ts'

// ---------- What Claude is sent ----------

/**
 * A PDF's text for Claude, page by page, as the reader read it with pdf.js; null when the PDF must be sent as it is.
 * Claude bills a PDF page as its text plus a picture of it (about 2,600 tokens); the text alone is about a third of
 * that and read as well on every test (10 Dec 2026: 0 wrong values on 33 PIs, Knowledge Bank summaries 23 of 24
 * record fields vs 20 of 24 from the PDF). Only when every page has its own text: a scanned page (read with OCR, or
 * skipped), a page with almost no text (a table printed as a picture) or a reading stopped part-way sends the PDF.
 */
export function pdfTextForClaude(pages: { page: number; lines: { text: string }[]; skipped?: boolean }[], opts: { ocrPages?: number[]; total?: number; partial?: boolean } = {}): string | null {
  if (!pages.length || opts.partial || (opts.total != null && pages.length !== opts.total)) return null
  if (pages.some((p) => p.skipped || opts.ocrPages?.includes(p.page) || p.lines.length < 3)) return null
  return pages.map((p) => `=== Page ${plain(p.page)} ===\n` + p.lines.map((l) => l.text).join('\n')).join('\n\n')
}

// ---------- PIs ----------

/** The main values of a PI. Not the currency, which cannot be taught (most PIs show it beside every amount). */
export const CORE_PI = MAIN_PI
/** How many main values the reader's own rules (or places taught for the insurer) must read for the PI's layout to
 *  count as recognised. Not all 7: many PIs never show some (a total premium, a premium term), and a layout the reader
 *  knows, or one it was taught, still leaves those blank. */
export const RECOGNISED_AT = 4

/** The labels of the main values the reader did not read with its own rules or taught places: blank, or read only
 *  by the general rules for unknown layouts. `absent`: main values this plan's PIs do not show (remembered when an
 *  earlier PI of the plan was saved without them, piTeach 'absent' places): not counted as missing. */
export function piGaps(found: Record<string, Found>, absent: string[] = []): string[] {
  return CORE_PI.filter((k) => (!found[k]?.value || found[k].guess) && !absent.includes(k)).map((k) => FIELDS.find((f) => f.key === k)?.label ?? k)
}
/** True when the reader recognised the PI's layout: Claude is not needed. */
export const piRecognised = (found: Record<string, Found>, absent: string[] = []) => CORE_PI.length - piGaps(found, absent).length >= RECOGNISED_AT

/** Sum assured fields, written as whole amounts on every PI: one with cents ("1,000,000.60") is an OCR misreading. */
const SUMS = ['death_sa', 'tpd_sa', 'ci_sa']
/**
 * Main values of a scanned PI that look misread (Kumar, 10 Dec 2026: on scanned PIs, ask Claude when a cross-check
 * fails). Only values read from pages read with OCR count: a cross-check failing on a PDF's own text is a PI that
 * really differs (renewals, step-ups), and Claude would not read it better. Returns the field keys.
 */
/** The amounts, sums, terms and ages read from pages read with OCR (not by Claude): where OCR misreads digits. Words
 *  (plan name, campaign, benefits) are kept as the reader read them: Claude words them differently, not better. */
export const ocrFields = (found: Record<string, Found>, ocrPages: number[] = []) =>
  Object.keys(found).filter((k) => !!found[k]?.value && !found[k].claude && found[k].page != null && ocrPages.includes(found[k].page!)
    && ['money', 'sum', 'years', 'age'].includes(FIELDS.find((f) => f.key === k)?.kind ?? '') && /\d/.test(found[k].value))

export function ocrDoubts(found: Record<string, Found>, ocrPages: number[] = []): string[] {
  const ocr = (k: string) => !!found[k]?.value && !found[k].claude && found[k].page != null && ocrPages.includes(found[k].page!)
  const n = (k: string) => (/^\d+(?:\.\d+)?$/.test(found[k]?.value ?? '') ? Number(found[k].value) : null)
  const out = new Set<string>()
  // (Not a renewable plan's total to the maximum age: tagged Check by design, it is not misread.)
  for (const k of CORE_PI) if (ocr(k) && found[k].check && !/renewals included/.test(found[k].line ?? '')) out.add(k)
  for (const k of SUMS) if (ocr(k) && n(k) !== null && !Number.isInteger(n(k))) out.add(k)
  // A rider's sum assured above the death sum assured, or a rider's premium above the whole annual premium.
  for (const k of ['tpd_sa', 'ci_sa']) if (n(k) !== null && n('death_sa') !== null && n(k)! > n('death_sa')! && (ocr(k) || ocr('death_sa'))) { out.add('death_sa'); if (ocr(k)) out.add(k) }
  for (const k of ['tpd_premium', 'ci_premium', 'base_premium']) if (n(k) !== null && n('annual_premium') !== null && n(k)! > n('annual_premium')! + 1 && (ocr(k) || ocr('annual_premium'))) { out.add('annual_premium'); if (ocr(k)) out.add(k) }
  // A cash value at the end of the term as large as the death sum assured: a term plan's cash value is far smaller
  // (often none), so OCR took the wrong column (10 Dec 2026 test: a rough scan read 400,000 where the PI says none).
  if (n('cash_value') !== null && n('death_sa') !== null && n('cash_value')! > 0 && n('cash_value')! >= n('death_sa')! && ocr('cash_value')) out.add('cash_value')
  // A premium term longer than the policy term.
  if (n('premium_term') !== null && n('policy_term') !== null && n('premium_term')! > n('policy_term')! && (ocr('premium_term') || ocr('policy_term'))) { out.add('policy_term'); out.add('premium_term') }
  return [...out]
}

/** Claude's cells added to the reader's. A cell is Claude's when the reader left it blank or only guessed it with its
 *  general rules; where Claude reads something else than a value the reader kept, a note says so.
 *  `unrecognised`: the reader did not recognise the PI's layout, so its values come from rules made for other layouts
 *  (10 Dec 2026 test: every wrong value on 20 new PIs came from those, e.g. accidental death "Included" where the PI
 *  says not included, a UK PI's total premium taken as one year's; Claude read all of them right). Then Claude's value
 *  is used wherever the two differ, and the reader's is in the note; only places ops taught for this insurer
 *  (tagged Learned) are kept. */
export function mergePi(own: Record<string, Found>, claude: Record<string, Found>, doubtful: string[] = [], unrecognised = false): { found: Record<string, Found>; filled: string[]; differs: string[] } {
  const found = { ...own }
  const filled: string[] = [], differs: string[] = []
  const label = (k: string) => FIELDS.find((f) => f.key === k)?.label ?? k
  for (const [k, c] of Object.entries(claude)) {
    const o = own[k]
    // `doubtful`: values of a scanned page that fail a cross-check (ocrDoubts): Claude's reading of the page is used.
    if (!o?.value || o.guess) { found[k] = c; filled.push(label(k)); continue }
    if (o.value === c.value) continue
    // `overrode`: the reader's own value Claude's replaced; ops confirming Claude's teaches the reader that its own
    // rules are wrong here for this insurer (piTeach.learn: a correction).
    if (doubtful.includes(k) || (unrecognised && !o.learned)) { found[k] = { ...c, overrode: o.value }; filled.push(`${label(k)} (the reader read ${o.value})`); continue }
    differs.push(`${label(k)} (Claude read ${c.value})`)
  }
  return { found, filled, differs }
}

// ---------- Knowledge Bank documents ----------

/** The key facts a Product Summary is expected to have (not a bank's financing facts). */
export const SUMMARY_FACTS = KB_AI_FACTS.filter((f) => !FIN_AI_KEYS.has(f.key)).map((f) => f.key)

/** Why a Product Summary reading counts as not recognised: the plain names of what the reader is missing ([] = it is
 *  recognised). Missing = the product name, insurer, plan type or policy currency, or fewer than half the key facts.
 *  Entry ages are not counted: many real Singapore Product Summaries do not state them. */
export function summaryGaps(s: (SummaryResult & { absent?: string[] }) | undefined): string[] {
  if (!s) return ['the whole document']
  const out: string[] = []
  if (!s.record.name?.trim()) out.push('product name')
  if (!s.record.insurer?.trim()) out.push('insurer')
  if (!s.planType) out.push('plan type')
  if (!s.record.currencies?.length) out.push('policy currency')
  // Facts a saved record of this product does not have (kbTeach 'absent' places) are not looked for: half of the
  // facts this product's Product Summary has is enough (Kumar, 10 Dec 2026).
  const keys = SUMMARY_FACTS.filter((k) => !s.absent?.includes(k))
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
