// Scanned copies of the real FWD and Singlife Product Summaries (made by printing and scanning them, slightly tilted):
// read from the OCR'd pages saved beside them (*.ocr.json, the website's PaddleOCR output) and compared with the
// digital file. A value the scan gives differently from the digital file is WRONG (must stay 0); a value it misses is
// only counted. Usage: node tests/kb-extract/check-real-scans.mjs [folder with the real summaries]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const web = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../web')
const pdfjs = await import(path.join(web, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs'))
const { readWith } = await import(path.join(web, 'src/lib/piExtract.ts'))
const kb = await import(path.join(web, 'src/lib/kbExtract.ts'))
const real = process.argv[2] || '/mnt/project-files/product-matrix/kb-real-summaries'
const scans = path.join(real, 'scanned-copies')
if (!fs.existsSync(scans)) { console.log('No scanned copies at', scans); process.exit(0) }
const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 40)
const flat = (s) => ({ ...Object.fromEntries(Object.entries(s.record).map(([k, v]) => ['record.' + k, JSON.stringify(v)])), ...Object.fromEntries(Object.entries(s.facts).map(([k, v]) => ['fact.' + k, v.v])) })
const MIN = { FWD_Future_First_Term_Product_Summary: 18, Singlife_Elite_Term_II_Product_Summary: 15 }
let bad = 0
for (const f of fs.readdirSync(scans).filter((x) => x.endsWith('.ocr.json'))) {
  const base = f.replace(/^SCAN_/, '').replace(/\.ocr\.json$/, '')
  const d = fs.readFileSync(path.join(real, base + '.pdf'))
  const want = flat(kb.readSummary({ pages: await readWith(pdfjs, d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength)), rows: [], kind: 'pdf' }))
  const got = flat(kb.readSummary({ pages: JSON.parse(fs.readFileSync(path.join(scans, f), 'utf8')), rows: [], kind: 'pdf' }))
  let same = 0, wrong = 0, missed = 0
  for (const [k, v] of Object.entries(want)) {
    if (got[k] == null) { missed++; console.log(`  missed ${k}`) }
    else if (norm(got[k]) === norm(v)) same++
    else { wrong++; console.log(`  WRONG ${k}: ${String(got[k]).slice(0, 90)} (digital: ${String(v).slice(0, 90)})`) }
  }
  for (const k of Object.keys(got)) if (!(k in want)) { wrong++; console.log(`  WRONG extra ${k}: ${String(got[k]).slice(0, 90)}`) }
  console.log(`${base}: ${same} same, ${wrong} wrong, ${missed} missed`)
  if (wrong || same < (MIN[base] ?? 0)) bad++
}
process.exit(bad ? 1 : 0)
