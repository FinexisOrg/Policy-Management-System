// Checks "teach the reader" for the Knowledge Bank (web/src/lib/kbTeach.ts) and that the PI reader and the Knowledge
// Bank reader share what they learn (piTeach.forPi, kbTeach.forKb).
//  1. One insurer's own wordings ("Admission age", "Protection lasts", "Cooling-off window" ...): the reader misses them.
//     A person fills in plan A's record and saves; the places are learned; plan B (same layout, other values) is then
//     read with them: more found, nothing wrong.
//  2. Learned places never change other insurers' documents (all made-up and real summaries read the same).
//  3. A place learned on a PI (policy term) fills a Product Summary's coverage term, and a place learned on a Product
//     Summary fills a PI's cover age (only when the piece reads as an age).
// Usage: node tests/kb-extract/check-teach.mjs <folder from unseen/make-unseen.py> [folder with the real summaries]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const here = path.dirname(fileURLToPath(import.meta.url))
const web = path.join(here, '../../web')
const pdfjs = await import(path.join(web, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs'))
const { readWith } = await import(path.join(web, 'src/lib/piExtract.ts'))
const kb = await import(path.join(web, 'src/lib/kbExtract.ts'))
const { lessonsFrom, applyLessons, summaryValues, forKb } = await import(path.join(web, 'src/lib/kbTeach.ts'))
const { forPi, applyLearned } = await import(path.join(web, 'src/lib/piTeach.ts'))

const [dir, realDir = '/mnt/project-files/product-matrix/kb-real-summaries'] = process.argv.slice(2)
if (!dir) { console.error('Usage: node check-teach.mjs <unseen folder> [real summaries folder]'); process.exit(2) }
let bad = 0, ok = 0
const check = (cond, what) => { if (cond) ok++; else { bad++; console.log('  WRONG:', what) } }
const read = async (file) => {
  const d = fs.readFileSync(file)
  return { pages: await readWith(pdfjs, d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength)), rows: [], kind: 'pdf' }
}

const TRUTH = {
  A: { name: 'Pelican Term Assure', insurer: 'Pelican Life Insurance', entry_age_min: 20, entry_age_max: 60, sa_min: 100000, currencies: ['SGD'],
    facts: { coverTo: 'To age 75', modes: 'Yearly, half-yearly or monthly', freelook: '14 days after you receive the policy', grace: '30 days after the premium due date' } },
  B: { name: 'Pelican Term Flex', insurer: 'Pelican Life Insurance', entry_age_min: 18, entry_age_max: 50, sa_min: 250000, currencies: ['SGD', 'USD'],
    facts: { coverTo: '10 or 20 years', modes: 'Yearly or monthly', freelook: '21 days after you receive the policy', grace: '60 days after the premium due date' } },
}
/** right / wrong / blank of a reading against the truth. */
function score(s, t) {
  let right = 0, wrong = 0, blank = 0
  const cmp = (got, want, what) => {
    if (got == null || (Array.isArray(got) && !got.length) || got === '') { blank++; return }
    if (JSON.stringify(got) === JSON.stringify(want)) right++; else { wrong++; console.log(`    wrong ${what}: ${JSON.stringify(got)} want ${JSON.stringify(want)}`) }
  }
  for (const k of ['name', 'insurer', 'entry_age_min', 'entry_age_max', 'sa_min', 'currencies']) cmp(s.record[k], t[k], k)
  for (const [k, v] of Object.entries(t.facts)) cmp(s.facts[k]?.v, v, k)
  for (const k of Object.keys(s.facts)) if (!(k in t.facts)) { wrong++; console.log(`    extra fact ${k}: ${s.facts[k].v}`) }
  return { right, wrong, blank }
}

// 1. Teach on plan A, read plan B.
const A = await read(path.join(dir, 'teach/Pelican_Term_Assure_Product_Summary.pdf'))
const B = await read(path.join(dir, 'teach/Pelican_Term_Flex_Product_Summary.pdf'))
const readA = kb.readSummary(A), readB = kb.readSummary(B)
const lessons = lessonsFrom(A, TRUTH.A, summaryValues(readA), TRUTH.A.insurer, TRUTH.A.name)
console.log(`Learned ${lessons.length} places from plan A: ${lessons.map((r) => `${r.field} ${r.how} "${r.label}"`).join('; ')}`)
check(lessons.length >= 6, `places learned: ${lessons.length}`)
check(lessons.every((r) => !/\d{3,}|\$/.test(r.label)), 'no values in labels')
const before = score(readB, TRUTH.B)
const taughtB = applyLessons(B, readB, lessons)
const after = score(taughtB, TRUTH.B)
console.log(`Plan B before teaching: ${before.right} right, ${before.wrong} wrong, ${before.blank} blank`)
console.log(`Plan B after teaching:  ${after.right} right, ${after.wrong} wrong, ${after.blank} blank (tagged Learned: ${taughtB.learned.join(', ')})`)
check(after.wrong === 0 && before.wrong === 0, 'nothing wrong before or after')
check(after.right >= before.right + 5, `teaching adds at least 5 values (${before.right} -> ${after.right})`)
const selfA = score(applyLessons(A, readA, lessons), TRUTH.A)
check(selfA.wrong === 0 && selfA.blank === 0, `plan A read back fully (${JSON.stringify(selfA)})`)
// Already right: nothing to learn twice.
check(lessonsFrom(B, summaryValues(taughtB), summaryValues(taughtB), TRUTH.B.insurer, TRUTH.B.name).length === 0, 'values the reader already had are not learned again')

// 2. Other insurers' documents read the same with the lessons in place.
const others = [...fs.readdirSync(dir).filter((f) => /^[A-Z][A-Za-z_]+_Product_Summary\.pdf$/.test(f)).map((f) => path.join(dir, f)),
  ...(fs.existsSync(realDir) ? fs.readdirSync(realDir).filter((f) => /Product_Summary\.pdf$/.test(f)).map((f) => path.join(realDir, f)) : [])]
for (const f of others) {
  const doc = await read(f)
  const s = kb.readSummary(doc)
  const t = applyLessons(doc, s, lessons)
  check(JSON.stringify(t.record) === JSON.stringify(s.record) && JSON.stringify(t.facts) === JSON.stringify(s.facts), `lessons changed ${path.basename(f)}`)
}

// 3a. A PI place (policy term, "Protection lasts") fills plan B's coverage term; only on the plan it was learned from.
const piRule = { insurer: 'Pelican Life Insurance', field: 'policy_term', how: 'beside', label: 'Protection lasts', offset: 1, factor: 1, cut: '', plan: 'Pelican Term Flex' }
check(forKb([piRule])[0]?.field === 'kb_coverTo', 'PI policy term maps to the coverage term')
const fromPi = applyLessons(B, readB, [piRule])
check(fromPi.facts.coverTo?.v === '10 or 20 years' && fromPi.learned.includes('coverTo'), `PI place gives the coverage term: ${fromPi.facts.coverTo?.v}`)
check(!applyLessons(B, readB, [{ ...piRule, plan: 'Some Other Plan' }]).facts.coverTo, 'a single PI place is used only on the plan it was learned from')
check(forKb([{ ...piRule, field: 'annual_premium' }]).length === 0, 'PI premium places mean nothing on a Product Summary')

// 3b. Plan A's coverage place ("Protection lasts") read on a PI of plan A: the cover age when it reads as an age.
const pi = (lines) => [kb.pageOf(1, lines.flatMap(([l, v], i) => [{ str: l, x: 50, y: 700 - i * 20, w: 90 }, { str: v, x: 230, y: 700 - i * 20, w: 120 }]))]
const kbRules = lessons.filter((r) => r.field === 'kb_coverTo')
check(forPi(kbRules).some((r) => r.field === 'cover_age' && r.need === 'age'), 'Product Summary coverage term maps to the PI cover age')
const blank = { insurer: { value: 'Pelican Life Insurance', page: 1 } }
const p1 = applyLearned(blank, pi([['Plan name', 'Pelican Term Assure'], ['Protection lasts', 'To age 75'], ['Life assured', 'Mr VIP']]), kbRules).found
check(p1.cover_age?.value === '75' && p1.cover_age?.learned, `PI cover age from the Product Summary place: ${p1.cover_age?.value}`)
check(!p1.policy_term?.value, `an age is not a policy term: ${p1.policy_term?.value}`)
const p2 = applyLearned(blank, pi([['Plan name', 'Pelican Term Assure'], ['Protection lasts', '20 years']]), kbRules).found
check(p2.policy_term?.value === '20' && !p2.cover_age?.value, `PI policy term in years: ${p2.policy_term?.value} / ${p2.cover_age?.value}`)
check(forPi([{ ...kbRules[0], field: 'kb_freelook' }]).length === 0, 'Knowledge Bank facts with no PI meaning are left out')

console.log(`${ok} right, ${bad} wrong`)
process.exit(bad ? 1 : 0)
