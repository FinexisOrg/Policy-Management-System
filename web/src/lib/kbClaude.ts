// Knowledge Bank documents read by Claude (Admin > Document reader set to Claude): a Product Summary, rate sheet or
// premium financing document, turned into the same reading the rules give (kbExtract.ts, kbFinancing.ts), so saving,
// search and the record page work the same. PDFs are sent as they are; Excel and CSV files as their text.
import { readFile, residencyOf, isNegative, type ReadDoc, type RatesResult, type SummaryResult } from './kbExtract'
import type { FinancingResult, FinRate } from './kbFinancing'
import type { ProductRecord, Rate } from './kbAdmin'
import { FINANCING, TERM, planLabel } from './families'
import { claudeRead, type ClaudeTask } from './reader'
import { pdfTextForClaude } from './readerFirst'
import { fmtNum, plain } from './num'

interface Fact { key: string; value: string; page: number | null }
interface ClaudeSummary {
  name: string | null; insurer: string | null; plan_type: string | null; currencies: string[]
  entry_age_min: number | null; entry_age_max: number | null; residency: string[]
  sa_min: number | null; sa_max: number | null; dpi: boolean; offshore: boolean; facts: Fact[]; notes: string[]
}
interface ClaudeRates {
  per_sum_assured: number | null; frequency: string
  rates: { age: number; gender: 'Male' | 'Female'; smoker: boolean; rate: number; ci_rate: number | null }[]
  notes: string[]
}
interface ClaudeFinancing {
  name: string | null; provider: string | null; currencies: string[]; facts: Fact[]
  fin_rates: { currency: string; tenor_months: number; rate: number; as_of: string | null; kind: 'cof' | 'drawdown' }[]
  notes: string[]
}

/** The document for Claude: a PDF's text as the reader read it (`read`, when every page has its own text: about a
 *  third of the cost, see reader.pdfTextForClaude), else the PDF as is; a spreadsheet as its rows of text. */
async function payload(data: ArrayBuffer, name: string, read?: ReadDoc) {
  if (/\.pdf$/i.test(name)) {
    const text = read?.kind === 'pdf' ? pdfTextForClaude(read.pages, { ocrPages: read.ocrPages }) : null
    return text ? { text, pdfText: true } : { pdf: data }
  }
  const doc = await readFile(data, name)
  return { text: doc.pages.map((p) => `Sheet ${plain(p.page)}\n` + p.lines.map((l) => l.text).join('\n')).join('\n\n') }
}
const ask = async <T>(task: ClaudeTask, data: ArrayBuffer, name: string, read?: ReadDoc) => (await claudeRead<T>(task, await payload(data, name, read), name)).result
const factsOf = (list: Fact[], isPdf: boolean) => {
  const out: Record<string, { v: string; page: number }> = {}
  for (const f of list ?? []) if (f.value?.trim() && !out[f.key]) out[f.key] = { v: f.value.trim().slice(0, 600), page: isPdf && f.page ? f.page : 1 }
  return out
}

export async function claudeSummary(data: ArrayBuffer, name: string, read?: ReadDoc): Promise<SummaryResult & { learned: string[] }> {
  const a = await ask<ClaudeSummary>('kb_summary', data, name, read)
  const isPdf = /\.pdf$/i.test(name)
  const record: Partial<ProductRecord> = {}
  const filled: string[] = []
  if (a.name?.trim()) { record.name = a.name.trim(); filled.push('product name') }
  if (a.insurer?.trim()) { record.insurer = a.insurer.trim(); filled.push('insurer') }
  if (a.entry_age_min != null && a.entry_age_max != null && a.entry_age_min < a.entry_age_max) {
    record.entry_age_min = a.entry_age_min; record.entry_age_max = a.entry_age_max; filled.push('entry age')
  }
  if (a.sa_min != null) { record.sa_min = a.sa_min; filled.push('minimum sum assured') }
  if (a.sa_max != null && (a.sa_min == null || a.sa_max > a.sa_min)) { record.sa_max = a.sa_max; filled.push('maximum sum assured') }
  if (a.currencies?.length) { record.currencies = [...new Set(a.currencies)]; filled.push('policy currencies') }
  const res = [...new Set((a.residency ?? []).flatMap((r) => residencyOf(r)))]
  if (res.length) { record.residency = res; filled.push('who can apply') }
  if (a.dpi) { record.dpi = true; filled.push('Direct Purchase Insurance') }
  if (a.offshore) { record.jurisdiction = 'Offshore'; filled.push('offshore') }
  const facts = factsOf(a.facts, isPdf)
  const yes = (k: string) => !!facts[k] && !isNegative(facts[k].v)
  if (facts.tpd) record.has_tpd = yes('tpd')
  if (facts.ci || facts.eci) record.has_ci = yes('ci') || yes('eci')
  const n = Object.keys(facts).length
  if (n) filled.push(`${fmtNum(n)} fact${n === 1 ? '' : 's'}`)
  const planType = a.plan_type ?? ''
  const notes = (a.notes ?? []).slice(0, 5)
  if (planType) filled.push(`plan type (${planLabel(planType)})`)
  else notes.push('The document does not say what kind of plan it is. Choose the plan type.')
  return { record, facts, filled, notes, kind: planType && planType !== TERM ? planLabel(planType) : '', planType, learned: [] }
}

const PER_YEAR: Record<string, number> = { annual: 1, 'semi-annual': 2, quarterly: 4, monthly: 12 }

export async function claudeRates(data: ArrayBuffer, name: string, read?: ReadDoc): Promise<RatesResult> {
  const a = await ask<ClaudeRates>('kb_rates', data, name, read)
  const notes = (a.notes ?? []).slice(0, 5)
  const per = a.per_sum_assured && a.per_sum_assured > 0 ? a.per_sum_assured : 1000
  if (!a.per_sum_assured) notes.push('The sheet does not say per how much cover its rates are, so they were read as per 1,000 of sum assured. Check this.')
  else if (per !== 1000) notes.push(`The sheet's rates are per ${fmtNum(per)} of sum assured; they were converted to per 1,000.`)
  const times = PER_YEAR[a.frequency] ?? 1
  if (times > 1) notes.push(`The sheet's rates are ${a.frequency}; they were converted to yearly rates (x ${plain(times)}).`)
  const f = (1000 / per) * times
  const round = (x: number) => Math.round(x * f * 10000) / 10000
  const seen = new Set<string>()
  const rates: Rate[] = []
  for (const r of a.rates ?? []) {
    if (!(r.age >= 0 && r.age <= 100) || !(r.rate > 0)) continue
    const k = [r.age, r.gender, r.smoker].join("|")
    if (seen.has(k)) continue
    seen.add(k)
    rates.push({ age: r.age, gender: r.gender, smoker: r.smoker, rate: round(r.rate), ci_rate: r.ci_rate && r.ci_rate > 0 ? round(r.ci_rate) : null })
  }
  return { rates, notes, error: rates.length ? '' : `No premium rates could be read from ${name}. Type them on the product record.` }
}

export async function claudeFinancing(data: ArrayBuffer, name: string, read?: ReadDoc): Promise<FinancingResult> {
  const a = await ask<ClaudeFinancing>('kb_financing', data, name, read)
  const isPdf = /\.pdf$/i.test(name)
  const record: Partial<ProductRecord> = { product_type: FINANCING }
  const filled: string[] = []
  const notes = (a.notes ?? []).slice(0, 5)
  if (a.provider?.trim()) { record.insurer = a.provider.trim(); filled.push('lender (bank)') }
  if (a.name?.trim()) record.name = a.name.trim()
  else if (record.insurer) { record.name = `${record.insurer} Premium Financing`; notes.push(`The document has no product name, so the record is named "${record.name}" after the bank. Change it if the bank calls it something else.`) }
  if (record.name) filled.push('product name')
  if (a.currencies?.length) { record.currencies = [...new Set(a.currencies)]; filled.push('loan currencies') }
  const facts = factsOf(a.facts, isPdf)
  const n = Object.keys(facts).length
  if (n) filled.push(`${fmtNum(n)} fact${n === 1 ? '' : 's'}`)
  const finRates: FinRate[] = (a.fin_rates ?? []).filter((r) => r.rate > 0 && r.tenor_months > 0 && /^[A-Z]{3}$/.test(r.currency))
    .map((r) => ({ currency: r.currency, tenor_months: r.tenor_months, rate: r.rate, as_of: /^\d{4}-\d{2}-\d{2}$/.test(r.as_of ?? '') ? r.as_of : null, kind: r.kind }))
  if (finRates.length) filled.push(`${fmtNum(finRates.length)} rates`)
  // A monthly cost-of-funds sheet (rates, few facts) goes on the record as the rate sheet; anything else as the factsheet.
  const source: FinancingResult['source'] = finRates.length && n <= 4 ? '_cof' : '_ps'
  return { record, facts, filled, notes, kind: '', planType: FINANCING, finRates, source }
}

