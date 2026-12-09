// "Teach a new insurer": when ops fill in or correct the PI comparison and save it, remember WHERE each value sat in
// that PI (the words beside it, or the column heading above it), per insurer. The next PI from that insurer is read
// with those places first. Only label words and positions are kept, never a value: no client name, date of birth,
// sum or premium is stored. A place is kept only when it finds exactly the value ops gave in the PI it came from.
//
// Reading with learned places follows the general rules' safety rule: when two places disagree, the cell stays blank.

import { FIELDS, type Found, type Line, type Page, type TextItem } from './piExtract.ts'
import { fmtNum, plain } from './num.ts'

/** One remembered place. `how`: 'beside' = the value is `offset` pieces after the label on the same line (0 = in the
 *  label's own piece, after it); 'under' = the value is the first value under the column heading `label`;
 *  'row' = the value is in a year-by-year table under the column heading `label`, on the row given by `row`;
 *  'na' = ops set this field to NA for this plan (no such rider, no cash value, no campaign); `label` is "na".
 *  'absent' = this plan's documents do not show this main value (a PI with no total premium, a Product Summary with no
 *  free-look period): the next one is not counted as unrecognised for missing it; `label` is "absent".
 *  'fixed' = a value the plan always has, not read from a place: the Knowledge Bank plan type (`label` = its key).
 *  'near' = the value follows these words inside a sentence or a long line ("you would pay £8,535.00 in total",
 *           "Coverage expires at age 60", "Sex: Female Smoker Residence: ..."): `label` = up to 5 words before it.
 *  'word' = in this insurer's PIs the word(s) `label` mean `value` for this field ("Wanita" = Female, "Rupiah" = IDR,
 *           "No / Tidak" beside "Smoker" = Non-Smoker); used when a place for the field reads those words.
 *  `factor`: the PI shows the value divided by this (12 = a monthly premium that ops turned into a yearly one).
 *  `cut`: for words, the character the value ends at in its piece ("," in "Client Quote, Male, 40"), or "".
 *  For numbers, how this insurer writes them: "" = 1,234,567.89; "." = 1.234.567,89 (Indonesia, much of Europe);
 *  " " = 1 234 567,89 (French Canada, France). */
export interface LearnedRule {
  insurer: string
  field: string
  how: 'beside' | 'under' | 'row' | 'na' | 'absent' | 'fixed' | 'near' | 'word'
  label: string
  offset: number
  factor: number
  cut: string
  /** The plan (policy name) of the PI it was learned from. A place found only once is trusted only on PIs of that
   *  plan; for another plan of the same insurer, two places must agree. */
  plan: string
  /** For 'row': 'term' = the row of the last policy year (the policy term), 'last' = the table's last row. */
  row?: '' | 'term' | 'last'
  /** Ops corrected the reader's own value here (not just filled a blank): on the next PI of this insurer the learned
   *  value replaces the reader's, as the reader's rules got this field wrong for this insurer before. */
  corrects?: boolean
  /** For 'word': the comparison's own word the PI's words mean (Male, Non-Smoker, Included, NA, a currency code). Never
   *  a client's value. */
  value?: string
  /** A place learned on a Product Summary (Knowledge Bank) used for a number here: the piece must read as an age
   *  ("To age 85") or as years ("20 years"), with one number in it, or it gives nothing. */
  need?: 'age' | 'years'
}

/** Places learned by the Knowledge Bank reader, as PI places (Kumar, 3 Dec 2026: what either reader learns, both use).
 *  The product name and insurer are the same field on both; a Product Summary's coverage term gives the policy term
 *  (when written in years) or the cover age (when written as an age); its premium term gives the premium term (years).
 *  Other Knowledge Bank places mean nothing on a PI and are left out. */
export function forPi(rules: LearnedRule[]): LearnedRule[] {
  return rules.flatMap((r): LearnedRule[] => {
    if (!r.field.startsWith('kb_')) return [r]
    if (r.how !== 'beside' && r.how !== 'under') return []
    if (r.field === 'kb_coverTo') return [{ ...r, field: 'policy_term', need: 'years' }, { ...r, field: 'cover_age', need: 'age' }]
    if (r.field === 'kb_premTerm') return [{ ...r, field: 'premium_term', need: 'years' }]
    return []
  })
}

/** What a 'row' place needs to find its row: the policy term of the PI being read. */
export interface ReadContext { policyTerm?: string }

/** Fields that can be learned: values copied (or worked out by a fixed factor) from one place in the PI. Campaigns
 *  are not, as ops write those in their own words. 'canon' fields are read as the comparison's own words (gender,
 *  smoker status, currency, Included/NA), whatever language or wording the PI uses. */
const KINDS: Record<string, 'number' | 'words' | 'canon'> = {}
for (const f of FIELDS) {
  if (['money', 'sum', 'years', 'age'].includes(f.kind)) KINDS[f.key] = 'number'
  else if (f.kind === 'text' && f.key !== 'campaigns') KINDS[f.key] = 'words'
}
KINDS.gender = 'canon'; KINDS.underwriting_class = 'canon'; KINDS.currency = 'canon'
KINDS.terminal_illness = 'canon'; KINDS.accidental_death = 'canon'
// The date of birth is a date, not words ("15/04/1988").
const DATE = /(?<!\d)(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?!\d)/
const dateOf = (s: string) => { const m = s.match(DATE); return m ? `${m[1].padStart(2, '0')}/${m[2].padStart(2, '0')}/${m[3]}` : '' }
/** How a field's value is read: Terminal Illness and Accidental Death are an amount on some PIs ("250,000"). */
const kindFor = (field: string, value = ''): 'number' | 'words' | 'canon' =>
  (field === 'terminal_illness' || field === 'accidental_death') && /^\d[\d,]*(?:\.\d+)?$/.test(value.trim()) ? 'number' : KINDS[field]
const FACTORS: Record<string, number[]> = { money: [1, 12, 4, 2] }

/** Words that mean each canonical value, in the languages PIs come in (English, Malay, Bahasa Indonesia, French,
 *  Chinese). Longest match first; anything else at a taught place reads as blank unless ops taught the word
 *  ('word' places). */
const WORDS: Record<string, [string, string][]> = {
  // Titles: "Prepared for Mrs Eleanor Price" says Female.
  gender: [['mr', 'Male'], ['mrs', 'Female'], ['ms', 'Female'], ['miss', 'Female'], ['mdm', 'Female'], ['madam', 'Female'], ['male', 'Male'], ['man', 'Male'], ['m', 'Male'], ['homme', 'Male'], ['pria', 'Male'], ['laki laki', 'Male'], ['lelaki', 'Male'], ['男', 'Male'],
    ['female', 'Female'], ['woman', 'Female'], ['f', 'Female'], ['femme', 'Female'], ['wanita', 'Female'], ['perempuan', 'Female'], ['女', 'Female']],
  underwriting_class: [['non smoker', 'Non-Smoker'], ['nonsmoker', 'Non-Smoker'], ['non tobacco', 'Non-Smoker'], ['non tobacco user', 'Non-Smoker'], ['ns', 'Non-Smoker'],
    ['non fumeur', 'Non-Smoker'], ['non fumeuse', 'Non-Smoker'], ['bukan perokok', 'Non-Smoker'], ['tidak merokok', 'Non-Smoker'], ['bukan merokok', 'Non-Smoker'], ['非吸煙', 'Non-Smoker'], ['非吸烟', 'Non-Smoker'],
    ['smoker', 'Smoker'], ['tobacco', 'Smoker'], ['tobacco user', 'Smoker'], ['fumeur', 'Smoker'], ['fumeuse', 'Smoker'], ['perokok', 'Smoker'], ['吸煙', 'Smoker'], ['吸烟', 'Smoker']],
  cover: [['not included', 'NA'], ['not applicable', 'NA'], ['not covered', 'NA'], ['na', 'NA'], ['n a', 'NA'], ['nil', 'NA'], ['none', 'NA'], ['no', 'NA'],
    ['non inclus', 'NA'], ['non incluse', 'NA'], ['tidak termasuk', 'NA'], ['tidak dilindungi', 'NA'], ['tiada', 'NA'], ['不適用', 'NA'], ['不适用', 'NA'], ['不包括', 'NA'],
    ['included', 'Included'], ['include', 'Included'], ['yes', 'Included'], ['covered', 'Included'], ['inclus', 'Included'], ['incluse', 'Included'], ['termasuk', 'Included'], ['dilindungi', 'Included'], ['包括', 'Included'], ['已包括', 'Included']],
  currency: [['sgd', 'SGD'], ['usd', 'USD'], ['hkd', 'HKD'], ['myr', 'MYR'], ['idr', 'IDR'], ['php', 'PHP'], ['cad', 'CAD'], ['aud', 'AUD'], ['gbp', 'GBP'], ['eur', 'EUR'],
    ['bnd', 'BND'], ['aed', 'AED'], ['cny', 'CNY'], ['rmb', 'CNY'], ['jpy', 'JPY'], ['thb', 'THB'], ['nzd', 'NZD'], ['chf', 'CHF'], ['inr', 'INR'], ['vnd', 'VND'],
    ['s$', 'SGD'], ['us$', 'USD'], ['hk$', 'HKD'], ['rm', 'MYR'], ['rp', 'IDR'], ['₱', 'PHP'], ['c$', 'CAD'], ['a$', 'AUD'], ['£', 'GBP'], ['€', 'EUR'], ['b$', 'BND'],
    ['singapore dollar', 'SGD'], ['singapore dollars', 'SGD'], ['us dollar', 'USD'], ['us dollars', 'USD'], ['hong kong dollar', 'HKD'], ['hong kong dollars', 'HKD'], ['ringgit', 'MYR'], ['ringgit malaysia', 'MYR'],
    ['rupiah', 'IDR'], ['philippine peso', 'PHP'], ['pesos', 'PHP'], ['canadian dollar', 'CAD'], ['canadian dollars', 'CAD'], ['dollars canadiens', 'CAD'], ['dollar canadien', 'CAD'],
    ['australian dollar', 'AUD'], ['australian dollars', 'AUD'], ['pound sterling', 'GBP'], ['pounds sterling', 'GBP'], ['sterling', 'GBP'], ['brunei dollar', 'BND'], ['brunei dollars', 'BND'],
    ['dirham', 'AED'], ['dirhams', 'AED'], ['港元', 'HKD'], ['港幣', 'HKD'], ['美元', 'USD'], ['新元', 'SGD']],
}
const CANON_FIELDS = ['gender', 'underwriting_class', 'currency', 'terminal_illness']
const wordsOf = (field: string) => WORDS[field === 'terminal_illness' || field === 'accidental_death' ? 'cover' : field] ?? []
/** A piece's words, for matching against WORDS: lower case, punctuation and hyphens as spaces; CJK characters apart. */
const tokens = (s: string) => s.toLowerCase().replace(/\(.*?\)/g, (m) => /[a-z]{3}/.test(m) ? ' ' + m.slice(1, -1) + ' ' : ' ').replace(/([㐀-鿿]+)/g, ' $1 ')
  .replace(/(s\$|us\$|hk\$|c\$|a\$|b\$|[£€₱])/g, ' $1 ').replace(/[^a-z0-9㐀-鿿$£€₱]+/g, ' ').trim().split(/\s+/).filter(Boolean)
/**
 * The comparison's own word for a piece read at a place of a 'canon' field ("" when it does not say one thing).
 * `taught`: words ops taught for this insurer ('word' places: the PI's words -> value). Every recognised word in the
 * piece must mean the same value ("Male 男" = Male; "Female Smoker" read for gender = Female); a piece that says
 * two things ("Male / Female") or nothing known reads as blank.
 */
export function canonOf(field: string, piece: string, taught: { label: string; value: string }[] = []): string {
  const s = piece.replace(/\s+/g, ' ').trim()
  if (!s || s.length > 120) return ''
  const t = taught.find((w) => normWordKey(w.label) === normWordKey(s))
  if (t) return t.value
  const list: [string, string][] = [...taught.map((w): [string, string] => [tokens(w.label).join(' '), w.value]), ...wordsOf(field)]
  const tk = tokens(s)
  const got = new Set<string>()
  // Only the canonical words of this field are read: other fields' words beside it (smoker status after gender) are
  // passed over, as are words in a language the lists do not know.
  for (let i = 0; i < tk.length;) {
    let hit = 0
    for (let n = Math.min(4, tk.length - i); n >= 1 && !hit; n--) {
      const phrase = tk.slice(i, i + n).join(' ')
      const m = list.find(([w]) => w === phrase)
      // A bare one-letter "m"/"f" counts only when it is the whole piece ("Sex: M").
      if (m && !(phrase.length === 1 && tk.length > 1)) { got.add(m[1]); hit = n }
    }
    i += hit || 1
  }
  return got.size === 1 ? [...got][0] : ''
}
const normWordKey = (s: string) => tokens(s).join(' ')
/** The currencies a document names anywhere (codes, signs such as S$ or £, names such as "Rupiah"); not a bare "$". */
export function currenciesNamed(text: string): Set<string> {
  const tk = tokens(text), list = WORDS.currency, out = new Set<string>()
  for (let i = 0; i < tk.length; i++) for (let n = 3; n >= 1; n--) {
    const m = list.find(([w]) => w === tk.slice(i, i + n).join(' '))
    if (m) { out.add(m[1]); break }
  }
  return out
}

export const normLabel = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').replace(/\s*:\s*$/, '').trim()
/** A label without a bracketed currency sign ("Paid To-Date ($)" -> "paid to-date"): labels never keep "$". */
export const cleanLabel = (s: string) => normLabel(s).replace(/\(\s*(?:[a-z]{0,2}\$|sgd|usd|myr|rm|cad)\s*\)/g, ' ').replace(/\s+/g, ' ').replace(/\s*:\s*$/, '').trim()
/** A label as compared when reading: OCR often reads "II" as "Il" or "l1", "O" as "0", and drops or adds brackets
 *  and dots, so those are made the same on both sides. */
export const labelKey = (s: string) => cleanLabel(plainLetters(s)).replace(/[\u3400-\u9fff]+/g, ' ').replace(/[()[\]{}.,:;'"`’]/g, '').replace(/[il1|!]/g, 'i').replace(/0/g, 'o').replace(/\s+/g, ' ').trim()
/** The part of `piece` after a label written as `label` (OCR-tolerant), or null when the piece does not start with it. */
function afterLabel(piece: string, label: string): string | null {
  const lower = piece.toLowerCase().replace(/\s+/g, ' ')
  if (lower.startsWith(label)) return piece.slice(lower.indexOf(label) + label.length)
  const want = labelKey(label)
  if (!want || !labelKey(piece).startsWith(want)) return null
  for (let k = 1; k <= piece.length; k++) if (labelKey(piece.slice(0, k)) === want && !/[a-z0-9]/i.test(piece[k] ?? '')) return piece.slice(k)
  return null
}
/** Leading ":" or "-" that some layouts put in a piece of their own or before the value (": Mr VIP"). */
const stripLead = (s: string) => s.replace(/^\s*[:–.,|-]\s*/, '')
const isPunct = (s: string) => /^[\s:–\-.]*$/.test(s)
const normWords = (s: string) => s.replace(/\s+/g, ' ').replace(/\s+([,.])/g, '$1').trim()
/** Letters without accents: OCR reads "Boréale" as "Boreale". */
export const plainLetters = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
export const insurerKey = (s: string) => plainLetters(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
/** insurerKey, OCR-tolerant: "Term (Il)" and "Term (II)" give the same key. */
const fuzzyKey = (s: string) => insurerKey(s).replace(/[il1]/g, 'i').replace(/0/g, 'o')
/** Fields ops may set to NA for a plan, and that are remembered as such. */
export const NA_FIELDS = ['accidental_death', 'tpd_sa', 'tpd_premium', 'ci_sa', 'ci_premium', 'cash_value', 'campaigns']
/** The main values of a PI (readerFirst: a PI counts as recognised when at least 4 are read). */
export const MAIN_PI = ['insurer', 'policy_name', 'death_sa', 'policy_term', 'premium_term', 'annual_premium', 'total_premium']
/** Kinds of place that are not read from the document's text. */
export const NOT_READ = new Set(['absent', 'fixed', 'word'])
/** A name as compared ignoring spaces too ("RBC YourTerm" and "RBC Your Term"), for names of at least 6 letters. */
const squash = (s: string) => fuzzyKey(s).replace(/ /g, '')
/** A document's text as `names` looks in it. */
export const nameText = (s: string) => ' ' + fuzzyKey(s) + ' '
/** Whether the document's text (from nameText) names this plan or insurer. */
export function names(text: string, name: string): boolean {
  const k = fuzzyKey(name)
  if (k.length < 3) return false
  if (text.includes(` ${k} `)) return true
  const q = squash(name)
  return q.length >= 6 && text.replace(/ /g, '').includes(q)
}

/** How numbers are written: "" = 1,234,567.89; "." = 1.234.567,89; " " = 1 234 567,89. */
export type NumStyle = '' | '.' | ' '
const STYLES: NumStyle[] = ['', '.', ' ']
const SIGN = String.raw`(?:S\$|US\$|C\$|A\$|HK\$|B\$|RM|Rp\.?|SGD|USD|MYR|CAD|HKD|IDR|PHP|GBP|AUD|BND|AED|EUR|[£€₱$])?`
const BODY: Record<NumStyle, string> = {
  '': String.raw`(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)(?![\d,]|\.\d)`,
  // OCR often reads the space in "500 000 $" as a dot, so a space style also takes dots (and the other way round).
  '.': String.raw`(\d{1,3}(?:[.   ]\d{3})+(?:,\d{1,2})?|\d+(?:,\d{1,2})?)(?![\d.]|,\d|[   ]\d{3}(?!\d))`,
  ' ': String.raw`(\d{1,3}(?:[.   ]\d{3})+(?:,\d{1,2})?|\d+(?:,\d{1,2})?)(?![\d.]|,\d|[   ]\d{3}(?!\d))`,
}
const NUM_IN: Record<NumStyle, RegExp> = Object.fromEntries(STYLES.map((s) => [s, new RegExp(String.raw`(?:^|[\s($:])${SIGN}\s?` + BODY[s], 'gi')])) as Record<NumStyle, RegExp>
/** A number at the start of a piece of text (after ":", "(", a currency sign), in that style. */
const NUM_AT: Record<NumStyle, RegExp> = Object.fromEntries(STYLES.map((s) => [s, new RegExp(String.raw`^[\s:(–-]*${SIGN}\s?` + BODY[s], 'i')])) as Record<NumStyle, RegExp>
const toNumber = (s: string, style: NumStyle) => Number(style === '' ? s.replace(/,/g, '') : s.replace(/[.\s  ]/g, '').replace(',', '.'))
const styleOf = (cut: string): NumStyle => (cut === '.' || cut === ' ' ? cut : '')
/** Every number in a piece of text, written in the given style. */
function numbersIn(s: string, style: NumStyle = ''): number[] {
  return [...(' ' + s).matchAll(NUM_IN[style])].map((m) => toNumber(m[1], style))
}
const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.006, Math.abs(b) * 0.0001)
const hasLetters = (s: string) => (s.match(/[A-Za-z]/g) ?? []).length >= 3
const isNumberish = (s: string) => /^[\s\d,.$%()\-–/:  ]*(?:S\$|US\$|HK\$|RM|Rp\.?|SGD|MYR|USD|HKD|IDR|CAD|GBP|PHP|AUD|BND|AED|[£€₱])?[\s\d,.$%()\-–/:  ]*$/i.test(s)

/** How a field's value is written in the comparison. */
function format(field: string, n: number): string {
  const kind = FIELDS.find((f) => f.key === field)?.kind
  if (kind === 'money') return n.toFixed(2)
  if (kind === 'years' || kind === 'age') return String(Math.round(n))
  return Number.isInteger(n) ? String(n) : n.toFixed(2)
}

const parts = (l: Line) => l.text.split(/\s{2,}/)
const overlapX = (a: TextItem, b: TextItem) => a.x <= b.x + b.w + 6 && b.x <= a.x + a.w + 6

/** A label is not kept when it carries anything about the client (their name, date of birth) or looks like a contact
 *  detail, so nothing personal is ever stored. */
function safeLabel(label: string, personal: string[], colon = false): boolean {
  const l = label.toLowerCase()
  if (!hasLetters(label) || label.length > 60) return false
  if (/@|www\.|https?:|\+?\d[\d\s-]{7,}\d|\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/.test(label)) return false
  // No amounts in a label ("Monthly payment: $31.00"): a label must never carry a value.
  if (/[$€£]|\bRM\b|\d,\d{3}|\d\.\d|\d{3,}/i.test(label)) return false
  // A label looks like a label: a few words, not a piece of a sentence ("as an illustration, for").
  const w = l.replace(/[^a-z0-9 ]+/g, ' ').trim().split(/\s+/)
  if (w.length > 6 || label.length > 45 || /[;•]|\($/.test(label)) return false
  // "Specially prepared for  :  Mr VIP": a label may end in "for" when the PI puts a ":" after it.
  if (!colon && /^(?:for|of|the|to|in|within|is|are|at|by|and|or|a|an|with|from|on|we|you|your|shall|pay|will|be)$/.test(w[w.length - 1])) return false
  return !personal.some((p) => p.trim().length >= 2 && l.includes(p.toLowerCase().trim()))
}

// ---------- Reading with remembered places ----------

interface Hit { value: string; page: number; line: string }

/** The numbers in the column under heading `h`, top to bottom: the rows of a year-by-year table. Pieces with no
 *  letters ("($)") are passed over; the column ends at words or at a wide gap (another table or page part). */
function columnBelow(items: TextItem[], h: TextItem, style: NumStyle = ''): TextItem[] {
  const below = items.filter((i) => i !== h && i.y < h.y - 2 && overlapX(i, h)).sort((a, b) => b.y - a.y)
  const out: TextItem[] = []
  let lastY = h.y
  for (const b of below) {
    if (lastY - b.y > 80) break
    if (hasLetters(b.str) && !/^\s*age\s+\d/i.test(b.str)) { if (out.length) break; else continue }
    lastY = b.y
    if (numbersIn(b.str, style).length === 1 && isNumberish(b.str)) out.push(b)
  }
  return out
}
/** The policy year that starts the row of `cell` ("5/49", or "5" in a column of its own); null when none. */
function rowYear(items: TextItem[], cell: TextItem): number | null {
  const first = items.filter((i) => Math.abs(i.y - cell.y) < 3).sort((a, b) => a.x - b.x)[0]
  const m = first?.str.trim().match(/^(\d{1,3})(?:\s*\/\s*\d{1,3})?(?:\s|$)/)
  return m && first !== cell ? +m[1] : null
}

/** Words ops taught for this insurer ('word' places), for a field. */
type Taught = { label: string; value: string }[]
/** A 'near' label as a pattern: its words in order, any spaces between, not inside another word. */
const nearPattern = (label: string) => new RegExp('(?:^|[^\\p{L}\\p{N}])' + label.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'giu')
/** Where words after a 'near' label stop: another "Label:", the end of a sentence, a column gap. */
const STOP = /\s(?=[\p{L}][\p{L}' /]{0,24}:)|[.;](?=\s|$)|\s{2,}|[|•]/u
/** The value after a 'near' label in the rest of the line. */
function nearValue(rest: string, field: string, r: LearnedRule, taught: Taught): string {
  const kind = kindOf(field, r)
  if (kind === 'number') {
    const style = styleOf(r.cut)
    const m = rest.match(NUM_AT[style])
    if (!m || /^[\p{L}]/u.test(rest.slice(m[0].length))) return ''
    return format(field, toNumber(m[1], style) * r.factor)
  }
  const head = rest.replace(/^[\s:–-]+/, '')
  const cut = head.split(STOP)[0] ?? ''
  if (kind === 'canon') return canonOf(field, cut.slice(0, 80), taught)
  const v = cut.replace(/^[(]|[,(].*$/g, '').replace(/[\s,;:]+$/, '').trim()
  return v && hasLetters(v) && v.length <= 40 && v.split(/\s+/).length <= 5 ? v : ''
}
/** How a rule's field is read: a number when the rule is a number's (a Terminal Illness amount), else its kind. */
const kindOf = (field: string, r?: LearnedRule): 'number' | 'words' | 'canon' =>
  (field === 'terminal_illness' || field === 'accidental_death') && r && r.factor !== 1 ? 'number'
    : (field === 'terminal_illness' || field === 'accidental_death') && r?.cut === '#' ? 'number' : KINDS[field]

function readRule(pages: Page[], r: LearnedRule, ctx: ReadContext = {}, taught: Taught = []): Hit[] {
  const kind = kindOf(r.field, r)
  const out: Hit[] = []
  // NA needs no place in the PI; it holds only on the same plan (readLearned checks the plan is named in the PI).
  if (r.how === 'na') return [{ value: 'NA', page: 0, line: `Ops set this to NA for ${r.plan || 'this plan'} before` }]
  if (NOT_READ.has(r.how)) return out
  const style = kind === 'number' ? styleOf(r.cut) : ''
  if (r.how === 'beside') {
    for (const p of pages) for (const l of p.lines) {
      const ps = parts(l)
      for (let i = 0; i < ps.length; i++) {
        let piece: string | undefined
        if (r.offset === 0) {
          const rest = afterLabel(ps[i], r.label)
          if (rest === null || !rest.trim()) continue
          piece = rest.replace(/^\s*:?\s*/, '')
        } else {
          if (labelKey(ps[i]) !== labelKey(r.label)) continue
          piece = ps[i + r.offset]
        }
        if (!piece) continue
        const v = valueFrom(piece, kind, r, taught)
        if (v) out.push({ value: v, page: l.page, line: l.text })
      }
    }
  } else if (r.how === 'near') {
    const re = nearPattern(r.label)
    for (const p of pages) for (const l of p.lines) {
      for (const m of l.text.matchAll(re)) {
        const v = nearValue(l.text.slice(m.index! + m[0].length), r.field, r, taught)
        if (v) out.push({ value: v, page: l.page, line: l.text })
      }
    }
  } else if (r.how === 'row') {
    for (const p of pages) {
      const items = p.items.filter((i) => i.str.trim())
      for (const h of items.filter((i) => labelKey(i.str) === labelKey(r.label))) {
        const cells = columnBelow(items, h, style)
        let cell: TextItem | undefined
        if (r.row === 'last') cell = cells[cells.length - 1]
        else if (r.row === 'term' && ctx.policyTerm && /^\d+$/.test(ctx.policyTerm)) cell = cells.find((c) => rowYear(items, c) === +ctx.policyTerm!)
        if (!cell) continue
        const v = valueFrom(cell.str, kind, r, taught)
        if (v) out.push({ value: v, page: p.page, line: `${h.str.trim()} … ${r.row === 'last' ? 'last row' : `policy year ${ctx.policyTerm}`}: ${cell.str.trim()}` })
      }
    }
  } else {
    for (const p of pages) {
      const items = p.items.filter((i) => i.str.trim())
      for (const h of items.filter((i) => labelKey(i.str) === labelKey(r.label))) {
        const below = items.filter((i) => i !== h && i.y < h.y - 2 && i.y > h.y - 60 && overlapX(i, h)).sort((a, b) => b.y - a.y)
        for (const b of below.slice(0, 2)) {
          const v = valueFrom(b.str, kind, r, taught)
          if (v) { out.push({ value: v, page: p.page, line: `${h.str.trim()} … ${b.str.trim()}` }); break }
          if (/\d/.test(b.str)) break
        }
      }
    }
  }
  return out
}

function valueFrom(piece: string, kind: 'number' | 'words' | 'canon', r: LearnedRule, taught: Taught = []): string {
  if (kind === 'number') {
    const style = styleOf(r.cut)
    if (r.need && (numbersIn(piece).length !== 1 || (r.need === 'age' ? !/\bage\b/i.test(piece) : !/\byears?\b/i.test(piece) || /\bage\b/i.test(piece)))) return ''
    const n = numbersIn(piece, style)[0]
    return n === undefined ? '' : format(r.field, n * r.factor)
  }
  let v = stripLead(piece).trim()
  if (kind === 'canon') {
    // `cut` "," + n: the n-th comma part ("Male, 40, Non-Smoker"); "" = the whole piece.
    if (r.cut && r.cut.startsWith(',')) { const n = Number(r.cut.slice(1)) || 0; v = v.split(/[,/]/)[n] ?? '' }
    return canonOf(r.field, v, taught)
  }
  if (r.field === 'date_of_birth') return dateOf(v)
  if (r.cut) { const at = v.indexOf(r.cut); if (at > 0) v = v.slice(0, at) }
  v = v.replace(/\s+([,.])/g, '$1').replace(/[\s,;:]+$/, '').trim()
  return v && hasLetters(v) && v.length <= 80 ? v : ''
}

/** The insurer whose remembered places fit this PI: the one the reader found, or else one whose name (as ops wrote
 *  it when teaching) is written in the PI, the most often written one when there are several. Labels alone never
 *  pick an insurer: many insurers use the same headings. */
export function pickInsurer(pages: Page[], rules: LearnedRule[], insurerFound: string): string {
  const keys = [...new Set(rules.map((r) => insurerKey(r.insurer)))].filter(Boolean)
  const found = insurerKey(insurerFound)
  if (found && keys.includes(found)) return found
  // OCR joins or splits words ("Luzon PacificLife"): the same name ignoring spaces counts too.
  const sameName = found && keys.find((k) => squash(k) === squash(found) && squash(k).length >= 6)
  if (sameName) return sameName
  const text = ' ' + insurerKey(pages.flatMap((p) => p.lines.map((l) => l.text)).join(' ')) + ' '
  const flat = nameText(text).replace(/ /g, '')
  const count = (k: string) => text.split(` ${k} `).length - 1 || (squash(k).length >= 8 ? flat.split(squash(k)).length - 1 : 0)
  // A saved name inside a longer name the reader found ("Pacific Life" in "Luzon Pacific Life") is another company.
  const inside = (k: string) => !!found && found !== k && (` ${found} `.includes(` ${k} `) || (squash(found).includes(squash(k)) && squash(found) !== squash(k)))
  const named = keys.map((k) => ({ k, n: count(k) })).filter((x) => x.n > 0 && !inside(x.k))
  if (found) { const near = named.find((x) => x.k.startsWith(found) || found.startsWith(x.k)); if (near) return near.k }
  named.sort((a, b) => b.n - a.n)
  return named[0]?.k ?? ''
}

/** Values read with the remembered places of this PI's insurer. A field whose places disagree is left out. */
export function readLearned(pages: Page[], rules: LearnedRule[], insurerFound: string, ctx: ReadContext = {}): { found: Record<string, Found & { learned: true; corrects?: boolean }>; insurer: string; conflicts: string[]; plans: string[]; absent: string[] } {
  const key = pickInsurer(pages, rules, insurerFound)
  const found: Record<string, Found & { learned: true; corrects?: boolean }> = {}
  const conflicts: string[] = []
  if (!key) return { found, insurer: '', conflicts, plans: [], absent: [] }
  const all = rules.filter((r) => insurerKey(r.insurer) === key)
  const mine = all.filter((r) => !NOT_READ.has(r.how))
  const text = ' ' + insurerKey(pages.flatMap((p) => p.lines.map((l) => l.text)).join(' ')) + ' '
  const fuzzyText = nameText(text)
  const planNamed = (plan: string) => names(fuzzyText, plan)
  // The plans of this insurer the PI names (the longest name first), and the main values those plans' PIs never show.
  const plans = [...new Set(all.map((r) => r.plan).filter((p) => p && planNamed(p)))].sort((a, b) => b.length - a.length)
  const absent = [...new Set(all.filter((r) => r.how === 'absent' && plans.includes(r.plan)).map((r) => r.field))]
  // The policy term first: 'row' places of other fields find their row with it.
  const fields = [...new Set(mine.map((r) => r.field))].sort((a, b) => +(b === 'policy_term') - +(a === 'policy_term'))
  const here = { ...ctx }
  // The same place saved twice in OCR spellings ("term (ii)", "term (il)") counts once.
  const placeKey = (r: LearnedRule) => [r.how, labelKey(r.label), r.offset, r.factor, r.cut, r.row ?? ''].join('|')
  for (const field of fields) {
    const all2 = mine.filter((r) => r.field === field)
    const taught = all.filter((r) => r.how === 'word' && r.field === field && r.value).map((r) => ({ label: r.label, value: r.value! }))
    const places = all2.filter((r, i) => all2.findIndex((x) => placeKey(x) === placeKey(r) && insurerKey(x.plan) === insurerKey(r.plan)) === i)
    // An NA counts only on a PI of the plan ops set it for.
    const read = places.filter((r) => r.how !== 'na' || (!!r.plan && planNamed(r.plan))).map((r) => ({ r, hits: readRule(pages, r, here, taught) })).filter((x) => x.hits.length)
    const hits = read.flatMap((x) => x.hits)
    const values = [...new Set(hits.map((h) => h.value))]
    // One place alone may be a heading that means something else in this PI (another plan from the same insurer),
    // so it counts only on a PI of the plan it was learned from, and only when ops' value sat in that one place.
    if (values.length === 1 && read.length === 1) {
      const r = read[0].r
      const samePlan = !!r.plan && planNamed(r.plan)
      if (!samePlan || places.filter((p) => p.plan === r.plan).length > 1) continue
    }
    if (values.length === 1) {
      found[field] = { value: values[0], page: hits[0].page || null, line: hits[0].line, learned: true, corrects: read.some((x) => x.r.corrects) }
      if (field === 'policy_term' && !here.policyTerm) here.policyTerm = values[0]
    }
    else if (values.length > 1) conflicts.push(FIELDS.find((f) => f.key === field)?.label ?? field)
  }
  // A plan whose PIs show amounts only as "$" (no code, sign or name of the currency anywhere): the currency ops gave
  // for this plan before, when this PI names no currency either.
  if (!found.currency) {
    const fixed = [...new Set(all.filter((r) => r.how === 'fixed' && r.field === 'currency' && plans.includes(r.plan)).map((r) => r.label))]
    if (fixed.length === 1 && !currenciesNamed(pages.flatMap((p) => p.lines.map((l) => l.text)).join(' ')).size)
      found.currency = { value: fixed[0], page: null, line: `The PI shows amounts only as "$"; ops gave ${fixed[0]} for ${plans[0]} before`, learned: true }
  }
  return { found, insurer: all[0].insurer, conflicts, plans, absent }
}

// ---------- Learning ----------

/** Words for a field that must stand beside a value ops gave in their own words, before those words are remembered
 *  as meaning that value ('word' places): "Smoker / Perokok  No / Tidak" teaches that "No / Tidak" there is Non-Smoker. */
const CUES: Record<string, RegExp> = {
  gender: /\b(?:sex|gender|jantina|kelamin|sexe)\b|性別|性别/i,
  underwriting_class: /smok|tobacco|perokok|merokok|fumeu|tabac|rokok|吸煙|吸烟/i,
  currency: /currenc|devise|mata\s*uang|matawang|貨幣|货币/i,
  terminal_illness: /terminal|terminale|penyakit\s+terminal|末期/i,
  accidental_death: /accident|kemalangan|kecelakaan|意外/i,
}
/** Up to 5 words before a value inside a piece, as a 'near' label: no numbers (they change from client to client),
 *  at least two words, or one ending in ":" ("Sex:"). */
function nearLabel(before: string): string {
  const w = before.replace(/[\s(]+$/, '').split(/\s+/).filter(Boolean)
  const out: string[] = []
  for (let i = w.length - 1; i >= 0 && out.length < 5; i--) {
    if (/\d|[$£€₱@]/.test(w[i]) || /^(?:S\$|US\$|RM|Rp\.?|HK\$)$/i.test(w[i])) break
    out.unshift(w[i])
  }
  // A sentence starts a label: words before the last ". " are not part of it.
  const s = out.join(' ').replace(/^.*[.;!?]\s+/, '')
  const words = s.split(/\s+/).filter(Boolean)
  if (!words.length || (words.length < 2 && !/:$/.test(s))) return ''
  return s.toLowerCase()
}
const safeNear = (label: string, personal: string[]) => {
  const l = label.toLowerCase()
  if (!label || label.length > 45 || (label.match(/[\p{L}]/gu) ?? []).length < 3) return false
  if (/@|www\.|https?:|\d/.test(label)) return false
  return !personal.some((p) => p.trim().length >= 2 && l.includes(p.toLowerCase().trim()))
}

/** The places in this PI that hold `value` for `field`, as rules. */
function placesFor(pages: Page[], field: string, value: string, personal: string[], ctx: ReadContext = {}): Omit<LearnedRule, 'insurer' | 'plan'>[] {
  const kind = kindFor(field, value)
  const fkind = FIELDS.find((f) => f.key === field)?.kind ?? ''
  const out: Omit<LearnedRule, 'insurer' | 'plan'>[] = []
  const add = (r: Omit<LearnedRule, 'insurer' | 'plan' | 'field'>, colon = false) => {
    // A label kept as ops' PI shows it, without a bracketed currency sign; an offset-0 label stays as written, as the
    // value follows it in the same piece.
    if (r.how === 'near') { if (!safeNear(r.label, personal)) return }
    else {
      if (r.offset !== 0 || r.how !== 'beside') r = { ...r, label: cleanLabel(r.label) }
      if (r.how !== 'word' && !safeLabel(r.label, personal, colon)) return
    }
    if (!out.some((o) => o.how === r.how && labelKey(o.label) === labelKey(r.label) && o.offset === r.offset && (o.row ?? '') === (r.row ?? '') && o.value === r.value)) out.push({ field, ...r })
  }
  if (kind === 'number') {
    const v = Number(value.replace(/[^\d.]/g, ''))
    if (!Number.isFinite(v) || v <= 0 || !/^\s*[\d,]+(?:\.\d+)?\s*$/.test(value)) return []
    // An amount for Terminal Illness or Accidental Death is marked so it is read as a number ("#").
    const numCut = (style: NumStyle) => (KINDS[field] === 'canon' && style === '' ? '#' : style)
    for (const style of STYLES) {
      for (const factor of FACTORS[fkind] ?? [1]) {
        const want = v / factor
        for (const p of pages) {
          // Beside: the nearest piece before it on the line that is words, not numbers.
          for (const l of p.lines) {
            const ps = parts(l)
            ps.forEach((piece, i) => {
              const nums = numbersIn(piece, style)
              const n = nums[0]
              if (n === undefined || !close(n, want)) {
                // Inside a sentence or a long line ("you would pay £8,535.00 in total"): the words just before it.
                const re = new RegExp(NUM_IN[style].source, 'gi')
                for (const m of (' ' + piece).matchAll(re)) {
                  if (!close(toNumber(m[1], style), want)) continue
                  const at = m.index! + m[0].indexOf(m[1]) - 1
                  const label = nearLabel(piece.slice(0, at).replace(/(?:S\$|US\$|C\$|A\$|HK\$|B\$|RM|Rp\.?|[£€₱$])\s?$/i, ''))
                  if (label) add({ how: 'near', label, offset: 0, factor, cut: numCut(style) })
                }
                return
              }
              // In its own piece: "Annualized Premium: $372.00".
              const before = piece.slice(0, piece.search(/(?:S\$|US\$|C\$|RM|SGD|USD|MYR|[£€₱$])?\s?\d/i)).trim()
              if (hasLetters(before) && nums.length === 1) add({ how: 'beside', label: normLabel(before), offset: 0, factor, cut: numCut(style) })
              else if (hasLetters(before)) { const label = nearLabel(before); if (label) add({ how: 'near', label, offset: 0, factor, cut: numCut(style) }) }
              for (let j = i - 1; j >= 0 && i - j <= 4; j--) {
                if (isNumberish(ps[j])) continue
                add({ how: 'beside', label: normLabel(ps[j]), offset: i - j, factor, cut: numCut(style) })
                // A table row: terms written as words ("20 years", "10 ans") between the row's name and the amount
                // change from client to client, so the row's name at the start of the line is remembered too.
                if (!/^\s*\d/.test(ps[j])) break
              }
            })
          }
          // Under: a column heading straight above it, with no other value between.
          const items = p.items.filter((i) => i.str.trim())
          for (const it of items) {
            const n = numbersIn(it.str, style)[0]
            if (n === undefined || !close(n, want) || numbersIn(it.str, style).length > 1) continue
            const above = items.filter((i) => i !== it && i.y > it.y + 2 && i.y < it.y + 60 && overlapX(i, it)).sort((a, b) => a.y - b.y)
            const first = above[0]
            if (!first) continue
            const head = !/\d/.test(first.str) || hasLetters(first.str) ? (hasLetters(first.str) ? first : above[1] && hasLetters(above[1].str) && !/\d{2}/.test(first.str) ? above[1] : null) : null
            if (head && head.str.trim().length <= 45 && !isNumberish(head.str)) add({ how: 'under', label: normLabel(head.str), offset: 0, factor, cut: numCut(style) })
            // Row: deeper in a year-by-year table, under its column heading, on the policy term's row or the last row.
            // Only sums and premiums (totals to date, values at the end): terms and ages are not read from tables.
            if (!['money', 'sum'].includes(fkind)) continue
            const col = items.filter((i) => i !== it && i.y > it.y + 2 && overlapX(i, it)).sort((a, b) => a.y - b.y)
            const heading = col.find((i) => hasLetters(i.str) && !isNumberish(i.str) && !/^\s*age\s+\d/i.test(i.str))
            if (!heading || heading.str.trim().length > 45 || !columnBelow(items, heading, style).includes(it)) continue
            if (columnBelow(items, heading, style)[0] === it) continue // the first value under the heading: that is 'under'
            const label = normLabel(heading.str)
            if (ctx.policyTerm && rowYear(items, it) === +ctx.policyTerm) add({ how: 'row', label, offset: 0, factor, cut: numCut(style), row: 'term' })
            const cells = columnBelow(items, heading, style)
            if (cells[cells.length - 1] === it) add({ how: 'row', label, offset: 0, factor, cut: numCut(style), row: 'last' })
          }
        }
        if (out.length) break // the plainest factor that finds the value wins (monthly x 12 only when the yearly is nowhere)
      }
      if (out.length) break // this insurer's way of writing numbers: the first style that finds the value
    }
  } else if (kind === 'canon') {
    const want = canonOf(field, value) || (field === 'currency' && /^[A-Z]{3}$/.test(value.trim()) ? value.trim() : '')
    if (!want) return []
    const cue = CUES[field]
    for (const p of pages) {
      for (const l of p.lines) {
        const ps = parts(l)
        ps.forEach((piece, i) => {
          const bits = piece.split(/[,/]/)
          // "Gender: Male" in one piece.
          const m = piece.match(/^([^:]{3,40}):\s*(.+)$/)
          if (m && canonOf(field, m[2]) === want && hasLetters(m[1])) add({ how: 'beside', label: normLabel(m[1]), offset: 0, factor: 1, cut: '' })
          // The label is the piece before, passing over a ":" written as a piece of its own.
          let j = i - 1
          while (j > 0 && isPunct(ps[j])) j--
          if (j >= 0 && i > 0 && !isNumberish(ps[j])) {
            const bitHits = bits.length > 1 ? bits.map((bit, n) => (canonOf(field, stripLead(bit)) === want ? n : -1)).filter((n) => n >= 0) : []
            if (canonOf(field, stripLead(piece)) === want) add({ how: 'beside', label: normLabel(ps[j]), offset: i - j, factor: 1, cut: '' })
            else if (bitHits.length) bitHits.forEach((n) => add({ how: 'beside', label: normLabel(ps[j]), offset: i - j, factor: 1, cut: `,${plain(n)}` }))
            // Words the reader does not know, beside a label that names the field ("Smoker / Perokok  No / Tidak"):
            // ops' value teaches what those words mean for this insurer.
            else if (cue?.test(ps[j]) && !canonOf(field, stripLead(piece)) && hasLetters(piece.replace(/[^A-Za-z]/g, '').padEnd(3, piece.replace(/\s/g, ''))) && piece.trim().length <= 30 && piece.trim().split(/\s+/).length <= 4 && !/\d/.test(piece)) {
              add({ how: 'beside', label: normLabel(ps[j]), offset: i - j, factor: 1, cut: '' })
              out.push({ field, how: 'word', label: normWordKey(stripLead(piece)), offset: 0, factor: 1, cut: '', value: want })
            }
          }
          // Inside a sentence or after a "Label:" mid-line ("Sex: Female Smoker Residence: ...", "All amounts are in
          // Brunei dollars (BND).", "phase terminale : incluse"): the words just before the value.
          for (const [w, v] of wordsOf(field)) {
            if (v !== want || w.length < 2) continue
            const re = new RegExp((/^[a-z]/.test(w) ? '(?<![\\p{L}])' : '') + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[\\s-]+') + (/[a-z]$/.test(w) ? '(?![\\p{L}])' : ''), 'giu')
            for (const mm of piece.matchAll(re)) {
              if (!mm.index) continue
              const label = nearLabel(piece.slice(0, mm.index).replace(/[(]\s*$/, ''))
              if (label) add({ how: 'near', label, offset: 0, factor: 1, cut: '' })
            }
          }
        })
      }
      const items = p.items.filter((i) => i.str.trim())
      for (const it of items) {
        if (canonOf(field, it.str) !== want) continue
        const above = items.filter((i) => i !== it && i.y > it.y + 2 && i.y < it.y + 40 && overlapX(i, it)).sort((a, b) => a.y - b.y)[0]
        // Not under a value of another field ("Wanita" above "Bukan Perokok" is the row before, not a heading).
        const isValue = (t: string) => CANON_FIELDS.some((k) => !!canonOf(k, t))
        if (above && hasLetters(above.str) && above.str.trim().length <= 45 && !isValue(above.str)) add({ how: 'under', label: normLabel(above.str), offset: 0, factor: 1, cut: '' })
      }
    }
  } else if (kind === 'words') {
    const want = normWords(value)
    if (want.length < 2) return []
    for (const p of pages) {
      for (const l of p.lines) {
        const ps = parts(l)
        ps.forEach((piece, i) => {
          const np = normWords(stripLead(piece))
          const at = np.indexOf(want)
          if (at < 0) return
          const after = np.slice(at + want.length)
          const cut = after.trim() ? after.trim()[0] : ''
          // "Plan: Term 20" in one piece.
          const before = np.slice(0, at).trim()
          // The label is the piece before, passing over a ":" written as a piece of its own ("Plan  :  Term 20").
          let j = i - 1
          while (j > 0 && isPunct(ps[j])) j--
          if (before && hasLetters(before) && /:$/.test(before) && !cut) add({ how: 'beside', label: normLabel(before), offset: 0, factor: 1, cut: '' }, true)
          else if (at === 0 && j >= 0 && i > 0 && !isNumberish(ps[j])) add({ how: 'beside', label: normLabel(ps[j]), offset: i - j, factor: 1, cut: /[,;(/]/.test(cut) ? cut : '' }, /:\s*$/.test(ps[j]) || ps.slice(j + 1, i).some((x) => x.includes(':')) || /^\s*:/.test(piece))
          // Inside a sentence or after a "Label:" mid-line ("Residence: Philippines Currency: ..."): the words just
          // before it, when the value ends the sentence or the next "Label:" follows (so the end is clear).
          if (at > 0 && field !== 'insured_name' && field !== 'date_of_birth' && (!after.trim() || /^[,.;(]/.test(after.trim()) || STOP.test(after.slice(0, 30)) && after.split(STOP)[0].trim() === '')) {
            const label = nearLabel(np.slice(0, at))
            if (label) add({ how: 'near', label, offset: 0, factor: 1, cut: '' })
          }
        })
      }
      const items = p.items.filter((i) => i.str.trim())
      for (const it of items) {
        if (normWords(it.str) !== want) continue
        const above = items.filter((i) => i !== it && i.y > it.y + 2 && i.y < it.y + 40 && overlapX(i, it)).sort((a, b) => a.y - b.y)[0]
        if (above && hasLetters(above.str) && above.str.trim().length <= 45) add({ how: 'under', label: normLabel(above.str), offset: 0, factor: 1, cut: '' })
      }
    }
  }
  return out
}

/**
 * The places to remember from a saved comparison column: for each field ops filled in or corrected (or kept as read
 * by the general rules), where that value sits in the PI. A place is kept only when, read back on this same PI, it
 * gives exactly that value (every time it appears). `found` is what the reader gave; values from layout rules that
 * ops kept are already known and not learned again. Values the AI helper filled that ops kept are learned, so the
 * next PI of that insurer needs no AI for them.
 */
/** `unconfirmed`: fields whose value Claude read and ops did not confirm: neither learned nor remembered as NA/missing. */
export function learn(pages: Page[], values: Record<string, string>, found: Record<string, Found | undefined>, insurer: string, unconfirmed: string[] = []): LearnedRule[] {
  if (!insurer.trim()) return []
  const personal = [values.insured_name, values.date_of_birth].filter(Boolean)
  const out: LearnedRule[] = []
  // The insurer and plan name are what the places are filed under, also when Claude read them.
  const plan = (values.policy_name ?? '').trim()
  values = Object.fromEntries(Object.entries(values).filter(([k]) => !unconfirmed.includes(k)))
  // A value Claude read where the reader's own rules gave another (an unknown layout read with rules made for other
  // layouts): ops confirming Claude's corrects the reader's rules for this insurer, like typing over them.
  const ownWrong = (f: Found | undefined) => !!f?.claude && !!f.overrode
  // NA (no such rider, no cash value, no campaign): remembered for this plan, unless the reader gave NA itself.
  for (const field of NA_FIELDS) {
    if (!plan || !/^(?:NA|N\/A|-)$/i.test((values[field] ?? '').trim())) continue
    const f = found[field]
    if (f?.value === 'NA' && !f.guess && !f.claude && !(f as { learned?: boolean }).learned) continue
    const corrects = (!!f?.value && f.value !== 'NA' && !f.guess && !f.claude && !(f as { learned?: boolean }).learned) || ownWrong(f)
    out.push({ insurer: insurer.trim(), plan, field, how: 'na', label: 'na', offset: 0, factor: 1, cut: '', ...(corrects ? { corrects: true } : {}) })
  }
  // Main values this plan's PI does not show (many overseas PIs have no total premium): remembered for the plan, so the
  // next PI of it is not sent to Claude only for missing them (readerFirst.piRecognised).
  if (plan) for (const field of MAIN_PI.slice(2)) {
    if (!(values[field] ?? '').trim() && !unconfirmed.includes(field)) out.push({ insurer: insurer.trim(), plan, field, how: 'absent', label: 'absent', offset: 0, factor: 1, cut: '' })
  }
  for (const field of Object.keys(KINDS)) {
    const value = (values[field] ?? '').trim()
    if (!value) continue
    // NA is learned as a place only for benefits the PI states ("Accidental death: not included"); for riders, cash
    // value and campaigns it is the plan's NA above.
    if (/^(?:NA|N\/A|-)$/i.test(value) && KINDS[field] !== 'canon') continue
    const f = found[field] as Found | undefined
    // A value Claude read (the reader did not recognise the layout) is learned like one ops typed: after ops checked
    // it and saved, the reader finds it itself on the next PI of this insurer.
    const fromLayout = f && f.value === value && !f.guess && !f.ai && !f.claude && !(f as { learned?: boolean }).learned && !/^Calculated:/.test(f.line ?? '') && f.page !== null
    if (fromLayout) continue
    const ctx = { policyTerm: (values.policy_term ?? '').trim() }
    // Ops changed what the reader's own rules gave (not a blank, not a general-rules guess): remember that too.
    const corrects = (!!f?.value && !f.guess && !f.ai && !f.claude && !(f as { learned?: boolean }).learned && f.value !== value) || ownWrong(f)
    // A label never holds the client's name or date of birth (each is left out only when learning its own place).
    const cands = placesFor(pages, field, value, field === 'insured_name' ? [values.date_of_birth].filter(Boolean) : field === 'date_of_birth' ? [values.insured_name].filter(Boolean) : personal, ctx)
    const words = cands.filter((r) => r.how === 'word').map((r) => ({ label: r.label, value: r.value! }))
    const kind = kindFor(field, value)
    let used = false
    for (const r of cands.filter((x) => x.how !== 'word')) {
      const rule: LearnedRule = { insurer: insurer.trim(), plan, ...r, ...(corrects ? { corrects: true } : {}) }
      const back = [...new Set(readRule(pages, rule, ctx, words).map((h) => h.value))]
      const want = kind === 'canon' ? (canonOf(field, value) || value) : value
      const same = (a: string) => kind === 'canon' ? a === want : (kind === 'number' ? close(Number(a), Number(value)) || Math.abs(Number(a) - Number(value)) < 0.011 : normWords(a) === normWords(value))
      if (back.length === 1 && same(back[0])) { out.push(rule); used = true }
    }
    if (used) for (const w of cands.filter((x) => x.how === 'word')) out.push({ insurer: insurer.trim(), plan, ...w })
    // The currency of a plan whose PI names none (amounts written only as "$"): remembered for the plan.
    if (field === 'currency' && !used && plan && /^[A-Z]{3}$/.test(value) && !currenciesNamed(pages.flatMap((p) => p.lines.map((l) => l.text)).join(' ')).size)
      out.push({ insurer: insurer.trim(), plan, field, how: 'fixed', label: value, offset: 0, factor: 1, cut: '' })
  }
  return out
}

/**
 * Adds the values read with learned places to what the reader found. Values from layout rules stay as they are.
 * A learned value takes the place of a blank, or of a general-rules guess (ops taught the place for this insurer,
 * so it is the better reading). Returns the notes to show ops.
 */
export function applyLearned(found: Record<string, Found>, pages: Page[], all: LearnedRule[]): { found: Record<string, Found>; notes: string[]; insurer: string; absent: string[] } {
  const rules = forPi(all)
  if (!rules.length) return { found, notes: [], insurer: '', absent: [] }
  const { found: learned, insurer, conflicts, plans, absent } = readLearned(pages, rules, found.insurer?.value ?? '', { policyTerm: found.policy_term?.value })
  const out = { ...found }
  let used = 0
  const replaced: string[] = []
  const disagree: string[] = []
  for (const [k, f] of Object.entries(learned)) {
    const now = out[k]
    if (now?.value === f.value) {
      // A general-rules guess that a taught place confirms is the taught reading (tagged "Learned", not "Check").
      if (now.guess) { const { corrects: _c, ...keep } = f; out[k] = keep; used++ }
      continue
    }
    // The reader's own value stays, unless ops corrected that field for this insurer before. The two disagree, so one
    // of them is wrong: the kept value is tagged Check and the note says what the taught place read.
    if (now?.value && !now.guess && !now.check && !f.corrects) {
      out[k] = { ...now, check: true }
      disagree.push(`${FIELDS.find((x) => x.key === k)?.label ?? k} (the reader's rules read ${now.value}, the taught place ${f.value})`)
      continue
    }
    if (now?.value && !now.guess && !now.check) replaced.push(`${FIELDS.find((x) => x.key === k)?.label ?? k} (the reader gave ${now.value})`)
    const { corrects: _c, ...keep } = f
    out[k] = keep
    used++
  }
  // Names as ops wrote them before: an OCR spelling ("Term (Il)") of a plan name ops saved for this insurer
  // ("Term (II)") is put back to theirs.
  const mineRules = rules.filter((r) => insurerKey(r.insurer) === insurerKey(insurer))
  const fixed: string[] = []
  const pn = out.policy_name
  if (pn?.value) {
    const known = [...new Set(mineRules.map((r) => r.plan).filter(Boolean))].find((p) => p !== pn.value && fuzzyKey(p) === fuzzyKey(pn.value))
    if (known) { fixed.push(`Policy Name (read as ${pn.value})`); out.policy_name = { ...pn, value: known, line: `${pn.line ?? ''} (spelled as ops saved it for ${insurer})` } }
  }
  const ins = out.insurer
  if (ins?.value && insurer && ins.value !== insurer && fuzzyKey(ins.value) === fuzzyKey(insurer)) { fixed.push(`Insurer (read as ${ins.value})`); out.insurer = { ...ins, value: insurer } }
  // The insurer and the plan name sit in headings and sentences ("Underwritten by RBC Life Insurance Company"), not
  // beside a label, so no place is learned for them. A PI that names an insurer saved before, and one of its plans,
  // gets those names as saved (tagged "Learned"), when the reader left them blank or only guessed them.
  if (insurer) {
    const text = nameText(pages.flatMap((p) => p.lines.map((l) => l.text)).join(' '))
    const named: string[] = []
    if ((!out.insurer?.value || out.insurer.guess) && names(text, insurer)) {
      out.insurer = { value: insurer, page: null, line: `The PI names ${insurer} (as saved before)`, learned: true }; named.push('Insurer')
    }
    if ((!out.policy_name?.value || out.policy_name.guess) && plans[0]) {
      out.policy_name = { value: plans[0], page: null, line: `The PI names the plan ${plans[0]} (as saved before)`, learned: true }; named.push('Policy Name')
    }
    used += named.length
  }
  const notes: string[] = []
  if (fixed.length) notes.push(`Spelled as ops saved before for ${insurer}: ${fixed.join(', ')}.`)
  if (used) notes.push(`${fmtNum(used)} value${used === 1 ? '' : 's'} read from places ops taught for ${insurer} (tagged "Learned"). Please check them.`)
  if (replaced.length) notes.push(`Ops corrected these for ${insurer} before, so the taught place was used instead of the reader's rules: ${replaced.join(', ')}.`)
  if (conflicts.length) notes.push(`Places taught for ${insurer} gave different values for ${conflicts.join(', ')}, so ${conflicts.length === 1 ? 'it was' : 'they were'} left blank.`)
  if (disagree.length) notes.push(`The reader's rules and the places taught for ${insurer} disagree on ${disagree.join(', ')}: the reader's value was kept, tagged "Check".`)
  // Learned values that do not fit together (a premium term longer than the policy term, a rider's premium above the
  // whole premium, a total far from annual x premium term): one of them sits at a wrong place, so they are tagged Check.
  const bad = crossCheck(out).filter((k) => out[k]?.learned && !out[k].check)
  for (const k of bad) out[k] = { ...out[k], check: true }
  if (bad.length) notes.push(`Values read from taught places do not fit together: ${bad.map((k) => FIELDS.find((x) => x.key === k)?.label ?? k).join(', ')} (tagged "Check").`)
  return { found: out, notes, insurer, absent }
}

/**
 * Fields whose values do not fit together, for values read from taught places: a premium term longer than the policy
 * term; a rider's sum assured above the death sum assured; a rider's or the base premium above the annual premium;
 * the annual premium far from the base premium plus riders' premiums; a total premium matching neither the annual
 * premium times the premium term nor times the policy term (when neither the PI's total nor the terms is in doubt, a
 * stepped or renewable plan's total also differs, so only learned values are flagged, never removed).
 */
export function crossCheck(found: Record<string, Found>): string[] {
  const n = (k: string) => (/^\d+(?:\.\d+)?$/.test(found[k]?.value ?? '') ? Number(found[k].value) : null)
  const out = new Set<string>()
  const pt = n('premium_term'), term = n('policy_term'), annual = n('annual_premium'), total = n('total_premium'), death = n('death_sa')
  if (pt !== null && term !== null && pt > term) { out.add('premium_term'); out.add('policy_term') }
  for (const k of ['tpd_sa', 'ci_sa']) { const v = n(k); if (v !== null && death !== null && v > death) { out.add(k); out.add('death_sa') } }
  for (const k of ['base_premium', 'tpd_premium', 'ci_premium']) { const v = n(k); if (v !== null && annual !== null && v > annual + 1) { out.add(k); out.add('annual_premium') } }
  const parts = ['base_premium', 'tpd_premium', 'ci_premium'].map(n)
  if (annual !== null && parts[0] !== null && parts.every((v, i) => v !== null || i > 0)) {
    const sum = parts.reduce<number>((a, v) => a + (v ?? 0), 0)
    // Only when every rider's premium is known (or NA): an AD rider's premium is not in the comparison.
    const ridersKnown = ['tpd_premium', 'ci_premium'].every((k) => n(k) !== null || /^na$/i.test(found[k]?.value ?? ''))
    if (ridersKnown && sum > annual + 1) { out.add('annual_premium'); out.add('base_premium') }
  }
  if (total !== null && annual !== null && (pt !== null || term !== null)) {
    const fits = [pt, term].some((t) => t !== null && Math.abs(annual * t - total) <= Math.max(2, total * 0.02))
    if (!fits && !/renewals included/.test(found.total_premium?.line ?? '')) out.add('total_premium')
  }
  return [...out]
}
