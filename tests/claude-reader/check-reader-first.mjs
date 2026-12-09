// Checks "reader first, Claude only for what it can't read" (web/src/lib/readerFirst.ts, Kumar 9 Dec 2026) and that
// saving a PI whose values Claude read teaches the reader (piTeach.learn), so the next PI of that layout needs no Claude.
// No Anthropic call: Claude's answer is made up here.
// Usage: node tests/claude-reader/check-reader-first.mjs [folder with the real Product Summaries]
//        (Node 22.18+, needs `npm ci` in web/; the folder is product-matrix/kb-real-summaries in the project files)
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const web = path.join(here, '../../web')
const require = createRequire(import.meta.url)
const pdfjs = await import(path.join(web, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs'))
const { extract, readWith } = await import(path.join(web, 'src/lib/piExtract.ts'))
const { learn, applyLearned } = await import(path.join(web, 'src/lib/piTeach.ts'))
const { piGaps, piRecognised, mergePi, summaryGaps, mergeSummary, financingGaps, mergeFinancing } = await import(path.join(web, 'src/lib/readerFirst.ts'))
const { readSummary } = await import(path.join(web, 'src/lib/kbExtract.ts'))
const { PI_A, PI_B, PI_C, ODD_PI } = require('../e2e/sample-pis.cjs')

let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('✓', m) } else { fail++; console.log('✗', m) } }
const quiet = async (fn) => { const w = console.warn, l = console.log; console.warn = () => {}; try { return await fn() } finally { console.warn = w; console.log = l } }
const read = (b) => quiet(() => readWith(pdfjs, b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)))
const claudeCells = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { value: v, page: 1, line: null, claude: true }]))

// ---------- PIs ----------
for (const [name, b] of [['PI_A', PI_A], ['PI_B', PI_B], ['PI_C', PI_C]]) {
  const e = extract(await read(b), name + '.pdf')
  ok(piGaps(e.found).length === 0 && piRecognised(e.found), `${name} (a layout the reader knows): recognised, Claude is not asked`)
}
const pages = await read(ODD_PI)
const own = extract(pages, 'odd.pdf')
const gaps = piGaps(own.found)
ok(!piRecognised(own.found) && gaps.includes('Annual Premium'), `a PI in a layout the reader doesn't know: not recognised (${gaps.join(', ')})`)

// Claude's reading, as fromClaude gives it (values in the reader's formats)
const CLAUDE = { insurer: 'Claude Test Life', policy_name: 'Test Term', currency: 'SGD', death_sa: '500000', policy_term: '30', premium_term: '30',
  annual_premium: '1234.50', total_premium: '37035.00', gender: 'Male' }
const m = mergePi(own.found, claudeCells(CLAUDE))
ok(m.found.annual_premium.value === '1234.50' && m.found.annual_premium.claude, 'Claude fills the cells the reader left blank, tagged Claude')

// Recognised = at least 4 of the 7 main values read by the reader's rules or taught places (a PI may never show some)
const v = (value, extra = {}) => ({ value, page: 1, line: 'x', ...extra })
ok(piRecognised({ insurer: v('A'), policy_name: v('B'), death_sa: v('1'), annual_premium: v('2') }), '4 of the 7 main values read: recognised (the rest stay for ops)')
ok(!piRecognised({ insurer: v('A'), policy_name: v('B'), death_sa: v('1'), annual_premium: v('2', { guess: true }) }), '3 read and one only guessed by the general rules: not recognised')
ok(piRecognised({ insurer: v('A'), policy_name: v('B'), death_sa: v('1'), annual_premium: v('2', { learned: true }) }), 'values from places taught for the insurer count as read')

// The reader's own values stay; general-rule guesses are Claude's; a different Claude reading is noted
const mixed = { annual_premium: { value: '999.00', page: 1, line: 'x' }, total_premium: { value: '1.00', page: 1, line: 'y', guess: true } }
const m2 = mergePi(mixed, claudeCells({ annual_premium: '1234.50', total_premium: '37035.00', insurer: 'Claude Test Life' }))
ok(m2.found.annual_premium.value === '999.00' && !m2.found.annual_premium.claude, "the reader's own (layout) value is kept")
ok(m2.differs.length === 1 && /Annual Premium \(Claude read 1234\.50\)/.test(m2.differs[0]), 'where Claude reads a kept value differently, a note says so')
ok(m2.found.total_premium.value === '37035.00' && m2.found.total_premium.claude, "a general-rules guess is replaced by Claude's reading")
ok(m2.filled.includes('Insurer') && m2.filled.includes('Total Premium') && !m2.filled.includes('Annual Premium'), 'the note lists only the cells Claude filled')

// Ops check and save: the reader learns where Claude's values sit
const values = Object.fromEntries(Object.entries(m.found).filter(([, v]) => v?.value).map(([k, v]) => [k, v.value]))
const rules = learn(pages, values, m.found, values.insurer).map((r, i) => ({ ...r, id: i }))
const fields = new Set(rules.map((r) => r.field))
ok(['insurer', 'policy_name', 'death_sa', 'annual_premium', 'total_premium'].every((k) => fields.has(k)), `saving teaches the reader the places of Claude's values (${[...fields].join(', ')})`)
const before = learn(pages, values, Object.fromEntries(Object.entries(m.found).map(([k, v]) => [k, v && { ...v, claude: false }])), values.insurer)
ok(before.length === 0, '(without the change, values tagged as read by the reader taught nothing)')
const again = extract(await read(ODD_PI), 'odd.pdf')
const taught = applyLearned(again.found, await read(ODD_PI), rules)
ok(piRecognised(taught.found) && piGaps(taught.found).length === 0, 'the next PI of that layout is recognised: Claude is not asked again')
ok(Object.entries(CLAUDE).filter(([k]) => k !== 'currency' && k !== 'gender').every(([k, v]) => taught.found[k]?.value === v && taught.found[k].learned), 'and its values are the ones Claude read, tagged Learned')

// A different insurer's PIs are not touched by those places
for (const [name, b] of [['PI_A', PI_A], ['PI_B', PI_B]]) {
  const pg = await read(b), e = extract(pg, name)
  const t = applyLearned(e.found, pg, rules)
  ok(Object.keys(e.found).every((k) => (t.found[k]?.value ?? '') === (e.found[k]?.value ?? '')), `${name}: places learned from Claude's reading change nothing on other insurers' PIs`)
}

// An NA Claude gave and ops kept is remembered for the plan (like one ops typed)
const naRules = learn(pages, { ...values, ci_sa: 'NA' }, { ...m.found, ci_sa: { value: 'NA', page: 1, line: null, claude: true } }, values.insurer)
ok(naRules.some((r) => r.field === 'ci_sa' && r.how === 'na'), "an NA Claude read is learned for the plan once saved")

// ---------- Knowledge Bank documents ----------
const full = { record: { name: 'X Term', insurer: 'X Life', currencies: ['SGD'] }, planType: 'Term life', kind: '', filled: [], notes: [],
  facts: Object.fromEntries(['uw', 'premTerm', 'guaranteed', 'death', 'ti', 'tpd', 'ci', 'conversion', 'renew', 'inc', 'cash', 'freelook', 'grace', 'excl'].map((k) => [k, { v: 'yes ' + k, page: 1 }])) }
ok(summaryGaps(full).length === 0, 'a Product Summary with name, insurer, plan type, currency and most key facts: recognised')
const thin = { record: { name: 'Y Term', insurer: 'Y Life' }, planType: '', kind: '', filled: [], notes: ['The document does not say what kind of plan it is. Choose the plan type.'], facts: { death: { v: 'Sum assured', page: 1 } } }
const sg = summaryGaps(thin)
ok(sg.includes('plan type') && sg.includes('policy currency') && sg.some((g) => /most key facts/.test(g)), `a thin reading: not recognised (${sg.join('; ')})`)
const claudeSum = { record: { name: 'Claude Name', insurer: 'Claude Ins', currencies: ['USD'], entry_age_min: 18, entry_age_max: 60, sa_min: 50000 }, planType: 'Term life', kind: '', filled: [], notes: [],
  facts: { death: { v: 'Claude death', page: 2 }, grace: { v: '30 days', page: 3 } } }
const ms = mergeSummary(thin, claudeSum)
ok(ms.summary.record.name === 'Y Term' && ms.summary.facts.death.v === 'Sum assured', "Knowledge Bank: the reader's own values are kept")
ok(ms.summary.record.currencies[0] === 'USD' && ms.summary.facts.grace.v === '30 days' && ms.summary.planType === 'Term life' && ms.summary.record.entry_age_min === 18, 'Knowledge Bank: Claude fills what the reader left blank')
ok(['currencies', 'grace', 'product_type', 'entry_age', 'sa_min'].every((k) => ms.keys.includes(k)) && !ms.keys.includes('death') && !ms.keys.includes('name'), `Knowledge Bank: what Claude filled is listed for the "Claude" tag (${ms.keys.join(', ')})`)
ok(!ms.summary.notes.some((n) => /plan type/i.test(n)), 'Knowledge Bank: the "choose the plan type" note goes once Claude gave it')
ok(financingGaps({ record: { insurer: 'Bank' , currencies: ['USD'] }, facts: {}, finRates: [{ currency: 'USD', tenor_months: 1, rate: 5 }], filled: [], notes: [], kind: '', planType: 'x' }).length === 0, 'a financing document with bank, currency and rates: recognised')
const mf = mergeFinancing({ record: { insurer: 'Bank' }, facts: {}, finRates: [], filled: [], notes: [], kind: '', planType: 'x', source: '_ps' },
  { record: { insurer: 'Other', currencies: ['USD'] }, facts: {}, finRates: [{ currency: 'USD', tenor_months: 1, rate: 5 }], filled: [], notes: [], kind: '', planType: 'x', source: '_cof' })
ok(mf.financing.record.insurer === 'Bank' && mf.financing.finRates.length === 1 && mf.keys.includes('_fin_rates'), "financing: the bank stays, Claude's rates fill the blank")

// Real Product Summaries (optional): the term ones the reader knows need no Claude
const dir = process.argv[2]
if (dir && fs.existsSync(dir)) {
  for (const f of ['FWD_Future_First_Term_Product_Summary.pdf']) {
    if (!fs.existsSync(path.join(dir, f))) continue
    const s = readSummary({ pages: await read(fs.readFileSync(path.join(dir, f))) })
    ok(summaryGaps(s).length === 0, `${f}: recognised by the reader, Claude is not asked (${summaryGaps(s).join(', ') || 'nothing missing'})`)
  }
} else console.log('(no folder given: real Product Summaries skipped)')

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
