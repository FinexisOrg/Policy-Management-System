// Reads a Product Summary or a rate sheet (PDF or Excel) into a draft Knowledge Bank product record, in the
// browser. Like the PI reader: fixed reading rules, no AI, nothing leaves the computer. What it finds only
// fills in the draft; the maker checks each value against the document, and a BSD person checks it again.
// Shared with the Node tests (tests/kb-extract), so it imports types only from files that need the browser.
import { detectInsurer, readPdf, toLines, type Line, type Page, type TextItem } from './piExtract.ts'
import type { ProductRecord, Rate } from './kbAdmin'
import { fmtNum, plain } from './num.ts'
import { planLabel } from './families.ts'

export interface Row { page: number; cells: string[] }
export interface ReadDoc { pages: Page[]; rows: Row[]; kind: 'pdf' | 'excel'; /** PDF pages read with OCR (scanned). */ ocrPages?: number[] }

export const READABLE = /\.(pdf|xlsx|xlsm|csv)$/i
export const readableName = (name: string | null | undefined) => !!name && READABLE.test(name)

// ---------------------------------------------------------------------------------------------------------------
// Reading files
// ---------------------------------------------------------------------------------------------------------------

/** Excel (or CSV): each sheet becomes a "page", each row a line (cells joined with wide gaps) and a row of cells. */
export async function readExcel(data: ArrayBuffer, ExcelJS?: typeof import('exceljs')): Promise<ReadDoc> {
  const X = ExcelJS ?? ((await import('exceljs')) as unknown as { default: typeof import('exceljs') }).default
  const wb = new X.Workbook()
  await wb.xlsx.load(data)
  const pages: Page[] = []
  const rows: Row[] = []
  let n = 0
  wb.eachSheet((ws) => {
    if (ws.state && ws.state !== 'visible') return
    n++
    const lines: Line[] = []
    for (let r = 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r)
      const cells: string[] = []
      for (let c = 1; c <= Math.max(ws.columnCount, row.cellCount); c++) cells.push(cellText(row.getCell(c)))
      while (cells.length && !cells[cells.length - 1]) cells.pop()
      if (!cells.some(Boolean)) continue
      rows.push({ page: n, cells })
      lines.push({ page: n, text: cells.filter(Boolean).join('  ') })
    }
    pages.push({ page: n, items: [], lines })
  })
  return { pages, rows, kind: 'excel' }
}

function cellText(cell: { value: unknown; text?: string; isMerged?: boolean; master?: { value: unknown; text?: string } }): string {
  const c = cell.isMerged && cell.master ? cell.master : cell
  const v = c.value as any
  if (v == null) return ''
  if (typeof v === 'number') return String(v)
  if (typeof v === 'object') {
    if ('result' in v) return v.result == null ? '' : String(v.result)
    if ('richText' in v) return (v.richText as { text: string }[]).map((t) => t.text).join('').trim()
    if (v instanceof Date) return v.toISOString().slice(0, 10)
    if ('text' in v) return String(v.text).trim()
  }
  return String(c.text ?? v).trim()
}

export function readCsv(text: string): ReadDoc {
  const rows: Row[] = text.split(/\r?\n/).filter((l) => l.trim()).map((l) => ({ page: 1, cells: l.split(/[,\t;]/).map((x) => x.trim().replace(/^"|"$/g, '')) }))
  return { pages: [{ page: 1, items: [], lines: rows.map((r) => ({ page: 1, text: r.cells.filter(Boolean).join('  ') })) }], rows, kind: 'excel' }
}

/** Scanned pages of a Knowledge Bank document are all read: facts sit on any page (the PI reader's early stop, once
 *  the PI fields are found, is for PIs only). */
export const ocrEnough = (_pages: Page[]) => false

/** Reads a PDF (scans with OCR), Excel (.xlsx) or CSV file in the browser. */
export async function readFile(data: ArrayBuffer, name: string, onPage?: (done: number, total: number, ocr: boolean) => void): Promise<ReadDoc> {
  if (/\.pdf$/i.test(name)) {
    const ocrPages = new Set<number>()
    const pages = await readPdf(data, (done, total, ocr) => { if (ocr) ocrPages.add(Math.floor(done) + 1); onPage?.(done, total, ocr) }, 60_000, true, ocrEnough)
    return { pages, rows: [], kind: 'pdf', ocrPages: [...ocrPages] }
  }
  if (/\.csv$/i.test(name)) return readCsv(new TextDecoder().decode(data))
  if (/\.(xlsx|xlsm)$/i.test(name)) return readExcel(data)
  throw new Error('Only PDF, Excel (.xlsx) or CSV files can be read. Older .xls files: save them as .xlsx first. Or fill in the record by hand.')
}

/** PDF lines split into cells where the gaps are wide (toLines puts two spaces there). */
export function rowsFromPages(pages: Page[]): Row[] {
  // Numbers printed close together ("11.1981 13.5896") come out as one piece: each number is its own cell.
  const split = (x: string) => (/^\d[\d.,]*(?:\s+\d[\d.,]*)+$/.test(x) ? x.split(/\s+/) : [x])
  return pages.flatMap((p) => p.lines.map((l) => ({ page: p.page, cells: l.text.split(/\s{2,}/).map((x) => x.trim()).filter(Boolean).flatMap(split) })))
}

/** For tests: positioned text into a page. */
export const pageOf = (page: number, items: TextItem[]): Page => ({ page, items, lines: toLines(page, items) })

/** A page's lines with side-by-side text columns read one after the other (the left column, then the right), as a
 *  person reads them. pdf.js gives a line across the whole page, so two columns would otherwise be mixed line by
 *  line. Only real text columns are split: the left column's lines are long and end at about the same place (they
 *  wrap), with a clear gap before the right column. A label | value table (short labels) is left as it is. */
export function columnLines(p: Page): Line[] {
  const items = p.items.filter((it) => it.str.trim())
  if (items.length < 20) return p.lines
  const three = brochureColumns(p.page, items)
  if (three) return three
  const rows: { y: number; items: TextItem[] }[] = []
  for (const it of items) {
    const row = rows.find((r) => Math.abs(r.y - it.y) <= 3)
    if (row) row.items.push(it); else rows.push({ y: it.y, items: [it] })
  }
  rows.sort((a, b) => b.y - a.y)
  const L = Math.min(...items.map((i) => i.x)), R = Math.max(...items.map((i) => i.x + i.w))
  if (R - L < 200) return p.lines
  const crossed = (r: { items: TextItem[] }, s: number) => r.items.some((i) => i.x < s - 2 && i.x + i.w > s + 2)
  const sides = (r: { items: TextItem[] }, s: number) => {
    const l = r.items.filter((i) => i.x + i.w <= s), rt = r.items.filter((i) => i.x >= s)
    return { l, rt, lEnd: l.length ? Math.max(...l.map((i) => i.x + i.w)) : -1, rStart: rt.length ? Math.min(...rt.map((i) => i.x)) : -1 }
  }
  // Runs of rows that a gutter at x = s does not cross, with at least 4 rows of text on both sides.
  type Run = { from: number; to: number }
  let best: { s: number; runs: Run[]; n: number } | null = null
  for (let s = L + (R - L) * 0.38; s <= L + (R - L) * 0.62; s += 2) {
    const runs: Run[] = []
    let n = 0, from = -1
    const close = (to: number) => {
      if (from < 0) return
      const all = rows.slice(from, to).map((r) => sides(r, s))
      const both = all.filter((x) => x.l.length && x.rt.length && x.rStart - x.lEnd >= 8)
      const left = all.filter((x) => x.l.length && x.l.map((i) => i.str).join(' ').trim().length >= 12)
      if (both.length >= 3 && left.length >= 4) {
        const maxEnd = Math.max(...left.map((x) => x.lEnd))
        const leftLen = both.map((x) => x.l.map((i) => i.str).join(' ').trim().length)
        // Short headings in the column ("Entry age") are not wrapped lines: only lines of 20 letters or more count.
        const body = left.filter((x) => x.l.map((i) => i.str).join(' ').trim().length >= 20)
        const wrapped = body.filter((x) => maxEnd - x.lEnd <= (maxEnd - L) * 0.12).length
        if (leftLen.reduce((a, b) => a + b, 0) / both.length >= 25 && body.length >= 4 && wrapped >= body.length * 0.5) { runs.push({ from, to }); n += both.length }
      }
      from = -1
    }
    // A crossing line, or a numbered heading ("2.4. Guaranteed Renewable Option"), ends a run of columns.
    rows.forEach((r, i) => {
      if (crossed(r, s) || HEADING.test(r.items.map((x) => x.str).join(' ').trim())) close(i)
      else if (from < 0) from = i
    })
    close(rows.length)
    if (n && (!best || n > best.n)) best = { s, runs, n }
  }
  if (!best) return p.lines
  const out: Line[] = []
  let i = 0
  for (const run of best.runs) {
    out.push(...toLines(p.page, rows.slice(i, run.from).flatMap((r) => r.items)))
    const block = rows.slice(run.from, run.to).flatMap((r) => r.items)
    const isLeft = (it: TextItem) => it.x + it.w / 2 < best!.s
    out.push(...toLines(p.page, block.filter(isLeft)), ...toLines(p.page, block.filter((it) => !isLeft(it))))
    i = run.to
  }
  out.push(...toLines(p.page, rows.slice(i).flatMap((r) => r.items)))
  return out
}

/** Three or more text columns (a brochure page): found from the left edges many lines start at. Each column's text
 *  stays left of the next column's edge, and each column holds at least 3 lines of running text (25 letters or more),
 *  so a table of short cells is not taken for columns. The rows above and below the columns (title, footer) are read
 *  as they are. Null when the page does not look like that (two columns are left to columnLines). */
function brochureColumns(page: number, items: TextItem[]): Line[] | null {
  const starts = new Map<number, number>()
  for (const it of items) { const x = Math.round(it.x / 3) * 3; starts.set(x, (starts.get(x) ?? 0) + 1) }
  const edges = [...starts].filter(([, n]) => n >= 5).map(([x]) => x).sort((a, b) => a - b)
    .filter((x, i, a) => i === 0 || x - a[i - 1] > 30)
  if (edges.length < 3) return null
  const colOf = (it: TextItem) => { let k = -1; edges.forEach((e, i) => { if (it.x >= e - 3) k = i }); return k }
  // The rows where at least two columns have text: the body. Above and below it, rows are read across.
  // A row with text across a column edge (a title, a footer) ends a run of rows; the run with the most rows that have
  // text in two or more columns is the body.
  const ys = [...new Set(items.map((i) => Math.round(i.y)))].sort((a, b) => b - a)
  const at = (y: number) => items.filter((i) => Math.abs(i.y - y) <= 1.5)
  const inCols = (y: number) => new Set(at(y).map(colOf)).size >= 2
  const over = (i: TextItem) => { const k = colOf(i); return k < 0 || (k + 1 < edges.length && i.x + i.w > edges[k + 1] - 4) }
  const crosses = (y: number) => at(y).some(over)
  // The whole run is read column by column (a column can run on below the others).
  let body: number[] = [], best: number[] = [], run: number[] = []
  for (const y of [...ys, NaN]) {
    if (Number.isNaN(y) || crosses(y)) { if (run.filter(inCols).length > body.length) { body = run.filter(inCols); best = run } run = [] }
    else run.push(y)
  }
  if (body.length < 5) return null
  const top = best[0] + 0.5, bottom = best[best.length - 1] - 0.5
  const mid = items.filter((i) => i.y <= top && i.y >= bottom)
  if (mid.some(over)) return null
  for (let k = 0; k < edges.length; k++) if (mid.filter((i) => colOf(i) === k && i.str.trim().length >= 25).length < 3) return null
  return [
    ...toLines(page, items.filter((i) => i.y > top)),
    ...edges.flatMap((_, k) => toLines(page, mid.filter((i) => colOf(i) === k))),
    ...toLines(page, items.filter((i) => i.y < bottom)),
  ]
}

/** The plan types a Product Summary can say it is (families.ts keys), with the words that say so, and the kind
 *  as the document names it (kept for notes). Term life is matched last: other kinds are told apart first. */
const PLAN_WORDS: [RegExp, string, string][] = [
  [/\bindexed universal life\b/i, 'Universal life', 'Indexed Universal Life'],
  [/\b(?:variable )?universal life\b/i, 'Universal life', 'Universal Life'],
  [/\binvestment[- ]linked\b|\(ILP\)/i, 'Investment-linked', 'Investment-linked'],
  [/\bwhole[- ]life (?:insurance |assurance )?(?:plan|policy|product)\b|\bwhole[- ]life (?:insurance|assurance)\b/i, 'Whole life', 'Whole life'],
  [/\bendowment (?:insurance |assurance )?(?:plan|policy|product)\b|\bendowment (?:insurance|assurance)\b/i, 'Endowment', 'Endowment'],
  [/\bannuity (?:plan|policy|product)\b|\b(?:deferred|immediate|life) annuity\b|\bretirement (?:income )?(?:plan|policy)\b/i, 'Retirement and annuity', 'Annuity / retirement income'],
  [/\bintegrated shield\b|\bmedishield\b|\bhospital(?:isation)?(?: and surgical)? (?:insurance|plan|policy)\b|\bhealth insurance (?:plan|policy)\b|\bmedical (?:expense )?insurance (?:plan|policy)\b/i, 'Health', 'Health / hospital'],
  [/\bpersonal accident (?:insurance |plan|policy|product)|\bpersonal accident insurance\b/i, 'Personal accident', 'Personal accident'],
  [/\bdisability income\b|\bincome (?:protection|replacement) (?:insurance|plan|policy)\b/i, 'Disability income', 'Disability income'],
  [/\blong[- ]term care\b|\bcareshield\b|\beldershield\b|\bsevere disability (?:insurance|plan|policy)\b/i, 'Long-term care', 'Long-term care'],
  [/\bmortgage (?:reducing term|insurance|protection|cover|plan)\b|\b(?:decreasing|reducing) term (?:life )?(?:insurance |assurance )?(?:plan|policy|cover)\b/i, 'Mortgage cover', 'Mortgage cover'],
  [/\b(?:early(?:[- ]stage)? |multi[- ]?stage )?critical illness (?:insurance |plan|policy|product)|\bcritical illness insurance\b|\bdread disease (?:plan|policy|insurance)\b/i, 'Critical illness', 'Critical illness'],
]
const TERM = /\bterm (?:life )?(?:insurance |assurance )?(?:plan|policy|product|cover)\b|\bterm (?:life )?(?:insurance|assurance)\b/i
/** Words just before a plan word that make it another plan, not this one: "convert to a whole life plan", a CI rider. */
const NOT_THIS = /conver|switch|change to|exchange|rider|supplementary|attach|add(?:ed)? (?:on|to)|optional|together with|with (?:an? )?$/i

/** The plan type a Product Summary describes (a families.ts key), or '' when it does not say. Only the first pages
 *  are looked at, where the product is described (later pages talk about converting to other plans and riders).
 *  The plan named first wins; a whole life plan that says it is universal life ("whole life non-participating
 *  universal life") is universal life. `named` is the kind as the document words it. */
export function planType(doc: ReadDoc): { type: string; named: string } {
  const text = doc.pages.slice(0, 3).flatMap((p) => p.lines.map((l) => l.text)).join('\n')
  const hits: { at: number; type: string; named: string }[] = []
  for (const [re, type, named] of PLAN_WORDS) {
    const at = [...text.matchAll(new RegExp(re.source, 'gi'))].map((m) => m.index!).find((i) => !NOT_THIS.test(text.slice(Math.max(0, i - 50), i)))
    if (at !== undefined) hits.push({ at, type, named })
  }
  const t = [...text.matchAll(new RegExp(TERM.source, 'gi'))].map((m) => m.index!).find((i) => !NOT_THIS.test(text.slice(Math.max(0, i - 50), i)))
  if (t !== undefined) hits.push({ at: t, type: 'Term life', named: '' })
  if (!hits.length) return { type: '', named: '' }
  hits.sort((a, b) => a.at - b.at)
  let first = hits[0]
  if (first.type === 'Whole life') {
    const inv = hits.find((h) => (h.type === 'Universal life' || h.type === 'Investment-linked') && h.at - first.at < 120)
    if (inv) first = inv
  }
  // A mortgage (reducing) term plan says "term plan" too: the mortgage words win when they come with it.
  if (first.type === 'Term life') {
    const m = hits.find((h) => h.type === 'Mortgage cover' && Math.abs(h.at - first.at) < 40)
    if (m) first = m
  }
  return { type: first.type, named: first.named }
}

/** Empty for a term plan (or when the document does not say); else the kind of plan as the document names it. */
export function planKind(doc: ReadDoc): string {
  const p = planType(doc)
  return p.type && p.type !== 'Term life' ? p.named : ''
}

// ---------------------------------------------------------------------------------------------------------------
// Product Summary
// ---------------------------------------------------------------------------------------------------------------

/** Labels that start a fact in a Product Summary (at the start of a line or a table cell). First match wins. */
export const FACT_RULES: { key: string; re: RegExp }[] = [
  { key: 'uw', re: /^(?:type of )?underwriting(?: requirements?| type)?\b/i },
  { key: 'premTerm', re: /^(?:premium (?:payment |paying )?term|premium payment options?|premium payment (?:period|duration)|premiums? (?:are )?payable (?:for|until))\b/i },
  { key: 'guaranteed', re: /^(?:are (?:the )?premium rates? guaranteed\??|premium rates?(?: guarantee)?|guaranteed premiums?|premiums? guarantee)\b/i },
  { key: 'modes', re: /^(?:(?:premium )?payment (?:modes?|frequenc(?:y|ies))|premium (?:modes?|frequenc(?:y|ies))|modes? of (?:premium )?payments?|frequency of (?:premium )?payments?)\b/i },
  { key: 'coverTo', re: /^(?:maturity date|choice of (?:coverage|policy) terms?|(?:coverage|policy) term options?|policy term|coverage term|cover(?:age)? (?:until|up to|period|duration)|term of (?:cover|policy)|expiry age|maturity age|coverage(?=\s*(?::|$))|period of (?:cover|insurance)|policy (?:period|duration))\b/i },
  { key: 'eci', re: /^(?:early(?:[- ]stage)? critical illness|multi[- ]?stage critical illness|eci)\b/i },
  { key: 'ci', re: /^(?:critical illness|dread disease|ci)(?: benefit| cover| rider)?\b/i },
  { key: 'tpd', re: /^(?:total (?:and|&) permanent disability|tpd)(?: benefit| cover)?\b/i },
  // "TI Benefit" as a heading, in documents that shorten terminal illness to TI (Manulife).
  { key: 'ti', re: /^(?:terminal illness(?: benefit)?|ti benefit)\b/i },
  { key: 'ad', re: /^accidental death(?: benefit)?\b/i },
  { key: 'death', re: /^death(?: benefit)?\b/i },
  { key: 'conversion', re: /^(?:conversion (?:option|privilege|benefit)|option to convert|guaranteed convert(?:ibility|ible) option|(?:what is (?:the )?)?['‘’"]?guaranteed conversion['‘’"]?(?: option)?)/i },
  { key: 'renew', re: /^(?:renewa(?:l|bility)(?: option| privilege)?|guaranteed renewab\w*(?: option)?|can i renew)/i },
  { key: 'inc', re: /^(?:guaranteed (?:insurability|issuance) option(?: for life stage events?)?|guaranteed insurability|can i increase the sum (?:insured|assured)|life (?:event|stage) (?:option|benefit)|increase (?:in )?cover)/i },
  { key: 'invest', re: /^(?:investment (?:component|element|feature)s?|participating|is this a participating)/i },
  { key: 'cash', re: /^(?:cash value|surrender value|cash (?:and|&) surrender value)s?\b/i },
  // Facts of other plan types (universal life, investment-linked, endowment, health, accident, disability).
  { key: 'minRate', re: /^(?:guaranteed minimum crediting (?:interest )?rate|minimum guaranteed crediting (?:interest )?rate)\b/i },
  { key: 'account', re: /^(?:policy|account) value\b/i },
  { key: 'surrCharge', re: /^surrender charges?\b/i },
  { key: 'funds', re: /^(?:fund (?:choices?|options?|selection)|choice of funds|available funds|investment funds?)\b/i },
  { key: 'bonus', re: /^(?:(?:reversionary|terminal|non-guaranteed|cash) )?bonus(?:es)?\b/i },
  { key: 'maturity', re: /^maturity benefit\b/i },
  { key: 'payout', re: /^(?:income (?:payout|benefit)s?|monthly income(?: benefit)?|lifetime income benefit|annuity (?:payouts?|income|payments?)|retirement income(?: benefit)?|payout (?:options?|period))\b/i },
  { key: 'hospital', re: /^(?:hospital(?:isation)?(?: and surgical)? benefits?|ward (?:class|entitlement)|room and board|inpatient (?:hospital )?benefits?)\b/i },
  { key: 'deduct', re: /^(?:deductibles?(?: and co-?insurance)?|co-?insurance)\b/i },
  { key: 'paBen', re: /^(?:accidental medical (?:expenses?|reimbursement)|medical expenses? (?:due to|from) (?:an )?accident|fractures?(?: benefit)?)\b/i },
  { key: 'income', re: /^(?:monthly (?:disability )?(?:income )?benefit|disability income benefit)\b/i },
  { key: 'dist', re: /^(?:total )?distribution cost/i },
  { key: 'fees', re: /^(?:(?:other )?(?:fees(?: and charges)?|charges)|premium charges?)\b/i },
  { key: 'freelook', re: /^(?:free[- ]?look(?: period)?|right to cancel(?: the policy)?|cancellation rights?|cooling[- ]off(?: period)?)\b/i },
  { key: 'grace', re: /^grace(?: period)?\b/i },
  { key: 'reinstate', re: /^reinstate(?:ment)?\b/i },
  { key: 'excl', re: /^(?:main |key |general )?exclusions?\b/i },
  { key: 'special', re: /^special provisions?\b/i },
  { key: 'consider', re: /^(?:important (?:considerations|notes?|things to note)|things to note)\b/i },
]

/** Labels for the record's own fields. */
const REC = {
  name: /^(?:product|plan|policy) name\b/i,
  insurer: /^(?:name of )?(?:insurer|insurance company|life insurance company|issued by|underwritten by)\b/i,
  age: /^(?:entry ages?|age at entry|issue ages?|entry age limits?|eligible (?:entry )?ages?|minimum and maximum entry age|eligibility (?:entry )?age|eligibility(?=\s*\(\s*(?:age|anb|alb)\b)|age (?:at|of) (?:entry|inception|issue)|age limits?|entry age range|age range)\b/i,
  ageMin: /^(?:minimum|min\.?) (?:entry|issue) age\b/i,
  ageMax: /^(?:maximum|max\.?) (?:entry|issue) age\b/i,
  sa: /^(?:sum (?:assured|insured)(?: limits?| range)?|coverage amount|benefit amount|amount of (?:cover|coverage|insurance)|cover(?:age)? limits?|face amount)\b/i,
  saMin: /^(?:minimum|min\.?) sum (?:assured|insured)\b/i,
  saMax: /^(?:maximum|max\.?) sum (?:assured|insured)\b/i,
  currency: /^(?:policy |plan )?currenc(?:y|ies)(?: available| options?)?\b/i,
  residency: /^(?:who can apply|residency(?: requirements?)?|eligibility|eligible (?:applicants|persons)|nationality(?:\s*\/\s*residen(?:ce|cy))?|residence|citizenship)\b/i,
}
const ALL_LABELS = [...FACT_RULES.map((r) => r.re), ...Object.values(REC)]

/** A piece that is only a heading of the document ("Product Summary", "Benefits"), not a fact. */
const NOISE = /^(?:product summary|benefits?|page \d+(?: of \d+)?|\d+|note:?)$/i
/** Sub-headings inside a benefit's box: skipped when looking for its text. */
const SUBHEAD = /^(?:what we pay(?:\s+what we do not pay)?|what we do not pay|your (?:guaranteed )?benefits?\s*\*?)$/i
const NEGATIVE = /^(?:no|nil|none|n\.?a\.?|not (?:applicable|available|covered|included|offered)|not provided)\b|\bnot (?:covered|included|available|offered)\b/i

interface Hit { value: string; page: number }

const LIST_MARK = /^\(?\d{1,2}[.)]\s+|^\d{1,2}\.\d{1,2}\.\s+|^[a-z][.)]\s+|^[ivx]{1,4}[.)]\s+/i
function rawPieces(l: Line) { return l.text.split(/\s{2,}|\s+[|•]\s+/).map((x) => x.trim()).filter(Boolean) }
const clean = (x: string) => x.replace(/^[\s•\-–*·]+/, '').replace(LIST_MARK, '').trim()
function pieces(l: Line) { return rawPieces(l).map(clean).filter(Boolean) }
const isLabel = (l: Line) => ALL_LABELS.some((r) => pieces(l).some((p) => r.test(p)))
/** A piece that is only a label (a heading or a table's label cell), nothing after it but a bracket or "Benefit". */
export function labelPiece(x: string): boolean {
  const t = clean(x)
  return ALL_LABELS.some((re) => { const m = t.match(re); return !!m && /^\s*(?:\([^)]{1,40}\))?\s*(?:benefits?|\(s\))?\s*[:?]?\s*$/i.test(t.slice(m[0].length)) })
}

/** Chinese, Japanese or Korean words beside the English ones ("Entry Age 投保年龄"): left out, so the English label
 *  reads as it would alone. */
const CJK = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF01-\uFF60\u3000-\u303F]+/g

/** A row of labels with their values in the row under it ("Entry age (ANB) | Policy term | Currency" over
 *  "1 - 70 | To age 100 | SGD, USD", or cards side by side, each a label over its value): made into one line per
 *  label, "Entry age (ANB): 1 - 70", which the label rules read. Only when at least two and at least half of the row's pieces
 *  are known labels (none ending in ":", a label | value row), the others are short headings with no numbers, and the row under it has the same number of pieces,
 *  none a label. */
export function labelRows(lines: Line[]): Line[] {
  const out: Line[] = []
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], next = lines[i + 1]
    const ps = rawPieces(l)
    if (next && next.page === l.page && ps.length >= 2) {
      const ns = rawPieces(next)
      const known = ps.filter(labelPiece).length
      const short = ps.every((x) => x.length <= 40 && x.split(/\s+/).length <= 6 && !/\d/.test(x.replace(/\([^)]*\)/g, '')) && !/[.;]$/.test(x))
      if (ns.length === ps.length && known >= 2 && known * 2 >= ps.length && short && !ps.some((x) => /:\s*$/.test(x)) && !ns.some(labelPiece)) {
        ps.forEach((x, k) => out.push({ page: l.page, text: `${clean(x)}: ${ns[k]}` }))
        i++
        continue
      }
    }
    out.push(l)
  }
  return out
}
/** A question used as a heading ("Can I renew my policy?"). */
const QUESTION = /^(?:can|what|is|are|will|how|when|do|does)\b/i
const BULLET = /^[•·▪]/
const ITEM = /^[-–]\s*/
const HEADING = /^\d{1,2}(?:\.\d{1,2})*\.\s+\S/
/** A sentence cut off just before a number ("before reaching age" / "80."). */
const WANTS_NUMBER = /\b(?:age|ages|of|than|to|on page|page|is|are|at|by|within|up to)$/i
/** A table value cut off mid-phrase: it ends in a small word ("... pay the", "... pay the TI") or a lower-case word.
 *  A value ending in a capitalised word ("Pelican Term Flex") is whole: the next row is another label's. */
const WRAPS = /\b(?:the|a|an|of|to|and|or|in|for|with|by|our|your|The|A|An|Of|To|And|Or)(?:\s+[A-Z]{1,4})?\s*$|(?:^|\s)[a-z][a-z'’-]*$/
const DANGLING = /\b(?:the|a|an|and|or|of|to|from|with|by|last|first)$/i
const ends = (s: string) => /[.!?;]["”’)]?$/.test(s)
const joinText = (a: string, b: string) => (!a ? b : /[A-Za-z]-$/.test(a) && /^[a-z]/.test(b) ? a + b : `${a} ${b}`)

/** The value after a label: the rest of the line, else the next line(s) up to the next label. A label counts
 *  only when it stands alone (a heading or a table cell) or is followed by a colon, so words in the middle of
 *  a paragraph ("contact the insurer directly") are not read as labels. A value that wraps onto the next lines
 *  (a sentence that has not ended, or a list after "...:") is read on to its end. */
function find(lines: Line[], re: RegExp, used: Set<number>, ok?: (h: Hit) => boolean): Hit | null {
  for (let i = 0; i < lines.length; i++) {
    if (used.has(i)) continue
    const raw = rawPieces(lines[i])
    // A table's heading row with no figures ("End of Policy  Annualized Basic Premiums  ...  DEATH BENEFIT  SURRENDER VALUE"
    // over a PI's illustration, when a whole PI is uploaded): its labels are column names, not facts.
    if (raw.length >= 4 && !/\d/.test(lines[i].text) && raw.filter((x) => ALL_LABELS.some((r) => r.test(clean(x)))).length >= 2) continue
    for (let j = 0; j < raw.length; j++) {
      let part = clean(raw[j])
      let m = part.match(re)
      // A table row whose label wraps onto the next line, under itself: "Right to cancel | You have the right ..." then
      // "the policy", or "Premium payment | ..." then "options". The two halves are read as one label.
      let wrap: string[] | null = null
      const next = lines[i + 1]
      if (j === 0 && raw.length === 2 && next && next.page === lines[i].page && !used.has(i + 1) && part.length <= 30 && !/[.:;?]$/.test(part)) {
        const np = rawPieces(next)
        const tail = clean(np[0] ?? '')
        if (tail && tail.length <= 30 && np.length <= 2 && /^[A-Za-z(][A-Za-z ()\-/&]*$/.test(tail) && tail.split(' ').length <= 3) {
          const both = `${part} ${tail}`
          const m2 = both.match(re)
          // Only when the whole of both halves is the label, and it reads better than the first half alone.
          if (m2 && m2[0].length > part.length && /^\s*(?:benefits?|\(s\)|\([^)]{1,40}\))?\s*$/i.test(both.slice(m2[0].length)) && (!m || m[0].length < part.length)) { part = both; m = m2; wrap = np.slice(1).map(clean) }
        }
      }
      if (!m) continue
      const after = part.slice(m[0].length)
      // "Terminal Illness (“TI”) Benefit": a short name in brackets, then "Benefit", still ends the label.
      // A table cell a scan reads with a stray dot ("Death benefit.  100% of ...") is still the label alone.
      let alone = /^\s*(?:\([^)]{1,40}\)\s*)?(?:benefits?|\(s\))?\s*[:?]?\s*$/i.test(after) || (j + 1 < raw.length && /^\s*(?:benefits?)?\s*\.$/i.test(after))
      // A question heading, maybe running onto the next line: "Can I increase the sum insured ... a / life event?"
      let skip = 0
      if (!alone && QUESTION.test(part) && j === raw.length - 1) {
        if (/\?\s*$/.test(part)) alone = true
        else if (lines[i + 1] && lines[i + 1].page === lines[i].page && /\?\s*$/.test(lines[i + 1].text) && lines[i + 1].text.length < 60) { alone = true; skip = 1 }
      }
      if (!alone && !/^\s*(?:\([^)]{1,40}\))?\s*[:–=]/.test(after)) continue
      // A numbered list of illnesses or benefits: the next piece is another item, not this one's value.
      if (alone && raw[j + 1] && LIST_MARK.test(raw[j + 1]) && clean(raw[j + 1]).length < 40) continue
      if (LIST_MARK.test(raw[j]) && raw.filter((x) => LIST_MARK.test(x)).length > 1) continue
      let rest = (alone ? raw.slice(j + 1).map(clean).join(' ') : after.replace(/^\s*(?:\([^)]{1,40}\))?\s*[:–=]/, '') + ' ' + raw.slice(j + 1).map(clean).join(' '))
        .replace(/^[\s:–\-=?]+/, '').trim()
      const cell = alone && j + 1 < raw.length   // label | value on one line (a table row)
      // Two labels side by side ("PREMIUM PAYMENT TERM  PAYMENT FREQUENCY"): the next piece is another label, not a value.
      if (cell && labelPiece(raw[j + 1])) continue
      const colon = /:\s*$/.test(part)
      let k = i + 1 + skip
      let list = false, bare = false
      const mine = [i]
      for (let s = 0; s < skip; s++) mine.push(i + 1 + s)
      if (wrap) { if (wrap.length) rest = joinText(rest, wrap.join(' ')); mine.push(k); k++ }
      while (!rest && k < lines.length && k <= i + 3 + skip && lines[k].page === lines[i].page) {
        const t = lines[k].text.trim()
        // The next label ends the search; a sentence that only starts with label words ("Premium rates are guaranteed
        // for ...", under the heading "Premium rates") is the value.
        if (isLabel(lines[k]) && !(rawPieces(lines[k]).length === 1 && !labelPiece(t) && !/^[^:]{1,40}:/.test(t) && t.split(/\s+/).length >= 5)) break
        // "What We Do Not Pay" first under a heading: the exclusions (or, on a scan, another column's), not the value;
        // the heading's own text may follow them ("(Applicable to ...)", "What is it? ...").
        if (/^what we do not pay$/i.test(t)) {
          let o = k + 1
          while (o < lines.length && o <= k + 8 && lines[o].page === lines[i].page && !/^(?:\(applicable\b|what is it\?)/i.test(lines[o].text.trim())) o++
          if (o < lines.length && o <= k + 8 && lines[o].page === lines[i].page) { rest = clean(lines[o].text.trim()).replace(/^what is it\?\s*/i, ''); mine.push(o); k = o + 1; continue }
          break
        }
        k++
        if (SUBHEAD.test(t) || NOISE.test(clean(t)) || /^(?:for the full list|please refer|refer to)\b/i.test(t)) continue
        // "Choice of coverage term:" then "- of 5 years ..." items: the items are the value.
        if (colon && ITEM.test(t)) list = true
        // The same list on a scan that lost the dashes ("of 5 years ...", "to Age 99."): it ends at a full stop.
        else if (colon && /^of\s+\d/i.test(t)) list = bare = true
        rest = clean(t).replace(/^what is it\?\s*/i, '')
        mine.push(k - 1)
      }
      if (!rest || NOISE.test(rest)) continue
      // A value that starts mid-sentence (lower case or punctuation) belongs to some other text.
      if (!list && /^[a-z.,;)&/]/.test(rest)) continue
      if (list) rest = rest.replace(/^of\s+/i, '')
      // Read on while the sentence (or the list) goes on.
      let bullets = false, numberedList = false
      for (let n = 0; n < 6 && k < lines.length && lines[k].page === lines[i].page && rest.length < 240; n++, k++) {
        const t = lines[k].text.trim(), ps = rawPieces(lines[k])
        // "(Applicable to Policy Term of 5 years and 10 years only)" then "What is it?  This option allows ...".
        if (/^\(.*\)$/.test(rest) && /^what is it\?/i.test(t)) { rest = joinText(rest, t.replace(/^what is it\?\s*/i, '')); mine.push(k); continue }
        // "... before reaching age" / "80. We'll only ...": a number that ends the sentence, not a numbered heading.
        // "... from the latest of the Issue Date ... and the last" / "Reinstatement Date (if any), then ...": a sentence cut
        // off after "the" or "and" goes on, even when the next line starts with a word that is also a label.
        const numGoesOn = (WANTS_NUMBER.test(rest) && /^\d{1,3}(?:\.\d+)?[.,;]?(?:\s|$)/.test(t)) || (!list && DANGLING.test(rest) && ps.length === 1 && !HEADING.test(t) && !BULLET.test(t) && !ITEM.test(t))
        // "... offers two premium payment options:" then "1. Single Premium ..." / "2. Planned premiums ...": a numbered
        // list right after a colon is the value, not the next headings.
        const numbered = /^\d{1,2}[.)]\s+\S/.test(t) && ps.length === 1
        if (!list && !bullets && numbered && (/:$/.test(rest) || numberedList)) { numberedList = true; rest = joinText(rest, t); mine.push(k); continue }
        if (numberedList) {
          if (ps.length === 1 && /^[a-z(]/.test(t)) { rest = joinText(rest, t); mine.push(k); continue }
          break
        }
        if (!numGoesOn && (isLabel(lines[k]) || HEADING.test(t) || SUBHEAD.test(t) || QUESTION.test(t) && /\?/.test(t))) break
        if (numGoesOn) { rest = joinText(rest, t); mine.push(k); continue }
        // "The Death Benefit is the higher of:" then bullets: the bullets are the value.
        if (!list && (bullets || /:$/.test(rest)) && BULLET.test(t)) { bullets = true; rest = joinText(rest, clean(t)); mine.push(k); continue }
        if (bullets) {
          if (ps.length === 1 && /^[a-z]/.test(t)) { rest = joinText(rest, t); mine.push(k); continue }
          break
        }
        if (list) {
          if (BULLET.test(t) || (bare && /\.$/.test(rest))) break
          if (ITEM.test(t)) { rest = joinText(rest, clean(t).replace(/^of\s+/i, '')); mine.push(k); continue }
          if (ps.length > 1) break
          rest = joinText(rest, t); mine.push(k); continue
        }
        if (ends(rest) || BULLET.test(t) || ITEM.test(t)) break
        if (cell) {
          // The label cell and the value cell both wrap: "Terminal Illness  100% ... terminal" / "benefit  illness and ...",
          // or "Terminal illness (TI)  ... we may pay the TI" / "Benefit  Benefit in a lump sum ...".
          if (ps.length === 2 && ps[0].length <= 30 && (/^[a-z]/.test(ps[1]) || /^[A-Za-z]+(?: [A-Za-z]+)?$/.test(ps[0]) && WRAPS.test(rest) && !/[.:;]$/.test(rest))) { rest = joinText(rest, ps[1]); mine.push(k); continue }
          // The value wraps onto a short line ("... on page" / "23.") or one that opens with a bracket ("(less any Policy Loan):").
          if (ps.length === 1 && (/^[a-z]/.test(ps[0]) || /^\d[\d,.]*[.;]?$/.test(ps[0]) || /^\(/.test(ps[0]))) { rest = joinText(rest, ps[0]); mine.push(k); continue }
          break
        }
        if (ps.length > 1) break
        rest = joinText(rest, t); mine.push(k)
      }
      // A long paragraph: keep its first sentence or two.
      if (rest.length > 240) rest = rest.slice(0, 240).replace(/\s+\S*$/, '') + '…'
      // A hit the caller finds too thin (a label in a diagram): the search goes on to the next place it is written.
      if (ok && !ok({ value: rest, page: lines[i].page })) continue
      for (const x of mine) used.add(x)
      return { value: rest, page: lines[i].page }
    }
  }
  return null
}

/** The document as running text, one paragraph per bullet or list item, for the facts said in a sentence. */
export function sentencesOf(lines: Line[]): { s: string; page: number }[] {
  const out: { s: string; page: number }[] = []
  let cur = '', page = 0
  const flush = () => { if (cur) for (const s of cur.split(/(?<=[.!?])\s+(?=[A-Z(])/)) out.push({ s: s.trim(), page }); cur = '' }
  for (const l of lines) {
    const t = l.text.trim()
    if (!t) continue
    const ps = rawPieces({ ...l, text: t.replace(/^[•·▪\-–]\s*/, '') })
    if (BULLET.test(t) || ITEM.test(t) || HEADING.test(t) || l.page !== page || ps.length > 1) flush()
    if (!cur) page = l.page
    cur = joinText(cur, ps.length > 1 ? ps.map(clean).join('  ') : clean(t))
    if (ps.length > 1) flush()
  }
  flush()
  return out
}

/** A question used as a heading, with its answer under it ("How old must the insured be?" / "Between 19 and 60 ..."):
 *  Product Summaries written as questions and answers. */
export interface Qa { q: string; a: string; page: number }
const ASKS = /^(?:what|who|how|when|where|which|why|is|are|can|could|does|do|will|would|should|if|in what|for how|at what)\b/i
export function questionsOf(lines: Line[]): Qa[] {
  const out: Qa[] = []
  const isQ = (t: string) => /\?\s*$/.test(t) && ASKS.test(clean(t)) && t.split(/\s+/).length <= 16
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].text.trim()
    if (!isQ(t)) continue
    let a = ''
    for (let k = i + 1; k < lines.length && k <= i + 7 && lines[k].page === lines[i].page; k++) {
      const n = lines[k].text.trim()
      if (isQ(n) || HEADING.test(n)) break
      a = joinText(a, clean(n))
      if (a.length >= 240) break
    }
    if (a && !/^[a-z]/.test(a)) out.push({ q: clean(t), a: a.length > 240 ? a.slice(0, 240).replace(/\s+\S*$/, '') + '…' : a, page: lines[i].page })
  }
  return out
}
/** Which question asks for which value. First match wins, so the narrower questions come first. */
const QA_RULES: { key: string; re: RegExp }[] = [
  { key: 'age', re: /\bhow old\b|\b(?:entry|issue|eligible) ages?\b|\bage (?:limits?|range|at entry)\b|\bwhat ages?\b/i },
  { key: 'currency', re: /\bcurrenc(?:y|ies)\b/i },
  { key: 'sa', re: /\bhow much (?:cover|coverage|insurance)\b|\bsum (?:assured|insured)\b|\bamount of (?:cover|insurance)\b/i },
  { key: 'residency', re: /\bwho (?:can|may|is eligible to) (?:be insured|apply|buy|be covered)\b|\bwho is (?:this plan )?(?:for|eligible)\b/i },
  { key: 'premTerm', re: /\bhow long\b.*\bpay\b|\bpremium (?:payment )?term\b|\buntil when\b.*\bpay\b/i },
  { key: 'modes', re: /\bhow (?:often|frequently)\b.*\bpay\b|\b(?:payment|premium) (?:modes?|frequency)\b/i },
  { key: 'coverTo', re: /\bhow long\b.*\b(?:cover|covered|insured|protected)\b|\b(?:policy|coverage) term\b|\buntil (?:what age|when)\b.*\bcover/i },
  { key: 'guaranteed', re: /\bpremiums?(?: rates?)?\b.*\bguaranteed\b|\bguaranteed\b.*\bpremiums?\b/i },
  { key: 'ti', re: /\bterminal(?:ly)? ill/i },
  { key: 'tpd', re: /\bdisab(?:led|ility)\b/i },
  { key: 'eci', re: /\bearly(?:[- ]stage)? critical illness\b/i },
  { key: 'ci', re: /\bcritical illness\b|\bdread disease\b/i },
  { key: 'death', re: /\b(?:dies|die|death)\b/i },
  { key: 'cash', re: /\bcash value\b|\bsurrender value\b|\bsurrender\b.*\bget\b/i },
  { key: 'conversion', re: /\bconvert\b/i },
  { key: 'renew', re: /\brenew/i },
  { key: 'freelook', re: /\bcancel\b|\bfree[- ]?look\b|\bchange my mind\b/i },
  { key: 'grace', re: /\bmiss(?:ed)? (?:a |my )?premium\b|\bgrace period\b|\b(?:stop|don.t|do not|cannot) pay\b/i },
  { key: 'excl', re: /\bnot covered\b|\bexclusions?\b|\bwhat (?:is|are) excluded\b/i },
  { key: 'uw', re: /\bmedical (?:exam|examination|check|underwriting)\b|\bunderwriting\b|\bhealth questions?\b/i },
]
const qaFor = (qa: Qa[], key: string) => qa.find((x) => QA_RULES.find((r) => r.re.test(x.q))?.key === key) ?? null

/** A company's name as written on the page ("Issued by Tembusu Life Assurance Pte. Ltd.", "Product Summary |
 *  Bayfront Mutual Insurance Ltd"), without "Pte Ltd" and the like; '' when the piece is not a company's name. */
const COMPANY_END = /\b(?:(?:pte\.?\s*)?ltd|limited|berhad|bhd|company|corporation|inc)\.?\s*$/i
export function companyIn(x: string): string {
  const t = x.replace(/^(?:product summary\s*[|\-–·:]?\s*|(?:issued|underwritten|provided|offered) by\s+(?:the\s+)?)/i, '').trim()
  if (t.length > 70 || !COMPANY_END.test(t) || !/\b(?:life|assurance|insurance|mutual|takaful|insurers?)\b/i.test(t) || !/^[A-Z]/.test(t)) return ''
  return t.replace(/(?:[\s,]*(?:pte\.?|ltd\.?|limited|berhad|bhd\.?|\(.*?\)))+\s*$/i, '').trim()
}
function companyOnPage1(doc: ReadDoc): string {
  for (const l of (doc.pages[0]?.lines ?? []).slice(0, 12)) {
    for (const p of l.text.split(/\s{2,}|\s+[|·–]\s+|\s+-\s+/)) {
      const c = companyIn(p.trim())
      if (c) return c
    }
  }
  return ''
}

/** Facts of the other plan types (not term). */
const OTHER_PLAN_FACTS = new Set(['minRate', 'account', 'surrCharge', 'funds', 'bonus', 'maturity', 'payout', 'hospital', 'deduct', 'paBen', 'income'])

/** Facts a Product Summary often says in a sentence instead of under a label. Used only when no label was found. */
const SENTENCE_RULES: { key: string; re: RegExp }[] = [
  { key: 'guaranteed', re: /^(?:the )?premiums?(?: rates?)?\b[^.]{0,60}?\b(?:are|is|will be)\s+(?:level\s+(?:and|but)\s+)?(?:(?:are\s+)?not\s+)?guaranteed\b/i },
  { key: 'modes', re: /\b(?:premiums?\b[^.]{0,40}\b(?:pay|paid|payable)|(?:choose|choice|option) to pay)\b[^.]{0,30}\b(?:monthly|quarterly|half[- ]yearly|yearly|annually)\b[^.]*\b(?:monthly|quarterly|half[- ]yearly|yearly|annually)\b/i },
  { key: 'cash', re: /\b(?:no|not have any|does not have(?: any)?)\s+cash (?:surrender )?values?\b/i },
  { key: 'minRate', re: /\b(?:guaranteed minimum|minimum guaranteed) crediting (?:interest )?rate\b[^.]{0,20}?\b(?:is|of)\s+\d+(?:\.\d+)?\s*%/i },
  // "... available without medical underwriting.", "No medical examination is required."
  { key: 'uw', re: /\b(?:available|offered|issued) without (?:any )?(?:medical|full) (?:underwriting|examinations?)\b|\bno medical (?:underwriting|examinations?) (?:is|are) (?:required|needed)\b/i },
  // "Premium payments are flexible, subject to the premium requirements and limit."
  { key: 'premTerm', re: /\bpremium payments? (?:are|is) flexible\b/i },
  // "You will have a 61-day Grace Period during which ...", "A grace period of 30 days is given ..."
  { key: 'grace', re: /\b(?:\d{1,3}|thirty|sixty)[- ]days? grace period\b|\bgrace period (?:of|is) (?:\d{1,3}|thirty|sixty)(?: \(\d+\))? (?:calendar )?days\b/i },
  // "You may return the policy to us ... within 14 days after you receive the policy."
  { key: 'freelook', re: /\b(?:cancel|return) (?:the|this|your) policy\b[^.]{0,90}\bwithin (?:\d{1,2}|fourteen|twenty[- ]one|thirty) days\b/i },
  { key: 'account', re: /^(?:the |your )?(?:policy|account) value (?:at any time )?is the sum of\b/i },
]

export const ints = (s: string) => [...s.replace(/\b\d+\s*(?:days?|weeks?|months?)\b/gi, '0').matchAll(/\b(\d{1,3})\b/g)].map((m) => +m[1]).filter((n) => n <= 100)

/** "S$50,000", "5 million", "$1.5m", "100k" -> numbers in the text. */
export function amounts(s: string): number[] {
  const out: number[] = []
  for (const m of s.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(million|mil|mio|m\b|k\b|thousand)?/gi)) {
    // A misread number ("S$3,000,00" for S$3,000,000 in a blurred scan) is not a number: left out, never guessed.
    if (m[1].includes(',') && !/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(m[1].replace(/,$/, ''))) continue
    let n = Number(m[1].replace(/,/g, ''))
    if (!Number.isFinite(n)) continue
    const u = (m[2] ?? '').toLowerCase()
    if (u.startsWith('m')) n *= 1_000_000
    else if (u === 'k' || u === 'thousand') n *= 1000
    if (n >= 1000) out.push(n)
  }
  return out
}

const CURRENCY_CODES = ['SGD', 'USD', 'AUD', 'GBP', 'EUR', 'HKD']
export function currenciesIn(s: string): string[] {
  const found = new Set<string>()
  for (const c of CURRENCY_CODES) if (new RegExp(`\\b${c}\\b`).test(s)) found.add(c)
  if (/S\$|singapore dollars?/i.test(s)) found.add('SGD')
  if (/US\$|us dollars?|united states dollars?/i.test(s)) found.add('USD')
  if (/A\$|australian dollars?/i.test(s)) found.add('AUD')
  if (/£|pounds? sterling/i.test(s)) found.add('GBP')
  // Whole words only: "neurologist" and "Neuro-muscular" are not euros (FWD's summary).
  if (/€|\beuros?\b/i.test(s)) found.add('EUR')
  if (/HK\$|hong kong dollars?/i.test(s)) found.add('HKD')
  return CURRENCY_CODES.filter((c) => found.has(c))
}

export interface SummaryResult {
  /** The record fields found (only those found). */
  record: Partial<ProductRecord>
  /** Facts found, each with the page it is on. */
  facts: Record<string, { v: string; page: number }>
  /** Plain-English names of what was filled in. */
  filled: string[]
  /** Things to check about what was read. */
  notes: string[]
  /** Empty for a term plan; else the kind of plan the document says it is ("Indexed Universal Life"). */
  kind: string
  /** The plan type (families.ts key) the document says it is; '' when it does not say. */
  planType: string
}

/** "(Regular Pay)" and the like after a plan's name: how it is paid, not part of the name. */
const PAY_SUFFIX = /\s*\((?:regular|single|limited|annual|monthly)\b[^)]*(?:pay|ay|premium)[^)]*\)?\s*$/i
const nameOf = (s: string) => s.replace(PAY_SUFFIX, '').replace(/\s{2,}/g, ' ').trim()
/** "Page 1 of 8", also as a scan reads it ("Page 1 ·of 8", "Page 3.of 5", "Page 2 of 6."). */
const FOOTER_PAGE = /^page\s*\d+\s*[·.,]?\s*of\s*[.,]?\s*\d+\s*\.?$/i
/** A line that reads as a plan's or rider's name, not a sentence or an appendix heading. */
const titleLike = (x: string) => x.length >= 3 && x.length <= 60 && /^[A-Z0-9]/.test(x) && /[a-z]/i.test(x) && !/[:?]$/.test(x.trim()) &&
  x.trim().split(/\s+/).length <= 8 && !/^(?:appendix|annex|schedule|section|part|note|we|you|if|what|how|when|the)\b/i.test(x) && !/www\.|\.com/i.test(x)

/** The plan's name when the document has no "Product name" label: from a footer ("Genesis III | Product Summary",
 *  "Singlife Elite Term II (Regular Pay)  Page 1 of 8") or the title above or below "Product Summary" on page 1,
 *  but only a title that the document repeats (a name, not a slogan). */
function nameFromLayout(doc: ReadDoc, text: string): string {
  const lines = doc.pages.slice(0, 2).flatMap((p) => p.lines)
  for (const l of lines) {
    const m = l.text.match(/^(?:\d+\s*\|\s*)?(.{3,80}?)\s*\|\s*product summary\b/i)
    if (m) return nameOf(m[1])
  }
  const p1 = doc.pages[0]?.lines ?? []
  for (const l of p1) {
    const ps = rawPieces(l)
    const at = ps.findIndex((x) => FOOTER_PAGE.test(x))
    // The spelling most pages' footers give (a scan misreads some: "Term H" for "Term II").
    if (at > 0 && ps[at - 1].length <= 80) return sectionsOf(doc).get(doc.pages[0].page) || nameOf(ps[at - 1])
  }
  const ps = p1.slice(0, 15).map((l) => l.text.match(/^(?:product summary\s*(?:for|[:\-–])\s*(.+)|(.+?)\s*[:\-–]?\s*product summary)$/i)).find(Boolean)
  const n = ps?.[1] ?? ps?.[2]
  if (n && n.length < 80 && !companyIn(n)) return nameOf(n)
  const t = (i: number) => p1[i]?.text.trim() ?? ''
  const times = (c: string) => text.toLowerCase().split(c.toLowerCase()).length - 1
  const at = p1.slice(0, 8).findIndex((l) => /^product summary$/i.test(l.text.trim()))
  if (at < 0) {
    // A title at the very top that the document repeats (in its footer or text): the plan's name.
    for (let i = 0; i < Math.min(3, p1.length); i++) {
      const x = t(i)
      if (x.length >= 4 && x.length <= 60 && rawPieces(p1[i]).length === 1 && !/product summary|www\.|\.com|^note|^page\b/i.test(x) && !companyIn(x) && !labelPiece(x) && !/[.:?]$/.test(x) && /[a-z]/.test(x) && times(nameOf(x)) >= 2) return nameOf(x)
    }
    return ''
  }
  const cands = [[at - 2, at - 1], [at - 1], [at + 1, at + 2], [at + 1]]
    .filter((ix) => ix.every((i) => i >= 0 && i < p1.length && i !== at && t(i).length <= 60 && !/www\.|\.com|^note/i.test(t(i))))
    .map((ix) => ix.map(t).join(' '))
  const ok = cands.filter((c) => c.length >= 4 && times(nameOf(c)) >= 3)
  return ok.length ? nameOf(ok.sort((a, b) => b.length - a.length)[0]) : ''
}

/** A Product Summary file often holds the base plan and then each rider's own summary. The name of the plan or
 *  rider each page is about: its "Product name" label, its footer, or the page before's. */
export function sectionsOf(doc: ReadDoc): Map<number, string> {
  const out = new Map<number, string>()
  const runs: { pages: number[]; spellings: string[] }[] = []
  let cur = ''
  for (const p of doc.pages) {
    let name = ''
    for (const l of p.lines) {
      const ps = rawPieces(l)
      const m = ps.length >= 2 && REC.name.test(clean(ps[0])) && clean(ps[0]).replace(REC.name, '').trim().length === 0 ? ps[1] : ''
      if (m) { name = m; break }
    }
    if (!name) {
      // The title just above or below "Product Summary" at the top of the page starts a new section.
      const top = p.lines.slice(0, 4).map((l) => l.text.trim())
      const at = top.findIndex((x) => /^product summary$/i.test(x))
      if (at >= 0) {
        const near = [top[at + 1], top[at - 1]].find((x) => x && titleLike(x))
        if (near) name = near
      }
    }
    // Else the name in the footer, beside "Page n of m".
    if (!name) for (const l of p.lines) {
      const ps = rawPieces(l)
      const at = ps.findIndex((x) => FOOTER_PAGE.test(x))
      if (at > 0 && ps[at - 1].length <= 80 && /[a-z]/i.test(ps[at - 1])) { name = ps[at - 1]; break }
    }
    // A scan spells the same name a little differently from page to page ("Term II", "Term Il", "Term H").
    if (name && !(cur && sameName(nameOf(name), cur))) { cur = nameOf(name); runs.push({ pages: [], spellings: [] }) }
    if (name) runs[runs.length - 1].spellings.push(nameOf(name))
    if (runs.length) runs[runs.length - 1].pages.push(p.page)
    else out.set(p.page, '')
  }
  // Each section takes the spelling most of its pages give (in the case it is first written in).
  for (const r of runs) {
    const n = new Map<string, number>()
    for (const x of r.spellings) n.set(x.toLowerCase(), (n.get(x.toLowerCase()) ?? 0) + 1)
    const top = [...n].sort((a, b) => b[1] - a[1])[0][0]
    const best = r.spellings.find((x) => x.toLowerCase() === top) ?? top
    for (const pg of r.pages) out.set(pg, best)
  }
  return out
}
/** OCR mixes up I, l, 1, | and H, and O and 0: such names are the same name. */
const nameKey = (a: string) => a.toLowerCase().replace(/[il1|!h]/g, 'i').replace(/0/g, 'o').replace(/[^a-z0-9]/g, '')
function nearlySame(a: string, b: string): boolean {
  if (a === b) return true
  if (Math.abs(a.length - b.length) > 2 || Math.min(a.length, b.length) < 10) return false
  // At most one letter different per 10 (edit distance).
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = row
  }
  return prev[b.length] <= Math.max(1, Math.floor(Math.min(a.length, b.length) / 10))
}
export const sameName = (a: string, b: string) => nearlySame(nameKey(nameOf(a)), nameKey(nameOf(b)))

/** Who can apply, from a document's words, as the record's choices. */
export function residencyOf(v: string): string[] {
  const r: string[] = []
  if (/citizens?/i.test(v)) r.push('Singapore citizen')
  if (/\bPRs?\b|permanent residen/i.test(v)) r.push('Singapore PR')
  if (/foreigner|pass holders?|employment pass|work pass|s pass|dependant/i.test(v)) r.push('Foreigner living in Singapore')
  if (/non[- ]residents?|overseas|outside singapore/i.test(v)) r.push('Non-resident')
  return r
}

/** The page lines a Product Summary is read from: two-column pages column by column (PDF pages with positions). */
export const summaryPages = (doc: ReadDoc): Page[] => (doc.kind === 'pdf' ? doc.pages.map((p) => ({ ...p, lines: p.items.length ? columnLines(p) : p.lines })) : doc.pages)

/** The lines the label rules read: Chinese (or other CJK) words beside English labels left out, a heading number a
 *  scan ran into its words ("2.6.Guaranteed") spaced out, "llness" read as "Illness", and rows of labels with their values under them made into
 *  "label: value" lines. */
export const summaryLines = (pages: Page[]): Line[] =>
  labelRows(pages.flatMap((p) => p.lines).map((l) => ({ ...l, text: l.text.replace(CJK, '').replace(/^(\d{1,2}(?:\.\d{1,2})*\.)(?=[A-Z])/, '$1 ').replace(/\b(terminal|critical)\s+[lI1|]{1,2}ness\b/gi, '$1 Illness').replace(/^[.,·]\s*(?=[A-Z])/, '').replace(/[ \t]+$/, '') })).filter((l) => l.text.trim()))

/** Puts "Rider (name): " in front of a fact found in a rider's own summary later in the same file. */
export function riderLabel(doc: ReadDoc, recordName: string): (page: number, v: string) => string {
  const sections = sectionsOf(doc)
  const base = sections.get(doc.pages[0]?.page ?? 1) || recordName || ''
  return (page, v) => {
    const s = sections.get(page) ?? ''
    return s && base && !sameName(s, base) && !sameName(s, recordName) ? `Rider (${s}): ${v}` : v
  }
}

/** A fact that says the cover is not there ("No", "Not covered"). */
export const isNegative = (v: string) => NEGATIVE.test(v.replace(/^Rider \([^)]*\):\s*/, ''))

/** A table row whose label is wrapped over two lines: "Minimum Sum | USD1,000,000" then "Assured" under the label. */
function wrapped(lines: Line[], first: RegExp, used: Set<number>): { value: string } | null {
  for (let i = 0; i + 1 < lines.length; i++) {
    if (used.has(i)) continue
    const raw = rawPieces(lines[i]).map(clean)
    if (raw.length < 2 || !first.test(raw[0]) || lines[i + 1].page !== lines[i].page) continue
    if (!/^(?:assured|insured)\b/i.test(clean(rawPieces(lines[i + 1])[0] ?? ''))) continue
    used.add(i)
    return { value: raw.slice(1).join(' ') }
  }
  return null
}

export function readSummary(doc: ReadDoc): SummaryResult {
  // Two-column pages are read column by column (PDF pages with positions only).
  const pages = summaryPages(doc)
  const cdoc: ReadDoc = { ...doc, pages }
  const lines = summaryLines(pages)
  const qa = questionsOf(lines)
  const text = lines.map((l) => l.text).join('\n')
  const used = new Set<number>()
  const record: Partial<ProductRecord> = {}
  const filled: string[] = []
  const notes: string[] = []
  const facts: SummaryResult['facts'] = {}
  const pt = planType(cdoc)
  const kind = pt.type && pt.type !== 'Term life' ? pt.named : ''

  // The plan's own fields come first, so their lines are not read as facts.
  const name = find(lines, REC.name, used)
  if (name) record.name = nameOf(name.value)
  else {
    const n = nameFromLayout(cdoc, text)
    if (n) record.name = n
  }
  if (record.name) filled.push('product name')
  const ins = find(lines, REC.insurer, used)
  const insurer = (ins && (detectInsurer(ins.value) || ins.value.replace(/(?:[\s,]*(?:pte\.?|ltd\.?|limited|berhad|\(.*?\)))+\s*$/i, '').trim())) || detectInsurer(text) || companyOnPage1(cdoc)
  if (insurer) { record.insurer = insurer; filled.push('insurer') }

  const qAge = qaFor(qa, 'age')
  const age = find(lines, REC.age, used) ?? (qAge && { value: qAge.a, page: qAge.page })
  const aMin = find(lines, REC.ageMin, used), aMax = find(lines, REC.ageMax, used)
  // Numbers in brackets are not ages ("15 days - 80 (Region 1S & Region 1)"), and the policy owner's ages are not
  // the insured person's ("Policy Owner: Individuals: Age 18 or above").
  const ageText = age ? age.value.split(/\b(?:policy ?owners?|policyholders?|proposers?|payors?)\b/i)[0].replace(/\([^)]*\)/g, ' ') : ''
  const ageNums0 = ints(ageText)
  // Several ranges, one per region or plan option ("15 days - 80", "15 days - 75"): the widest is taken, with a note
  // (Kumar, 26 Nov 2026: Genesis III's Issue Ages were left blank). Ages in days or months count as 0.
  const ranges = [...ageText.matchAll(/\b(\d{1,3})\s*(days?|weeks?|months?)?\s*(?:-|–|—|to)\s*(?:age\s*)?(\d{1,3})\b/gi)]
    .map((m) => [m[2] ? 0 : +m[1], +m[3]]).filter(([a, b]) => a < b && b <= 100)
  let ageNums = !aMin && !aMax && ageNums0.length > 2 ? [] : ageNums0
  if (!ageNums.length && !aMin && !aMax && ranges.length > 1) {
    ageNums = [Math.min(...ranges.map((r) => r[0])), Math.max(...ranges.map((r) => r[1]))]
    if (new Set(ranges.map((r) => r.join('-'))).size > 1) notes.push(`The document gives several entry age ranges (${ranges.map((r) => `${plain(r[0])} to ${plain(r[1])}`).join(', ')}), for example by region: the widest, ${plain(ageNums[0])} to ${plain(ageNums[1])}, was taken. Check this.`)
  }
  const min = aMin ? ints(aMin.value)[0] : ageNums[0]
  const max = aMax ? ints(aMax.value)[0] : ageNums.length > 1 ? ageNums[ageNums.length - 1] : undefined
  if (min != null && max != null && min < max) { record.entry_age_min = min; record.entry_age_max = max; filled.push('entry age') }

  const sMin = find(lines, REC.saMin, used) ?? wrapped(lines, /^(?:minimum|min\.?) sum$/i, used)
  const sMax = find(lines, REC.saMax, used) ?? wrapped(lines, /^(?:maximum|max\.?) sum$/i, used)
  const qSa = qaFor(qa, 'sa')
  const sa = !sMin || !sMax ? find(lines, REC.sa, used) ?? (qSa && { value: qSa.a, page: qSa.page }) : null
  const saNums = sa ? amounts(sa.value) : []
  const lo = sMin ? amounts(sMin.value)[0] : saNums[0]
  const hi = sMax ? amounts(sMax.value)[0] : saNums.length > 1 ? saNums[saNums.length - 1] : undefined
  if (lo != null) { record.sa_min = lo; filled.push('minimum sum assured') }
  if (hi != null && (lo == null || hi > lo)) { record.sa_max = hi; filled.push('maximum sum assured') }

  const sentences = sentencesOf(lines)
  const cur = find(lines, REC.currency, used)
  const qCur = qaFor(qa, 'currency')
  let curs = cur ? currenciesIn(cur.value) : qCur ? currenciesIn(qCur.a) : []
  if (!curs.length) curs = currencySentence(sentences)
  if (!curs.length && onlySgd(text)) {
    curs = ['SGD']
    notes.push('The document does not name the policy currency; every amount in it is in S$, so SGD was taken. Check this.')
  }
  if (curs.length) { record.currencies = curs; filled.push('policy currencies') }

  const qRes = qaFor(qa, 'residency')
  const res = find(lines, REC.residency, used) ?? (qRes && { value: qRes.a, page: qRes.page })
  if (res) {
    const r = residencyOf(res.value)
    if (r.length) { record.residency = r; filled.push('who can apply') }
  }
  if (/direct purchase insurance/i.test(text)) { record.dpi = true; filled.push('Direct Purchase Insurance') }
  if (/\boffshore\b/i.test(text) && !/\bonshore\b/i.test(text)) { record.jurisdiction = 'Offshore'; filled.push('offshore') }

  // Facts. A fact found in a rider's own summary (later in the same file) says which rider it is from.
  const from = riderLabel(cdoc, record.name ?? '')
  for (const r of FACT_RULES) {
    // The other plan types' labels also turn up in diagrams ("Account Value" / "Less  Less", "Surrender Charge" /
    // "(decreasing)"): their value must read as a phrase (three words or more) or hold a number, else the next
    // place the label is written is tried.
    const phrase = (x: Hit) => (x.value.match(/[A-Za-z]{2,}/g)?.length ?? 0) >= 3 || /\d/.test(x.value)
    // "Maturity date" is also written in diagrams of index segments: as a fact it says how long the cover lasts.
    const lasts = (x: Hit) => /\b(?:age|years?|lifetime|whole (?:of )?life|no maturity|terms?)\b/i.test(x.value) && !/^\(?[\d,.]+\)/.test(x.value)
    const h = find(lines, r.re, used, r.key === 'coverTo' ? lasts : OTHER_PLAN_FACTS.has(r.key) || r.key === 'fees' ? phrase : undefined)
    if (h) facts[r.key] = { v: from(h.page, h.value), page: h.page }
  }
  // Questions as headings ("Can I cancel the policy?"), for the facts no label gave.
  for (const r of QA_RULES) {
    if (facts[r.key] || !FACT_RULES.some((f) => f.key === r.key)) continue
    const h = qaFor(qa, r.key)
    if (h) facts[r.key] = { v: from(h.page, h.a), page: h.page }
  }
  for (const r of SENTENCE_RULES) {
    // A rate given as a definition ("Minimum interest rate used to ... shown in the Policy Schedule") gives way to a
    // sentence that states it ("The Guaranteed Minimum Crediting Rate is 2.00%").
    // Same for a free-look or grace period whose label gives no number of days ("You have the right to cancel the
    // policy within the Free-look Period") when a sentence gives it ("... within 14 days after you receive the policy").
    if (facts[r.key] && !(['minRate', 'freelook', 'grace'].includes(r.key) && !/\d/.test(facts[r.key].v))) continue
    const h = sentences.find((x) => r.re.test(x.s) && x.s.length <= 300)
    // The tail of a wrapped table label can sit in front of the sentence ("the policy  You may return ..."): left out.
    if (h) facts[r.key] = { v: from(h.page, h.s.replace(/^[a-z][a-z ]{0,30}\s(?=[A-Z][a-z])/, '')), page: h.page }
  }
  const yes = (k: string) => !!facts[k] && !isNegative(facts[k].v)
  if (facts.tpd) record.has_tpd = yes('tpd')
  if (facts.ci || facts.eci) record.has_ci = yes('ci') || yes('eci')
  const n = Object.keys(facts).length
  if (n) filled.push(`${fmtNum(n)} fact${n === 1 ? '' : 's'}`)
  if (pt.type) filled.push(`plan type (${planLabel(pt.type)})`)
  else notes.push('The document does not say what kind of plan it is. Choose the plan type.')
  return { record, facts, filled, notes, kind, planType: pt.type }
}

const CUR_WORD = String.raw`(?:SGD|USD|AUD|GBP|EUR|HKD|S\$|US\$|singapore dollars?|us dollars?|united states dollars?|australian dollars?|pounds? sterling|euros?|hong kong dollars?)`
const NUM_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 }
/** "6 currency options are available: SGD, USD, GBP, EUR, AUD and HKD", "denominated in US currency",
 *  "available in SGD and USD". A stated number of currencies must match the list. */
function currencySentence(sentences: { s: string }[]): string[] {
  for (const { s } of sentences) {
    const m = s.match(/\b(\d|one|two|three|four|five|six|seven)?\s*(?:policy )?currency options? (?:are |is )?(?:available|offered)\s*(?:[:\-–]|in|for)?\s*(.+)$/i)
    if (m) {
      const c = currenciesIn(m[2].split(/[.;]/)[0])
      const want = m[1] ? Number(m[1]) || NUM_WORDS[m[1].toLowerCase()] : 0
      if (c.length && (!want || want === c.length)) return c
      continue
    }
    const d = s.match(/\b(?:denominated|issued) in (?:the )?(US|Singapore|SG|Australian|Hong Kong) (?:dollar )?currency\b/i)
    if (d) return [{ us: 'USD', singapore: 'SGD', sg: 'SGD', australian: 'AUD', 'hong kong': 'HKD' }[d[1].toLowerCase()]!]
    const a = s.match(new RegExp(String.raw`\b(?:policy|plan|product) (?:is )?(?:available|offered|denominated) (?:only )?in\s+(${CUR_WORD}(?:\s*(?:,|and|or)\s*${CUR_WORD})*)`, 'i'))
    if (a) return currenciesIn(a[1])
  }
  return []
}

/** Every amount in S$ (at least 3), no other currency named and the word "currency" not used at all (as a word:
 *  "occurrence" does not count, FWD's summary uses it often). */
function onlySgd(text: string): boolean {
  const n = (text.match(/S\$\s?\d|\bSGD\s?\d/g) ?? []).length
  return n >= 3 && !/\bcurrenc/i.test(text) && JSON.stringify(currenciesIn(text)) === '["SGD"]' && !/(?<![A-Z])\$\s?\d/.test(text.replace(/S\$/g, ''))
}

// ---------------------------------------------------------------------------------------------------------------
// Rate sheet
// ---------------------------------------------------------------------------------------------------------------

export interface RatesResult { rates: Rate[]; notes: string[]; error: string }

const num = (s: string | undefined) => {
  if (s == null) return NaN
  // A speck read as a full stop after a number in a scan ("167.") is not part of it.
  const t = s.replace(/[S$US,\s]/g, '').replace(/^\((.*)\)$/, '$1').replace(/^(\d+)\.$/, '$1')
  return /^\d+(?:\.\d+)?$/.test(t) ? Number(t) : NaN
}
const ageOf = (s: string | undefined) => {
  const m = (s ?? '').trim().match(/^(?:age\s*)?(\d{1,3})$/i)
  return m && +m[1] <= 100 ? +m[1] : null
}
const gender = (s: string): Rate['gender'] | '' => (/\bfemale|\bwomen|\bf\b/i.test(s) ? 'Female' : /\bmale|\bmen\b|\bm\b/i.test(s) ? 'Male' : '')
const smoker = (s: string): boolean | null => (/non[- ]?smok|\bns\b|\bnon\b/i.test(s) ? false : /smok|\bs\b/i.test(s) ? true : null)
const isCi = (s: string) => /critical|\bci\b|\beci\b|dread/i.test(s)

/** Per how much sum assured the sheet's rates are, from its text ("per S$1,000 sum assured"). */
function scaleTo1000(text: string): { f: number; note: string } {
  const m = text.match(/per\s+(?:every\s+)?(?:S\$|US\$|\$|SGD|USD)?\s*([\d,]+)\s*(?:of\s+)?(?:sum\s+(?:assured|insured)|SA|cover|coverage)?/i)
  const per = m ? Number(m[1].replace(/,/g, '')) : 1000
  if (!per || per === 1000) return { f: 1, note: m ? '' : 'The sheet does not say per how much cover its rates are, so they were read as per 1,000 of sum assured. Check this.' }
  return { f: 1000 / per, note: `The sheet's rates are per ${fmtNum(per)} of sum assured; they were converted to per 1,000.` }
}

/** Reads the premium rates table: one row per age, with columns for gender and smoker status (and the critical
 *  illness rider), or a long list with age, gender, smoker and rate columns. */
export function readRates(doc: ReadDoc): RatesResult {
  const banded = expandBands(doc.kind === 'pdf' ? rowsFromPages(doc.pages) : doc.rows)
  const rows = banded.rows
  const text = doc.pages.flatMap((p) => p.lines.map((l) => l.text)).join('\n')
  const { f, note } = scaleTo1000(text)
  const notes = note ? [note] : []
  if (banded.bands) notes.push(`The sheet gives one rate per age band (${banded.bands}): every age in a band was given that band's rate.`)
  const out = new Map<string, Rate>()
  const add = (r: Rate) => {
    const k = `${plain(r.age)}|${r.gender}|${r.smoker}`
    const was = out.get(k)
    if (!was) out.set(k, r)
    else if (r.ci_rate != null && was.ci_rate == null && was.rate === r.rate) was.ci_rate = r.ci_rate
    else dup = true
  }
  let dup = false
  const round = (n: number) => Math.round(n * f * 10000) / 10000

  // 1. A long list: age | gender | smoker | rate | (ci rate).
  const hi = rows.findIndex((r) => r.cells.some((c) => /^age/i.test(c)) && r.cells.some((c) => /gender|sex/i.test(c)) && r.cells.some((c) => /smok/i.test(c)))
  if (hi >= 0) {
    const h = rows[hi].cells.map((c) => c.toLowerCase())
    const col = (re: RegExp, not?: RegExp) => h.findIndex((c) => re.test(c) && !(not && not.test(c)))
    const a = col(/^age/), g = col(/gender|sex/), s = col(/smok/), ci = col(/critical|\bci\b|eci/), r = col(/rate|premium/, /critical|\bci\b|eci/)
    if (r >= 0) {
      for (const row of rows.slice(hi + 1)) {
        const age = ageOf(row.cells[a]), gg = gender(row.cells[g] ?? ''), ss = smoker(row.cells[s] ?? ''), rate = num(row.cells[r])
        if (age == null || !gg || ss == null || !(rate > 0)) continue
        const c = ci >= 0 ? num(row.cells[ci]) : NaN
        add({ age, gender: gg, smoker: ss, rate: round(rate), ci_rate: c > 0 ? round(c) : null })
      }
    }
  }

  // 2. A grid: age down the side, a column per gender and smoker status (headings can be on two rows).
  if (!out.size) {
    let i = 0
    while (i < rows.length) {
      const first = dataStart(rows, i)
      if (first < 0) break
      const ageCol = rows[first].cells.findIndex((c) => ageOf(c) != null)
      let width = rows[first].cells.length - ageCol - 1
      let end = first
      while (end < rows.length && ageOf(rows[end].cells[ageCol]) != null && rows[end].page === rows[first].page) end++
      // Two tables side by side ("17 ... | 47 ..."): an age again halfway along the row. Read the left one, then the right.
      const half = (width - 1) / 2
      const block = rows.slice(first, end)
      // The second age column must count up like the first ("Age | Premium | Age | Premium"), so a column of whole-number
      // rates is never taken for ages.
      const ages2 = block.map((r) => ageOf(r.cells[ageCol + 1 + half]))
      const sideBySide = Number.isInteger(half) && half >= 1 &&
        ages2.filter((a) => a != null).length >= block.length * 0.6 &&
        ages2.every((a, k) => a == null || k === 0 || ages2[k - 1] == null || a === ages2[k - 1]! + 1)
      if (sideBySide) width = half
      const labels = headerLabels(rows, first, ageCol, width, doc.kind, text, sideBySide)
      if (labels) {
        const parts = sideBySide
          ? [...block.map((r) => r.cells.slice(ageCol, ageCol + 1 + half)), ...block.map((r) => r.cells.slice(ageCol + 1 + half, ageCol + 2 + 2 * half))]
          : block.map((r) => r.cells.slice(ageCol))
        const got: Rate[] = []
        for (const cells of parts) {
          const age = ageOf(cells[0])
          if (age == null) continue
          const vals = cells.slice(1)
          labels.forEach((l, k) => {
            if (!l.g || l.s == null || l.ci) return
            const rate = num(vals[k])
            if (!(rate > 0)) return
            const ciK = labels.findIndex((x) => x.ci && x.g === l.g && x.s === l.s)
            const c = ciK >= 0 ? num(vals[ciK]) : NaN
            got.push({ age, gender: l.g, smoker: l.s, rate: round(rate), ci_rate: c > 0 ? round(c) : null })
          })
        }
        // A later table for ages already read (another policy term): left out as a whole, never mixed in.
        if (got.some((r) => out.has(`${plain(r.age)}|${r.gender}|${r.smoker}`))) dup = true
        else got.forEach(add)
      }
      i = Math.max(end, first + 1)
    }
  }

  // 3. Ages across the top ("Age next birthday | 18 | 19 | ..."), a row per gender and smoker status under them.
  if (!out.size) for (const r of acrossRates(rows, text)) add({ ...r, rate: round(r.rate), ci_rate: r.ci_rate == null ? null : round(r.ci_rate) })

  const rates = [...out.values()].sort((a, b) => a.age - b.age || a.gender.localeCompare(b.gender) || Number(a.smoker) - Number(b.smoker))
  if (dup) {
    const titles = [...new Set([...text.matchAll(/(?:policy|coverage|cover) term (?:to|until|of) (?:age )?\d{1,3}(?: years)?/gi)].map((m) => m[0].replace(/\s+/g, ' ')))]
    notes.push(titles.length > 1
      ? `The sheet has ${fmtNum(titles.length)} tables for the same ages, one per policy term (${titles.join('; ')}). Only the first, ${titles[0]}, was used; the others were left out.`
      : 'The sheet has more than one table for the same ages (for example one per policy term). Only the first table was used; the others were left out. Check it is the one you want.')
  }
  if (!rates.length) return { rates, notes, error: "Couldn't find a premium rates table (ages down the side, with columns for male/female and smoker/non-smoker). Paste the rates in by hand." }
  return { rates, notes, error: '' }
}

/** Rows that give an age band ("19 - 25", "26 to 30") with rates after it become one row per age in the band. */
function expandBands(rows: Row[]): { rows: Row[]; bands: string } {
  const out: Row[] = []
  const seen: string[] = []
  for (const r of rows) {
    const a = r.cells.findIndex(Boolean)
    const m = a >= 0 ? r.cells[a].match(/^(?:age\s*)?(\d{1,3})\s*(?:-|–|—|to)\s*(\d{1,3})$/i) : null
    const lo = m ? +m[1] : 0, hi = m ? +m[2] : 0
    if (!m || lo >= hi || hi > 100 || hi - lo > 20 || r.cells.slice(a + 1).filter((c) => num(c) > 0).length < 2) { out.push(r); continue }
    seen.push(`${plain(lo)} to ${plain(hi)}`)
    for (let age = lo; age <= hi; age++) out.push({ page: r.page, cells: [...r.cells.slice(0, a), String(age), ...r.cells.slice(a + 1)] })
  }
  return { rows: out, bands: seen.length >= 2 ? `${seen[0]}, ${seen[1]}${seen.length > 2 ? ', …' : ''}` : '' }
}

/** A table with the ages across the top: a heading row "Age ..." then whole ages counting up by one, and under it
 *  rows labelled with a gender and smoker status (and maybe critical illness) holding one rate per age. Several such
 *  tables (one per run of ages) can follow each other. A row whose label is unclear, or whose count of rates does not
 *  match the ages, is left out. */
function acrossRates(rows: Row[], text: string): Rate[] {
  const out: Rate[] = []
  for (let i = 0; i < rows.length; i++) {
    const c = rows[i].cells
    const head = c.findIndex((x) => /\bage\b|\banb\b|\balb\b/i.test(x))
    if (head < 0) continue
    const ages = c.slice(head + 1).map((x) => ageOf(x))
    if (ages.length < 5 || ages.some((a, k) => a == null || (k > 0 && a !== ages[k - 1]! + 1))) continue
    const oneSmoker = /non[- ]?smoker/i.test(text) && !/\bsmoker\b(?![\s-]*status)/i.test(text.replace(/non[- ]?smoker/gi, '')) ? false : null
    const got: { g: Rate['gender']; s: boolean; ci: boolean; vals: number[] }[] = []
    for (let k = i + 1; k < rows.length && k <= i + 8 && rows[k].page === rows[i].page; k++) {
      const label = rows[k].cells.slice(0, rows[k].cells.length - ages.length).join(' ')
      const vals = rows[k].cells.slice(-ages.length).map(num)
      // The next table's heading row, or a row that is not all rates, ends this table.
      if (/\bage\b|\banb\b|\balb\b/i.test(label) || rows[k].cells.length !== c.length || vals.some((v) => !(v > 0))) break
      const g = gender(label), sm = smoker(label) ?? oneSmoker
      if (!g || sm == null) continue
      got.push({ g, s: sm, ci: isCi(label), vals })
    }
    for (const row of got) {
      if (row.ci) continue
      const ci = got.find((x) => x.ci && x.g === row.g && x.s === row.s)
      ages.forEach((age, k) => out.push({ age: age!, gender: row.g, smoker: row.s, rate: row.vals[k], ci_rate: ci ? ci.vals[k] : null }))
    }
  }
  return out
}

/** The first row at or after `from` that starts a run of at least 2 rows: an age, then 2 or more rates. */
function dataStart(rows: Row[], from: number): number {
  const ok = (r?: Row) => {
    if (!r) return false
    const a = r.cells.findIndex((c) => ageOf(c) != null)
    return a >= 0 && r.cells.slice(0, a).every((c) => !c) && r.cells.slice(a + 1).filter((c) => num(c) > 0).length >= 2
  }
  for (let i = from; i < rows.length; i++) if (ok(rows[i]) && ok(rows[i + 1])) return i
  return -1
}

interface Col { g: Rate['gender'] | ''; s: boolean | null; ci: boolean }

/** What each rate column is, from the 1 to 3 heading rows above the data. */
function headerLabels(rows: Row[], first: number, ageCol: number, width: number, kind: ReadDoc['kind'], text: string, sideBySide = false): Col[] | null {
  const heads: string[][] = []
  for (let k = first - 1; k >= 0 && k >= first - 3; k--) {
    const r = rows[k]
    if (r.page !== rows[first].page && kind === 'pdf') break
    if (r.cells.filter((c) => num(c) > 0).length >= 2) break
    let cells: string[]
    if (kind === 'excel') {
      cells = r.cells.slice(ageCol + 1, ageCol + 1 + width)
      // Merged heading cells come out blank after the first: carry the heading across.
      for (let j = 1; j < cells.length; j++) if (!cells[j] && cells[j - 1] && j < width) cells[j] = cells[j - 1]
    } else {
      let c = r.cells.filter((x) => !/^age\b|next birthday|last birthday|^(?:next|last|birthday|anb|alb)$/i.test(x))
      if (!c.length) continue
      // Side-by-side tables repeat their headings: one copy is enough.
      if (sideBySide && c.length % 2 === 0 && c.slice(0, c.length / 2).join('|') === c.slice(c.length / 2).join('|')) c = c.slice(0, c.length / 2)
      // A top heading with fewer cells ("Male  Female" over four columns) spans the columns evenly.
      if (c.length < width && width % c.length === 0) cells = c.flatMap((x) => Array(width / c.length).fill(x))
      else if (c.length <= width) cells = [...Array(width - c.length).fill(''), ...c]
      else cells = c.slice(c.length - width)
    }
    heads.unshift(cells)
    if (heads.length >= 1 && cells.every((x) => gender(x) || smoker(x) != null || isCi(x))) {
      // Enough when the columns can all be told apart.
    }
  }
  if (!heads.length) return null
  const cols: Col[] = Array.from({ length: width }, (_, j) => {
    const l = heads.map((h) => h[j] ?? '').join(' ')
    return { g: gender(l), s: smoker(l), ci: isCi(l) }
  })
  // One smoker status for the whole sheet (said in its title).
  if (cols.every((c) => c.s == null)) {
    const s = /non[- ]?smoker/i.test(text) && !/\bsmoker\b(?![\s-]*status)/i.test(text.replace(/non[- ]?smoker/gi, '')) ? false : null
    if (s != null) cols.forEach((c) => { c.s = s })
  }
  return cols.some((c) => c.g && c.s != null && !c.ci) ? cols : null
}

// ---------------------------------------------------------------------------------------------------------------
// Rates as CSV (the record page's text box)
// ---------------------------------------------------------------------------------------------------------------
export const ratesCsv = (rates: Rate[]) =>
  ['age,gender,smoker,rate,ci_rate', ...rates.map((r) => [r.age, r.gender, r.smoker ? 'yes' : 'no', r.rate, r.ci_rate ?? ''].join(','))].join('\n')
