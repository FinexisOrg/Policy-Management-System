// Checks that one confirmed save teaches the reader the kinds of value that new layouts write in their own way
// (web/src/lib/piTeach.ts, Kumar 10 Dec 2026: "future OCR or pdf.js is enough to remember everything"):
// numbers written 1.500.000.000 / 9.000.000,00 (Indonesia) or 500 000 $ / 1 131,00 $ (French Canada), values inside
// sentences, words in other languages (Wanita, Non-fumeuse, Rupiah), words ops taught ("No / Tidak" beside "Smoker"),
// a plan's currency when the PI shows only "$", Terminal Illness "termasuk", and Claude's corrections of the reader's
// rules. Each layout is learned from one made-up PI and read on a second one for another client: every value must be
// right or blank, never wrong. Also: cross-field checks, other insurers' places, and no client value in a label.
// Usage: node tests/pi-extract/check-teach-more.mjs   (Node 22.18+, needs `npm ci` in web/)
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const web = path.join(here, '../../web')
const require = createRequire(import.meta.url)
const pdfjs = await import(path.join(web, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs'))
const { extract, readWith } = await import(path.join(web, 'src/lib/piExtract.ts'))
const { learn, applyLearned, canonOf, crossCheck, pickInsurer, currenciesNamed } = await import(path.join(web, 'src/lib/piTeach.ts'))
const { mergePi, piRecognised } = await import(path.join(web, 'src/lib/readerFirst.ts'))
const { pdf } = require('../e2e/sample-pis.cjs')

let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('✓', m) } else { fail++; console.log('✗', m) } }
const quiet = async (fn) => { const w = console.warn, l = console.log; console.warn = () => {}; try { return await fn() } finally { console.warn = w; console.log = l } }
const read = (b) => quiet(() => readWith(pdfjs, b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)))
const rows = (list) => pdf(list.flatMap(([a, b], i) => (b === undefined ? [[72, 760 - i * 20, a]] : [[72, 760 - i * 20, a], [320, 760 - i * 20, b]])))

/** Learn from PI `a` (ops saved `values`, Claude read the rest), read PI `b`; compare with `want` (blank allowed only
 *  for `mayBlank`). */
async function layout(name, a, values, b, want, { claude = {}, mayBlank = [] } = {}) {
  const pa = await read(a), pb = await read(b)
  const own = extract(pa, name + '-a.pdf').found
  const c = Object.fromEntries(Object.entries({ ...values, ...claude }).map(([k, v]) => [k, { value: v, page: 1, line: null, claude: true }]))
  const merged = mergePi(own, c, [], !piRecognised(own)).found
  const rules = learn(pa, values, merged, values.insurer)
  const before = extract(pb, name + '-b.pdf').found
  const after = applyLearned(before, pb, rules).found
  let right = 0, wrong = 0, blank = 0
  for (const [k, v] of Object.entries(want)) {
    const got = after[k]?.value ?? ''
    if (got === v) right++
    else if (!got) { blank++; if (!mayBlank.includes(k)) console.log(`    ${k}: blank, want ${v}`) }
    else { wrong++; console.log(`    ${k}: "${got}", want "${v}"`) }
  }
  const personal = [values.insured_name, values.date_of_birth].filter(Boolean).map((s) => s.toLowerCase())
  const leaks = rules.filter((r) => personal.some((p) => r.label.toLowerCase().includes(p)) || /\d{3,}|\d[.,]\d/.test(r.label))
  ok(wrong === 0, `${name}: next client read with what was learned: ${right} right, ${blank} blank, ${wrong} wrong`)
  ok(blank <= mayBlank.length, `${name}: every value it can learn is found (${blank} blank, ${mayBlank.length} allowed)`)
  ok(!leaks.length, `${name}: no client value in a learned label${leaks.length ? ': ' + leaks.map((r) => r.label).join(', ') : ''}`)
  return { rules, after }
}

// 1. Indonesia: numbers 1.500.000.000 and 9.000.000,00, Bahasa words, Terminal Illness "termasuk".
const ID = (sex, smoke, sa, prem, ti) => rows([['Asuransi Nusantara Contoh (made up, for testing)'], ['Nama Produk', 'Proteksi Contoh 15'],
  ['Jenis Kelamin', sex], ['Status Merokok', smoke], ['Mata Uang Polis', 'Rupiah (IDR)'], ['Uang Pertanggungan', sa], ['Masa Asuransi', '15 tahun'],
  ['Total Premi Tahunan', prem], [`Manfaat Penyakit Terminal: ${ti} (100% Uang Pertanggungan).`]])
await layout('Indonesian PI', ID('Wanita', 'Bukan Perokok', '1.500.000.000', '9.000.000,00', 'termasuk'),
  { insurer: 'Asuransi Nusantara Contoh', policy_name: 'Proteksi Contoh 15', gender: 'Female', underwriting_class: 'Non-Smoker', currency: 'IDR', death_sa: '1500000000', annual_premium: '9000000.00', terminal_illness: 'Included', policy_term: '15' },
  ID('Pria', 'Perokok', '2.250.000.000', '12.345.678,50', 'termasuk'),
  { gender: 'Male', underwriting_class: 'Smoker', currency: 'IDR', death_sa: '2250000000', annual_premium: '12345678.50', terminal_illness: 'Included', insurer: 'Asuransi Nusantara Contoh', policy_name: 'Proteksi Contoh 15' })

// 2. French Canada: 500 000 $ and 1 131,00 $, French words.
const QC = (sex, smoke, sa, prem) => rows([['Assurance-vie Exemple inc. (made up, for testing)'], ['Produit', 'Temporaire Exemple 10'], ['Sexe', sex], ['Usage du tabac', smoke],
  ['Devise', 'Dollars canadiens (CAD)'], ['Capital assure', sa], ['Prime annuelle totale', prem]])
await layout('French Canadian PI', QC('Femme', 'Non-fumeuse', '500 000 $', '1 131,00 $'),
  { insurer: 'Assurance-vie Exemple', policy_name: 'Temporaire Exemple 10', gender: 'Female', underwriting_class: 'Non-Smoker', currency: 'CAD', death_sa: '500000', annual_premium: '1131.00' },
  QC('Homme', 'Fumeur', '750 000 $', '2 410,40 $'),
  { gender: 'Male', underwriting_class: 'Smoker', currency: 'CAD', death_sa: '750000', annual_premium: '2410.40' })

// 3. UK: every value in sentences.
const UK = (who, sa, years, total, age) => rows([['Thistle Example Assurance (made up, for testing)'], ['Level Term Example'],
  [`Prepared for ${who}, a non-smoker living in the United Kingdom.`], [`You have asked us to show you the cost of GBP ${sa} of level life cover for ${years} years.`],
  [`Over the full term you would pay GBP ${total} in total. Your cover expires at age ${age}.`], ['Policy currency: pounds sterling (GBP). Payment frequency: monthly.']])
await layout('UK prose PI', UK('Mrs Jane Example', '350,000', '25', '8,535.00', '60'),
  { insurer: 'Thistle Example Assurance', policy_name: 'Level Term Example', insured_name: 'Mrs Jane Example', gender: 'Female', currency: 'GBP', death_sa: '350000', policy_term: '25', premium_term: '25', total_premium: '8535.00', cover_age: '60' },
  UK('Mr John Sample', '420,000', '30', '11,692.95', '65'),
  { gender: 'Male', currency: 'GBP', death_sa: '420000', policy_term: '30', premium_term: '30', total_premium: '11692.95', cover_age: '65' })

// 4. Words ops taught: "No / Tidak" beside "Smoker / Perokok" means Non-Smoker; "Yes / Ya" is not known, so blank.
const MY = (smoke, sa) => rows([['Bayu Example Takaful (made up, for testing)'], ['Plan', 'Lindung Example 20'], ['Smoker / Perokok', smoke], ['Sum covered', sa], ['Contribution term', '20']])
await layout('Malaysian PI (taught words)', MY('No / Tidak', '300,000'),
  { insurer: 'Bayu Example Takaful', policy_name: 'Lindung Example 20', underwriting_class: 'Non-Smoker', death_sa: '300000', premium_term: '20' },
  MY('No / Tidak', '450,000'), { underwriting_class: 'Non-Smoker', death_sa: '450000' })
await layout('Malaysian PI, another answer', MY('No / Tidak', '300,000'),
  { insurer: 'Bayu Example Takaful', policy_name: 'Lindung Example 20', underwriting_class: 'Non-Smoker', death_sa: '300000', premium_term: '20' },
  MY('Yes / Ya', '450,000'), { underwriting_class: 'Smoker' }, { mayBlank: ['underwriting_class'] })

// 5. A plan whose PI shows amounts only as "$": the currency ops gave is remembered for the plan.
const US = (sa) => rows([['Granite Example Life (made up, for testing)'], ['Plan', 'Level Example 30'], ['Face amount', '$' + sa], ['Level period', '30 years']])
await layout('PI with only "$"', US('750,000'), { insurer: 'Granite Example Life', policy_name: 'Level Example 30', currency: 'USD', death_sa: '750000', policy_term: '30' },
  US('900,000'), { currency: 'USD', death_sa: '900000', policy_term: '30' })

// 6. Claude corrected the reader's own rules on an unknown layout ("not included" read as Included): once ops confirm
//    Claude's NA, the next PI of the plan gets NA, not the reader's Included.
const AD = (sa) => rows([['Harbour Example Life (made up, for testing)'], ['Plan', 'SafeGuard Example 20'], ['Sum insured', sa], ['Policy term', '20 years'],
  ['Accidental Death Benefit: not included in this plan.'], ['Annual premium', '6,340.00']])
{
  const pa = await read(AD('2,000,000')), pb = await read(AD('2,500,000'))
  const own = extract(pa, 'ad-a.pdf').found
  const fake = { ...own, accidental_death: { value: 'Included', page: 1, line: 'Accidental Death Benefit', guess: false } }
  const m = mergePi(fake, { accidental_death: { value: 'NA', page: 1, line: 'not included', claude: true } }, [], true)
  ok(m.found.accidental_death.overrode === 'Included', 'Claude replacing the reader\'s own value is marked, so confirming it is a correction')
  const rules = learn(pa, { insurer: 'Harbour Example Life', policy_name: 'SafeGuard Example 20', accidental_death: 'NA', death_sa: '2000000' }, m.found, 'Harbour Example Life')
  ok(rules.some((r) => r.field === 'accidental_death' && r.corrects), 'the confirmed NA is learned as a correction')
  const b = { ...extract(pb, 'ad-b.pdf').found, accidental_death: { value: 'Included', page: 1, line: 'x' } }
  ok(applyLearned(b, pb, rules).found.accidental_death?.value === 'NA', 'next PI of the plan: NA, not the reader\'s Included')
}

// ---------- Small parts ----------
ok(canonOf('gender', 'Male 男') === 'Male' && canonOf('gender', 'Female Smoker') === 'Female' && canonOf('gender', 'Male / Female') === '', 'gender words: other languages, words of other fields passed over, two answers blank')
ok(canonOf('underwriting_class', 'Preferred Plus Non-Tobacco') === 'Non-Smoker' && canonOf('underwriting_class', 'Non Smoker') === 'Non-Smoker' && canonOf('underwriting_class', 'Smoker') === 'Smoker', 'smoker status: "Non" is never read as Smoker')
ok(canonOf('terminal_illness', 'not included in this plan') === 'NA' && canonOf('accidental_death', 'incluse') === 'Included', 'Included / NA in other words')
ok(canonOf('currency', 'Rupiah (IDR)') === 'IDR' && canonOf('currency', 'HK$') === 'HKD' && canonOf('currency', 'USD / SGD') === '', 'currency from names, signs and codes; two currencies blank')
ok(currenciesNamed('Face amount $750,000').size === 0 && currenciesNamed('All amounts are in Brunei dollars (BND).').has('BND'), 'a bare "$" names no currency')
const cc = (o) => crossCheck(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { value: v, page: 1, line: null, learned: true }])))
ok(cc({ policy_term: '20', premium_term: '25' }).includes('premium_term'), 'cross-check: premium term longer than the policy term')
ok(cc({ annual_premium: '1000.00', premium_term: '20', total_premium: '30000.00' }).includes('total_premium'), 'cross-check: total far from annual x premium term')
ok(!cc({ annual_premium: '1000.00', premium_term: '20', total_premium: '20000.00', policy_term: '20' }).length, 'cross-check: values that fit together are not flagged')
ok(cc({ death_sa: '100000', ci_sa: '500000' }).includes('ci_sa') && cc({ annual_premium: '500.00', ci_premium: '900.00' }).includes('ci_premium'), 'cross-check: a rider above the plan')
const p = [{ page: 1, items: [], lines: [{ page: 1, text: 'Luzon Pacific Life Assurance Corporation' }] }]
ok(pickInsurer(p, [{ insurer: 'Pacific Life', field: 'death_sa', how: 'beside', label: 'x', offset: 1, factor: 1, cut: '', plan: '' }], 'Luzon Pacific Life') === '', 'a saved insurer inside a longer name is another company')
ok(pickInsurer([{ page: 1, items: [], lines: [{ page: 1, text: 'Luzon PacificLife' }] }], [{ insurer: 'Luzon Pacific Life', field: 'death_sa', how: 'beside', label: 'x', offset: 1, factor: 1, cut: '', plan: '' }], 'Luzon PacificLife') === 'luzon pacific life', 'an insurer name OCR joined is still found')

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
