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
const { piGaps, piRecognised, mergePi, summaryGaps, mergeSummary, financingGaps, mergeFinancing, ocrDoubts, ocrFields, pdfTextForClaude, SUMMARY_FACTS } = await import(path.join(web, 'src/lib/readerFirst.ts'))
const { lessonsFrom, applyLessons, summaryValues } = await import(path.join(web, 'src/lib/kbTeach.ts'))
const { readSummary } = await import(path.join(web, 'src/lib/kbExtract.ts'))
const { pdf, PI_A, PI_B, PI_C, ODD_PI } = require('../e2e/sample-pis.cjs')

let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('✓', m) } else { fail++; console.log('✗', m) } }
const quiet = async (fn) => { const w = console.warn, l = console.log; console.warn = () => {}; try { return await fn() } finally { console.warn = w; console.log = l } }
const read = (b) => quiet(() => readWith(pdfjs, b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)))
const vals = (found) => Object.fromEntries(Object.entries(found).filter(([, x]) => x?.value).map(([k, x]) => [k, x.value]))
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

// ---------- What the reader remembers per plan (Kumar, 10 Dec 2026: fixes A, B, D, E) ----------
// An overseas-style PI: the insurer and plan only in sentences, no total premium, no premium term.
const prose = (sum, prem, plan = 'Northwind SuperTerm 20') => pdf([
  [72, 760, `${plan} illustration (made up, for testing)`, 12],
  [72, 740, 'This plan is underwritten by Northwind Life Assurance Company.'],
  [72, 700, 'Amount of insurance'], [300, 700, sum],
  [72, 680, 'Coverage period'], [300, 680, '20 years'],
  [72, 660, 'Annual cost'], [300, 660, prem],
])
const NW = { insurer: 'Northwind Life Assurance', policy_name: 'Northwind SuperTerm 20', death_sa: '250000', policy_term: '20', annual_premium: '300.00' }
const nwPages = await read(prose('$250,000', '$300.00'))
const nwOwn = extract(nwPages, 'nw.pdf')
const nwM = mergePi(nwOwn.found, claudeCells(NW))
const nwRules = learn(nwPages, vals(nwM.found), nwM.found, NW.insurer).map((r, i) => ({ ...r, id: i }))
ok(nwRules.some((r) => r.how === 'absent' && r.field === 'total_premium') && nwRules.some((r) => r.how === 'absent' && r.field === 'premium_term'),
  'B: main values the PI does not show (total premium, premium term) are remembered for the plan')
const nwPages2 = await read(prose('$400,000', '$480.00'))
const nw2 = applyLearned(extract(nwPages2, 'nw2.pdf').found, nwPages2, nwRules)
ok(nw2.found.insurer?.value === 'Northwind Life Assurance' && nw2.found.insurer.learned, 'A: a PI naming the saved insurer in a sentence gets its name, tagged Learned')
ok(nw2.found.policy_name?.value === 'Northwind SuperTerm 20' && nw2.found.policy_name.learned, 'A: and the saved plan name it names')
ok(nw2.found.death_sa?.value === '400000' && nw2.found.annual_premium?.value === '480.00', "A: the next client's amounts are read from the taught places")
ok(!piRecognised(nw2.found) || piGaps(nw2.found).includes('Total Premium'), '(without the plan memory, the missing total still counts as a gap)')
ok(piRecognised(nw2.found, nw2.absent) && piGaps(nw2.found, nw2.absent).length === 0, 'B: with it, the next PI of the plan is recognised: Claude is not asked')
const nwSpaced = await read(prose('$400,000', '$480.00', 'Northwind Super Term 20'))
const nw3 = applyLearned(extract(nwSpaced, 'nw3.pdf').found, nwSpaced, nwRules)
ok(nw3.found.policy_name?.value === 'Northwind SuperTerm 20' && piRecognised(nw3.found, nw3.absent), 'A: the plan is found when a scan spells it with other spaces ("Super Term")')
const other = applyLearned(extract(await read(PI_A), 'a.pdf').found, await read(PI_A), nwRules)
ok(!other.found.insurer?.learned && !other.absent.length, "A/B: another insurer's PI is not touched")
const half = learn(nwPages, vals(nwM.found), nwM.found, NW.insurer, ['annual_premium'])
ok(!half.some((r) => r.field === 'annual_premium'), 'D: a Claude value ops did not confirm is not learned, not even as missing')
ok(half.some((r) => r.field === 'death_sa' && r.how !== 'absent'), 'D: the confirmed ones still are')

// E: values read with OCR that fail a cross-check send a scanned PI to Claude; only its amounts are replaced
const scanned = { death_sa: v('100000', { page: 2 }), tpd_sa: v('500000', { page: 2 }), annual_premium: v('651.00', { page: 2 }), tpd_premium: v('100000.00', { page: 2 }),
  total_premium: v('414097.00', { page: 3, check: true }), policy_name: v('Elite Term', { page: 2 }) }
const dbt = ocrDoubts(scanned, [2, 3])
ok(['death_sa', 'tpd_sa', 'annual_premium', 'tpd_premium', 'total_premium'].every((k) => dbt.includes(k)), `E: misread-looking OCR values are found (${dbt.join(', ')})`)
ok(ocrDoubts(scanned, []).length === 0, 'E: the same values from PDF text are not doubted (no Claude)')
ok(ocrDoubts({ total_premium: v('241067.00', { page: 3, check: true, line: 'x (to age 85, renewals included)' }) }, [3]).length === 0, "E: a renewable plan's total to the maximum age is not a misreading")
ok(ocrDoubts({ death_sa: v('1000000.60', { page: 1 }) }, [1]).includes('death_sa'), 'E: a sum assured with cents is a misreading')
const em = mergePi(scanned, claudeCells({ death_sa: '500000', tpd_premium: '40.00', total_premium: '314097.00', policy_name: 'Elite Term II' }), ocrFields(scanned, [2, 3]))
ok(em.found.death_sa.value === '500000' && em.found.total_premium.value === '314097.00' && em.found.tpd_premium.value === '40.00', "E: Claude's reading replaces the scanned amounts")
ok(em.found.policy_name.value === 'Elite Term' && em.filled.some((x) => /the reader read 100000/.test(x)), "E: words stay as the reader read them; the note gives the reader's reading")

ok(ocrDoubts({ death_sa: v('400000', { page: 4 }), cash_value: v('400000', { page: 6 }) }, [4, 6]).includes('cash_value'), "E: a scanned cash value as large as the death sum assured is a misreading (OCR took the death benefit column)")
ok(!ocrDoubts({ death_sa: v('400000', { page: 4 }), cash_value: v('12000', { page: 6 }) }, [4, 6]).includes('cash_value') && !ocrDoubts({ death_sa: v('400000'), cash_value: v('400000') }, []).length, 'E: a smaller cash value, or one from PDF text, is not doubted')

// Unrecognised layout (10 Dec 2026): Claude's value wins where it differs, except places taught for the insurer
const odd = { accidental_death: v('Included'), total_premium: v('341.40'), annual_premium: v('341.40'), death_sa: v('250000', { learned: true }) }
const um = mergePi(odd, claudeCells({ accidental_death: 'NA', total_premium: '8535.00', annual_premium: '341.40', death_sa: '200000' }), [], true)
ok(um.found.accidental_death.value === 'NA' && um.found.accidental_death.claude && um.found.total_premium.value === '8535.00', "unrecognised layout: Claude's reading replaces the reader's general-rule value where they differ")
ok(um.filled.some((x) => /Total Premium \(the reader read 341\.40\)/.test(x)), "unrecognised layout: the note gives the reader's reading")
ok(um.found.annual_premium.value === '341.40' && !um.found.annual_premium.claude, 'unrecognised layout: a value both read the same stays the reader\'s')
ok(um.found.death_sa.value === '250000' && um.found.death_sa.learned && um.differs.some((x) => /Claude read 200000/.test(x)), 'unrecognised layout: a value from a place ops taught stays, with a note')
ok(mergePi(odd, claudeCells({ accidental_death: 'NA' })).found.accidental_death.value === 'Included', "recognised layout (scanned, cross-check): the reader's own value still stays")

// What Claude is sent: a PDF's text when every page has its own text (about a third of the cost), else the PDF
const pg = (page, n, extra = {}) => ({ page, items: [], lines: Array.from({ length: n }, (_, i) => ({ page, text: `line ${i}  1,000.00` })), ...extra })
const txt = pdfTextForClaude([pg(1, 5), pg(2, 4)])
ok(txt.startsWith('=== Page 1 ===\nline 0  1,000.00') && txt.includes('\n\n=== Page 2 ===\n'), "a digital PDF is sent as its text, page by page, columns kept apart")
ok(pdfTextForClaude([pg(1, 5), pg(2, 4)], { ocrPages: [2] }) === null, 'a PDF with a scanned page is sent as the PDF')
ok(pdfTextForClaude([pg(1, 5), pg(2, 0, { skipped: true })]) === null && pdfTextForClaude([pg(1, 5), pg(2, 1)]) === null, 'a skipped page, or a page with almost no text (a table printed as a picture), sends the PDF')
ok(pdfTextForClaude([pg(1, 5)], { partial: true }) === null && pdfTextForClaude([]) === null && pdfTextForClaude([pg(1, 5)], { total: 2 }) === null, 'a reading stopped part-way, or no pages, sends the PDF')
const real = await read(PI_A)
ok(!!pdfTextForClaude(real) && pdfTextForClaude(real).length < PI_A.length, 'a sample PI (made by the e2e tests) goes as text, smaller than its PDF')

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

// C: a short Product Summary that never says "term" and has few facts goes to Claude once; after its record is saved,
// the product's plan type and the facts it does not have are remembered, and its next version needs no Claude.
const summary = (age) => pdf([
  [72, 760, 'Kestrel Shield 10 Product Summary (made up, for testing)', 12],
  [72, 740, 'Kestrel Shield 10 is issued by Kestrel Assurance.'],
  [72, 700, 'Entry age:'], [200, 700, age],
  [72, 680, 'Policy currency:'], [200, 680, 'SGD'],
  [72, 660, 'Free-look period:'], [200, 660, '14 days from receipt of the policy.'],
  [72, 640, 'Grace period:'], [200, 640, '30 days after each premium due date.'],
  [72, 620, 'Death benefit:'], [200, 620, 'We pay the sum assured on death.'],
])
const kdoc = { pages: await read(summary('18 to 60')), rows: [], kind: 'pdf' }
const k0 = readSummary(kdoc)
const kGaps = summaryGaps(k0)
ok(kGaps.length > 0, `C: a short summary the reader does not recognise goes to Claude (${kGaps.join('; ')})`)
const kSaved = { ...summaryValues(k0), name: k0.record.name || 'Kestrel Shield 10', insurer: k0.record.insurer || 'Kestrel Assurance' }
const kRules = lessonsFrom(kdoc, kSaved, summaryValues(k0), kSaved.insurer, kSaved.name, { planType: 'Term life', factKeys: SUMMARY_FACTS })
ok(kRules.some((r) => r.how === 'fixed' && r.label === 'Term life') && kRules.filter((r) => r.how === 'absent').length >= 10, 'C: saving remembers the plan type and the facts the summary does not have')
const kdoc2 = { pages: await read(summary('17 to 65')), rows: [], kind: 'pdf' }
const k2 = applyLessons(kdoc2, readSummary(kdoc2), kRules.map((r, i) => ({ ...r, id: i })))
ok(k2.planType === 'Term life' && summaryGaps(k2).length === 0, `C: its next version is recognised without Claude (${summaryGaps(k2).join('; ') || 'nothing missing'})`)
const k3 = applyLessons({ pages: await read(PI_A), rows: [], kind: 'pdf' }, readSummary({ pages: await read(PI_A), rows: [], kind: 'pdf' }), kRules)
ok(!k3.absent.length && !k3.learned.length, "C: another insurer's document gets nothing from it")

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
