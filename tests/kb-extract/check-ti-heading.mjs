// Checks two Knowledge Bank Product Summary reader rules found on a Manulife term plan (scanned, read with OCR):
// 1. "TI Benefit" as a heading (the document shortens terminal illness to TI) is the Terminal illness fact.
//    The S$1 million / S$2 million claim limits on the next page are not part of it.
// 2. When a whole PI is uploaded, the illustration's heading row ("DEATH BENEFIT  SURRENDER VALUE") is not read as facts.
// Usage: node tests/kb-extract/check-ti-heading.mjs   (Node 22.18+, needs `npm ci` in web/)
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const here = path.dirname(fileURLToPath(import.meta.url))
const { readSummary, pageOf } = await import(path.join(here, '../../web/src/lib/kbExtract.ts'))

// One line per entry; pieces with two spaces between them are table cells.
const page = (n, rows) => pageOf(n, rows.flatMap((r, i) => {
  let x = 40
  return r.split(/\s{2,}/).map((s) => { const it = { str: s, x, y: 800 - i * 14, w: s.length * 5 }; x += it.w + 30; return it })
}))
const summary = [
  page(1, [
    'Product Summary',
    'Product Description',
    'Term (II) is a regular premium non-participating term plan designed to provide protection',
    'against death and terminal illness.',
    'Product Benefits',
    '1  Death Benefit',
    'In the event of death of the life insured while the policy is in force, the policy sum insured will be',
    'payable in a lump sum.',
    '2.  TI Benefit',
    'If the life insured is diagnosed with a TI while the policy is in force, the death benefit will be',
    'accelerated in a lump sum.',
    'Definition of TI',
    'Any condition caused by illness or injury, where at the time of claim, despite all reasonable medical',
    'treatment, the life insured is expected to live for no more than 12 months.',
    'Page 1 of 4',
  ]),
  page(2, [
    'The maximum which we will pay for TI and critical illness claim(s) in total (aggregating all policies',
    'which we are liable for on the same life) is S$2 million. The maximum which we will pay for TI',
    'claim(s) (aggregating all policies which we are liable for on the same life) is S$1 million.',
  ]),
]
const illustration = page(3, [
  'Policy Illustration',
  'End of Policy  Annualized Basic Premiums  Total Basic Premiums  DEATH BENEFIT  SURRENDER VALUE',
  'Year / Age  ($)  Paid To-Date ($)  Guaranteed ($)  Guaranteed ($)',
  '1/45  503  503  500,000  0',
])

let ok = 0, bad = 0
const check = (cond, what) => { if (cond) ok++; else { bad++; console.log('  WRONG:', what) } }
for (const [name, pages] of [['summary', summary], ['illustration first', [illustration, ...summary.map((p, i) => ({ ...p, page: i + 4, lines: p.lines.map((l) => ({ ...l, page: i + 4 })) }))]]]) {
  const r = readSummary({ pages, rows: [], kind: 'pdf' })
  const ti = r.facts.ti?.v ?? ''
  check(/^If the life insured is diagnosed with a TI .*death benefit will be accelerated in a lump sum\.$/.test(ti), `${name}: TI fact is "${ti}"`)
  check(!/million/i.test(ti), `${name}: TI fact names a claim limit: "${ti}"`)
  check(/^In the event of death/.test(r.facts.death?.v ?? ''), `${name}: death fact is "${r.facts.death?.v}"`)
  check(!r.facts.cash || !/guaranteed \(\$\)|surrender value/i.test(r.facts.cash.v), `${name}: cash value fact is "${r.facts.cash?.v}"`)
}
console.log(`\nTI heading: ${ok} right, ${bad} wrong`)
process.exit(bad ? 1 : 0)
