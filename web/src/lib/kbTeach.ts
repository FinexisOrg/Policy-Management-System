// "Teach the reader" for the Knowledge Bank (Kumar, 3 Dec 2026): when ops or BSD fill in or correct a product record
// that was read from a Product Summary and save it, the reader remembers WHERE each of those values sits in that
// document: the label words beside it ("Eligibility (age next birthday): 18 to 65") or the heading above it. Only label
// words and positions are kept, never a value. The next Product Summary from that insurer is read with those places
// first, and what they give is tagged "Learned".
//
// The places go in the same store as the PI reader's (insurer_label_rules, piTeach.ts), so both readers use what
// either has learned (Kumar, 3 Dec 2026): the product name, the insurer, the policy term and the premium term are the
// same thing on a PI and on a Product Summary. A place learned on a PI is used here, and the other way round
// (piTeach.forPi).
//
// Safety, as in the PI reader: a place is kept only when, read back on the document it was learned from, it gives
// exactly what the person typed; when two places disagree on a new document, the value stays blank. Learned values
// fill blanks; they replace the reader's own value only where someone corrected the reader at that place before.
import { amounts, currenciesIn, residencyOf, summaryLines, summaryPages, type ReadDoc, type SummaryResult } from './kbExtract.ts'
import { insurerKey, labelKey, nameText, names, NOT_READ, pickInsurer, type LearnedRule } from './piTeach.ts'
import { TERM, planLabel } from './families.ts'
import type { Line, Page } from './piExtract.ts'
import { fmtNum, plain } from './num.ts'

type Kind = 'words' | 'text' | 'age' | 'sa' | 'currency' | 'residency'
/** The Knowledge Bank fields a place can be learned for. Facts are kb_<fact key> (kb_coverTo, kb_freelook ...). */
const RECORD_FIELDS: Record<string, { kind: Kind; label: string }> = {
  policy_name: { kind: 'words', label: 'Product name' },
  insurer: { kind: 'words', label: 'Insurer' },
  kb_age: { kind: 'age', label: 'Entry ages' },
  kb_sa: { kind: 'sa', label: 'Sum assured limits' },
  kb_currency: { kind: 'currency', label: 'Policy currencies' },
  kb_residency: { kind: 'residency', label: 'Who can apply' },
}
const kindOf = (field: string): Kind | null => RECORD_FIELDS[field]?.kind ?? (/^kb_[A-Za-z]{2,30}$/.test(field) ? 'text' : null)
export const isKbField = (field: string) => !!kindOf(field)
/** A plain name for a field, for the screens ("Entry ages", or the fact's own name from `facts`). */
export const kbFieldLabel = (field: string, facts: Record<string, string> = {}) =>
  RECORD_FIELDS[field]?.label ?? (field === 'kb_planType' ? 'Plan type' : field.startsWith('kb_') ? facts[field.slice(3)] ?? field.slice(3) : field)

/** PI fields that mean the same as a Knowledge Bank field: places learned on PIs are read on Product Summaries too. */
const FROM_PI: Record<string, string> = { policy_name: 'policy_name', insurer: 'insurer', policy_term: 'kb_coverTo', cover_age: 'kb_coverTo', premium_term: 'kb_premTerm' }

/** What a product record holds, as the reader and the record page give it. */
export interface KbValues {
  name?: string; insurer?: string
  entry_age_min?: number | string | null; entry_age_max?: number | string | null
  sa_min?: number | string | null; sa_max?: number | string | null
  currencies?: string[]; residency?: string[]
  facts: Record<string, string>
}

/** "19-60", "100000-": a from-to key in plain digits ('' for a missing end). */
const pair = (a: number | null, b: number | null) => [a == null ? '' : String(a), b == null ? '' : String(b)].join('-')
const has = (v: unknown) => v != null && String(v).trim() !== ''
/** Each learnable field's value as one comparable string ('' = blank). */
export function fieldValues(v: KbValues): Record<string, string> {
  const out: Record<string, string> = {}
  if (has(v.name)) out.policy_name = String(v.name).trim()
  if (has(v.insurer)) out.insurer = String(v.insurer).trim()
  // Internal keys ("19-60", "100000-"), never shown: plain digits.
  if (has(v.entry_age_min) && has(v.entry_age_max)) out.kb_age = pair(Number(v.entry_age_min), Number(v.entry_age_max))
  if (has(v.sa_min) || has(v.sa_max)) out.kb_sa = pair(has(v.sa_min) ? Number(v.sa_min) : null, has(v.sa_max) ? Number(v.sa_max) : null)
  if (v.currencies?.length) out.kb_currency = [...v.currencies].sort().join(',')
  if (v.residency?.length) out.kb_residency = [...v.residency].sort().join(',')
  for (const [k, t] of Object.entries(v.facts)) if (!k.startsWith('_') && has(t)) out[`kb_${k}`] = String(t).trim()
  return out
}
export const summaryValues = (s: SummaryResult): KbValues => ({ ...s.record, facts: Object.fromEntries(Object.entries(s.facts).map(([k, f]) => [k, f.v])) })

/** The value a piece of the document gives for a field, as fieldValues writes it; '' when it gives none. */
function parse(field: string, text: string): string {
  const t = text.replace(/\s+/g, ' ').replace(/^[\s:–\-=]+/, '').trim()
  if (!t) return ''
  switch (kindOf(field)) {
    case 'words': {
      const w = (field === 'insurer' ? t.replace(/(?:[\s,]*(?:pte\.?|ltd\.?|limited|berhad|\(.*?\)))+\s*$/i, '') : t).replace(/[\s,;:.]+$/, '').trim()
      return (w.match(/[A-Za-z]/g) ?? []).length >= 2 && w.length <= 80 ? w : ''
    }
    case 'text': return t.length > 240 ? t.slice(0, 240).replace(/\s+\S*$/, '') + '…' : t
    case 'age': {
      const s = t.replace(/\([^)]*\)/g, ' ')
      const m = s.match(/\b(\d{1,3})\s*(?:years?\s*)?(?:-|–|—|to|and)\s*(?:age\s*)?(\d{1,3})\b/i)
      const n = m ? [+m[1], +m[2]] : [...s.matchAll(/\b(\d{1,3})\b/g)].map((x) => +x[1])
      return n.length === 2 && n[0] < n[1] && n[1] <= 100 ? pair(n[0], n[1]) : ''
    }
    case 'sa': {
      const a = amounts(t)
      if (!a.length) return ''
      return a.length === 1 ? (/\bmax/i.test(t) && !/\bmin/i.test(t) ? pair(null, a[0]) : pair(a[0], null)) : a[a.length - 1] > a[0] ? pair(a[0], a[a.length - 1]) : ''
    }
    // Named as a currency ("SGD", "US dollars"), not only an amount's sign ("S$100,000" is a sum, not the currency).
    case 'currency': return /\b(?:SGD|USD|AUD|GBP|EUR|HKD)\b|dollars?\b|euros?\b|sterling/i.test(t) ? currenciesIn(t).sort().join(',') : ''
    case 'residency': return residencyOf(t).sort().join(',')
  }
  return ''
}
const norm = (s: string) => s.toLowerCase().replace(/[‘’`]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').replace(/[\s.…;:,]+$/, '').trim()
/** Whether a value read at a place is what the person typed. Text facts: the same words, or one starts the other
 *  (the person may have typed only the first sentence). */
function same(field: string, got: string, want: string): boolean {
  if (!got || !want) return false
  if (kindOf(field) !== 'text') return kindOf(field) === 'words' ? norm(got) === norm(want) : got === want
  const a = norm(got), b = norm(want)
  return a === b || (b.length >= 15 && a.startsWith(b.slice(0, 80))) || (a.length >= 15 && b.startsWith(a))
}

// ---------- Places in a document ----------

const pieces = (l: Line) => l.text.split(/\s{2,}/).map((x) => x.trim()).filter(Boolean)
const hasLetters = (s: string) => (s.match(/[A-Za-z]/g) ?? []).length >= 3
const numberish = (s: string) => /^[\s\d,.$%()\-–/:]*$/.test(s)
/** A label never carries a value or anything personal (as the database checks too). */
function safeLabel(label: string): boolean {
  const w = label.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').trim().split(/\s+/)
  return hasLetters(label) && label.length <= 45 && w.length <= 6 && !/[$€£@;•]|\brm\b|\d,\d{3}|\d\.\d|\d{3,}|https?:|www\./i.test(label) &&
    !/\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/.test(label) && !/^(?:we|you|your|the|a|an|this|it|if)$/.test(w[0])
}
const cleanL = (s: string) => s.replace(/\s*[:?]\s*$/, '').replace(/\s+/g, ' ').trim()

/** The lines a place is looked for in: the reader's own view of the document (columns apart, label rows split). */
const linesOf = (doc: ReadDoc): Line[] => summaryLines(summaryPages(doc))

/** The text under a heading line: the next lines, up to a sentence's end (text facts) or one line (other values). */
function under(lines: Line[], k: number, kind: Kind): string {
  let v = ''
  for (let j = k + 1; j < lines.length && j <= k + (kind === 'text' ? 4 : 1) && lines[j].page === lines[k].page; j++) {
    const t = lines[j].text.trim()
    if (pieces(lines[j]).length > 1 && v) break
    v = v ? `${v} ${t}` : t
    if (/[.!?]["”’)]?$/.test(v) || v.length >= 240) break
  }
  return v
}

/** Values the rule's place gives in the document. */
export function readPlace(doc: ReadDoc, r: Pick<LearnedRule, 'field' | 'how' | 'label' | 'offset'>, lines = linesOf(doc)): { value: string; page: number }[] {
  const kind = kindOf(r.field)
  if (!kind) return []
  const want = labelKey(r.label)
  const out: { value: string; page: number }[] = []
  lines.forEach((l, k) => {
    const ps = pieces(l)
    ps.forEach((p, i) => {
      // "Label: value" in one piece (also a label row split by the reader), for either kind of place.
      const m = p.match(/^([^:]{2,45}):\s*(.+)$/)
      if (m && labelKey(m[1]) === want && (r.how === 'under' || r.offset === 0)) { const v = parse(r.field, m[2]); if (v) out.push({ value: v, page: l.page }); return }
      if (labelKey(p) !== want) return
      if (r.how === 'beside' && r.offset > 0 && ps[i + r.offset]) { const v = parse(r.field, ps[i + r.offset]); if (v) out.push({ value: v, page: l.page }) }
      if (r.how === 'under' && ps.length === 1) { const v = parse(r.field, under(lines, k, kind)); if (v) out.push({ value: v, page: l.page }) }
    })
  })
  return out
}

/** The places in the document that hold `value` for `field`. */
function placesFor(field: string, value: string, lines: Line[]): Pick<LearnedRule, 'field' | 'how' | 'label' | 'offset'>[] {
  const kind = kindOf(field)
  if (!kind) return []
  const out: Pick<LearnedRule, 'field' | 'how' | 'label' | 'offset'>[] = []
  const add = (how: 'beside' | 'under', label: string, offset: number) => {
    label = cleanL(label)
    if (!safeLabel(label) || out.some((o) => o.how === how && labelKey(o.label) === labelKey(label) && o.offset === offset)) return
    out.push({ field, how, label, offset })
  }
  lines.forEach((l, k) => {
    const ps = pieces(l)
    ps.forEach((p, i) => {
      const m = p.match(/^([^:]{2,45}):\s*(.+)$/)
      if (m && same(field, parse(field, m[2]), value)) add('beside', m[1], 0)
      if (i > 0 && same(field, parse(field, p), value)) {
        let j = i - 1
        while (j > 0 && numberish(ps[j])) j--
        if (!numberish(ps[j])) add('beside', ps[j], i - j)
      }
    })
    // A heading alone on its line, with the value under it.
    if (ps.length === 1 && k + 1 < lines.length && lines[k + 1].page === l.page && ps[0].length <= 45 && !/[.!]$/.test(ps[0]) && same(field, parse(field, under(lines, k, kind)), value)) add('under', ps[0], 0)
  })
  return out
}

/**
 * The places to remember from a saved product record: for each value the person filled in or corrected (blank or
 * different from what the reader gave), where it sits in the Product Summary it was read from. A place is kept only
 * when, read back on this document, it gives exactly that value. `read` is what the reader gave for this document.
 */
export function lessonsFrom(doc: ReadDoc, saved: KbValues, read: KbValues, insurer: string, plan: string,
  extra: { planType?: string; factKeys?: string[] } = {}): LearnedRule[] {
  if (!insurer.trim()) return []
  const lines = linesOf(doc)
  const typed = fieldValues(saved), before = fieldValues(read)
  const out: LearnedRule[] = []
  for (const [field, value] of Object.entries(typed)) {
    if (before[field] && same(field, before[field], value)) continue    // the reader had it right already
    const corrects = !!before[field]
    for (const p of placesFor(field, value, lines)) {
      const back = [...new Set(readPlace(doc, p, lines).map((h) => h.value))]
      if (back.length !== 1 || !same(field, back[0], value)) continue
      out.push({ insurer: insurer.trim(), plan: plan.trim(), ...p, factor: 1, cut: '', ...(corrects ? { corrects: true } : {}) })
    }
  }
  // Remembered for the product (Kumar, 10 Dec 2026), so its next Product Summary is not sent to Claude for them: its
  // plan type (many summaries never say "term"), and the key facts its Product Summary does not have.
  if (plan.trim()) {
    const base = { insurer: insurer.trim(), plan: plan.trim(), offset: 0, factor: 1, cut: '' }
    if (extra.planType?.trim()) out.push({ ...base, field: 'kb_planType', how: 'fixed', label: extra.planType.trim() })
    for (const k of extra.factKeys ?? []) if (!saved.facts[k]?.trim()) out.push({ ...base, field: `kb_${k}`, how: 'absent', label: 'absent' })
  }
  return out
}

/** Places learned on PIs, as Knowledge Bank places (only the fields that mean the same); Knowledge Bank places as they are. */
export function forKb(rules: LearnedRule[]): (LearnedRule & { fromPi?: boolean })[] {
  return rules.flatMap((r) => {
    if ((r.how !== 'beside' && r.how !== 'under') || r.factor !== 1) return []
    if (r.field.startsWith('kb_')) return [r]
    const to = FROM_PI[r.field]
    // The product name and insurer are the same field on both; a policy or premium term place from a PI becomes the
    // Product Summary's coverage or premium term.
    return to ? [{ ...r, field: to, ...(to !== r.field ? { fromPi: true } : {}) }] : []
  })
}

/** What the learned places give for a Product Summary, merged into the reader's result. Each field's places must
 *  agree. A place learned on a PI, used alone, counts only on a document of the plan it was learned from. */
export function applyLessons(doc: ReadDoc, s: SummaryResult, all: LearnedRule[]): SummaryResult & { learned: string[]; absent: string[] } {
  const rules = forKb(all)
  // Remembered plan types and facts a product's summary does not have (not read from the text).
  const kept = all.filter((r) => r.field.startsWith('kb_') && NOT_READ.has(r.how))
  if (!rules.length && !kept.length) return { ...s, learned: [], absent: [] }
  const pages: Page[] = doc.pages
  const key = pickInsurer(pages, [...rules, ...kept], s.record.insurer ?? '')
  if (!key) return { ...s, learned: [], absent: [] }
  const mine = rules.filter((r) => insurerKey(r.insurer) === key)
  const lines = linesOf(doc)
  const text = ' ' + insurerKey(lines.map((l) => l.text).join(' ')) + ' '
  const fuzzy = nameText(text)
  const planNamed = (plan: string) => names(fuzzy, plan)
  const now = fieldValues(summaryValues(s))
  const record = { ...s.record }
  const facts = { ...s.facts }
  const learned: string[] = [], conflicts: string[] = [], replaced: string[] = []
  for (const field of [...new Set(mine.map((r) => r.field))]) {
    const places = mine.filter((r) => r.field === field)
    const read = places.map((r) => ({ r, hits: readPlace(doc, r, lines) })).filter((x) => x.hits.length)
    const values = [...new Set(read.flatMap((x) => x.hits.map((h) => h.value)))]
    if (values.length > 1) { conflicts.push(kbFieldLabel(field)); continue }
    if (values.length !== 1) continue
    if (read.length === 1 && read[0].r.fromPi && !planNamed(read[0].r.plan)) continue
    const v = values[0]
    if (now[field] && same(field, now[field], v)) continue
    if (now[field] && !read.some((x) => x.r.corrects)) continue
    if (now[field]) replaced.push(kbFieldLabel(field))
    const page = read[0].hits[0].page
    put(field, v, page)
    learned.push(field)
  }
  function put(field: string, v: string, page: number) {
    if (field === 'policy_name') record.name = v
    else if (field === 'insurer') record.insurer = v
    else if (field === 'kb_age') { const [a, b] = v.split('-').map(Number); record.entry_age_min = a; record.entry_age_max = b }
    else if (field === 'kb_sa') { const [a, b] = v.split('-'); if (a) record.sa_min = Number(a); else delete record.sa_min; if (b) record.sa_max = Number(b); else delete record.sa_max }
    else if (field === 'kb_currency') record.currencies = v.split(',')
    else if (field === 'kb_residency') record.residency = v.split(',')
    else facts[field.slice(3)] = { v, page }
  }
  // The insurer and product name sit in titles and sentences, not beside labels: a summary that names an insurer and
  // a product saved before gets those names as saved. The product's remembered plan type fills a blank plan type.
  const who = [...mine, ...kept].find((r) => insurerKey(r.insurer) === key)?.insurer ?? ''
  const myKept = kept.filter((r) => insurerKey(r.insurer) === key)
  const plans = [...new Set([...mine, ...myKept].map((r) => r.plan).filter((p) => p && planNamed(p)))].sort((a, b) => b.length - a.length)
  if (!record.insurer?.trim() && who && names(fuzzy, who)) { record.insurer = who; learned.push('insurer') }
  if (!record.name?.trim() && plans[0]) { record.name = plans[0]; learned.push('policy_name') }
  let planType = s.planType, kind = s.kind
  const fixed = myKept.find((r) => r.how === 'fixed' && r.field === 'kb_planType' && plans.includes(r.plan))
  if (!planType && fixed) { planType = fixed.label; kind = planType !== TERM ? planLabel(planType) : ''; learned.push('kb_planType') }
  const absent = [...new Set(myKept.filter((r) => r.how === 'absent' && plans.includes(r.plan) && !facts[r.field.slice(3)]?.v?.trim()).map((r) => r.field.slice(3)))]
  const notes = [...s.notes].filter((n) => !(fixed && planType && /what kind of plan|plan type/i.test(n)))
  if (learned.length) notes.push(`${fmtNum(learned.length)} value${learned.length === 1 ? '' : 's'} read from places taught for ${who} (tagged "Learned"). Please check them.`)
  if (replaced.length) notes.push(`Someone corrected these for ${who} before, so the taught place was used instead of the reader's rules: ${replaced.join(', ')}.`)
  if (conflicts.length) notes.push(`Places taught for ${who} gave different values for ${conflicts.join(', ')}, so ${conflicts.length === 1 ? 'it was' : 'they were'} left as the reader read ${conflicts.length === 1 ? 'it' : 'them'}.`)
  const keys = learned.map(recordKey)
  const filled = [...s.filled]
  if (learned.length) filled.push(`${plain(learned.length)} learned`)
  if (facts.tpd && keys.includes('tpd')) record.has_tpd = !/^(?:no|nil|none|not)\b/i.test(facts.tpd.v)
  if ((facts.ci && keys.includes('ci')) || (facts.eci && keys.includes('eci'))) record.has_ci = [facts.ci, facts.eci].some((f) => f && !/^(?:no|nil|none|not)\b/i.test(f.v))
  return { ...s, record, facts, notes, filled, planType, kind, learned: keys, absent }
}

/** The record field or fact key a learned field fills (what the screens tag "Learned"). */
export function recordKey(field: string): string {
  return field === 'policy_name' ? 'name' : field === 'kb_planType' ? 'product_type' : field === 'kb_age' ? 'entry_age' : field === 'kb_sa' ? 'sa' : field === 'kb_currency' ? 'currencies'
    : field === 'kb_residency' ? 'residency' : field.startsWith('kb_') ? field.slice(3) : field
}
