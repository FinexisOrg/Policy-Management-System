// Measures the Knowledge Bank reader on documents in layouts it had no rules for (made by make-unseen.py): how many
// values it finds, how many are WRONG (must stay 0) and how long each file takes. Scanned copies (SCAN_*) are read
// with the website's OCR (PaddleOCR via onnxruntime-node, same models and code), with 4 threads, no GPU.
// Usage: node tests/kb-extract/unseen/check-unseen.mjs <folder from make-unseen.py>
//   Needs `npm ci` in web/, `npm i --no-save onnxruntime-node pngjs` in tests/pi-extract, and pdftoppm.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const web = path.join(here, '../../../web')
const require = createRequire(path.join(here, '../../pi-extract/package.json'))
const pdfjs = await import(path.join(web, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs'))
const ExcelJS = (await import(path.join(web, 'node_modules/exceljs/dist/es5/index.js'))).default
const { readWith } = await import(path.join(web, 'src/lib/piExtract.ts'))
const kb = await import(path.join(web, 'src/lib/kbExtract.ts'))
const dir = process.argv[2]
if (!dir) { console.error('Usage: node check-unseen.mjs <folder>'); process.exit(2) }
const expected = JSON.parse(fs.readFileSync(path.join(here, 'expected-unseen.json'), 'utf8'))
const expectedRates = JSON.parse(fs.readFileSync(path.join(dir, 'expected-rates.json'), 'utf8'))

let ocr = null
async function ocrFn() {
  if (ocr) return ocr
  const ort = require('onnxruntime-node')
  const { PNG } = require('pngjs')
  const { ocrImage, toGray } = await import(path.join(web, 'src/lib/paddleOcr.ts'))
  const { SCALE, DET_MAX_SIDE, MODEL_FILES, SECOND_REC, REREAD_BELOW, charsFrom } = await import(path.join(web, 'src/lib/ocrConfig.ts'))
  const models = path.join(web, 'ocr-models')
  const session = async (f) => {
    const s = await ort.InferenceSession.create(path.join(models, f), { intraOpNumThreads: 4 })
    return async (data, dims) => { const r = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', data, dims) }); const o = r[s.outputNames[0]]; return { data: o.data, dims: o.dims } }
  }
  const m = { det: await session(MODEL_FILES.det), rec: await session(MODEL_FILES.rec), chars: charsFrom(fs.readFileSync(path.join(models, MODEL_FILES.chars), 'utf8')),
    ...(SECOND_REC ? { second: async () => ({ rec: await session(SECOND_REC.rec), chars: charsFrom(fs.readFileSync(path.join(models, SECOND_REC.chars), 'utf8')) }), rereadBelow: REREAD_BELOW } : {}) }
  ocr = (file) => async (page) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kbocr-'))
    const n = String(page.pageNumber)
    execFileSync('pdftoppm', ['-r', String(72 * SCALE), '-png', '-singlefile', '-f', n, '-l', n, file, path.join(tmp, 'p')])
    const png = PNG.sync.read(fs.readFileSync(path.join(tmp, 'p.png')))
    fs.rmSync(tmp, { recursive: true, force: true })
    return (await ocrImage(toGray(png.data, png.width, png.height), m, { scale: SCALE, detMaxSide: DET_MAX_SIDE })).items
  }
  return ocr
}

async function read(file) {
  const data = fs.readFileSync(file)
  const buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
  if (/\.xlsx$/i.test(file)) return kb.readExcel(buf, ExcelJS)
  if (/\.csv$/i.test(file)) return kb.readCsv(data.toString('utf8'))
  const mk = await ocrFn()
  return { pages: await readWith(pdfjs, buf, undefined, undefined, mk(file), kb.ocrEnough), rows: [], kind: 'pdf' }
}

const REC_KEYS = ['name', 'insurer', 'entry_age_min', 'entry_age_max', 'sa_min', 'sa_max', 'currencies', 'residency', 'has_tpd', 'has_ci']
const tot = { right: 0, wrong: 0, blank: 0, rRight: 0, rWrong: 0, rMissing: 0 }
const rows = []
const verbose = !!process.env.VERBOSE
const files = fs.readdirSync(dir).filter((f) => /\.(pdf|xlsx|csv)$/i.test(f)).sort()
for (const f of files) {
  const base = f.replace(/^SCAN_(?:tilted_|sideways_|upside_down_)?/, '')
  const t0 = Date.now()
  const doc = await read(path.join(dir, f))
  if (/Rates/i.test(f)) {
    const r = kb.readRates(doc)
    const ms = Date.now() - t0
    const want = expectedRates[f] ?? expectedRates[base]
    let right = 0, wrong = 0
    const got = new Map(r.rates.map((x) => [`${x.age}|${x.gender}|${x.smoker}`, x]))
    for (const [a, g, s, v] of want) {
      const x = got.get(`${a}|${g}|${s}`)
      if (!x) continue
      if (Math.abs(x.rate - v) < 1e-6) right++; else { wrong++; if (verbose) console.log('   wrong rate', a, g, s, x.rate, 'want', v) }
      got.delete(`${a}|${g}|${s}`)
    }
    wrong += got.size
    const missing = want.length - right - (wrong - got.size)
    tot.rRight += right; tot.rWrong += wrong; tot.rMissing += missing
    rows.push(`${f.padEnd(62)} rates ${String(right).padStart(4)} right ${String(wrong).padStart(3)} wrong ${String(missing).padStart(4)} missing  ${(ms / 1000).toFixed(1)} s`)
    if (verbose) console.log(f, r.error, r.notes)
    continue
  }
  const want = expected[base]
  if (!want) continue
  const s = kb.readSummary(doc)
  const ms = Date.now() - t0
  let right = 0, wrong = 0, blank = 0
  const bad = []
  for (const k of REC_KEYS) {
    const g = s.record[k], w = want.record[k]
    if (w === undefined) { if (g != null && !(k === 'has_ci' && g === false) && !(k === 'has_tpd' && g === false)) { wrong++; bad.push(`${k}=${JSON.stringify(g)} (should be blank)`) } continue }
    if (g == null) { blank++; if (verbose) bad.push(`blank ${k}`); continue }
    if (JSON.stringify(g) === JSON.stringify(w)) right++; else { wrong++; bad.push(`${k}=${JSON.stringify(g)} want ${JSON.stringify(w)}`) }
  }
  if ((s.planType || '') === want.planType) { if (want.planType) right++ } else if (s.planType) { wrong++; bad.push(`planType=${s.planType}`) } else blank++
  for (const [k, v] of Object.entries(want.facts)) {
    const g = s.facts[k]?.v
    if (!g) { blank++; if (verbose) bad.push(`blank ${k}`); continue }
    const ok = v.startsWith('~') ? g.toLowerCase().includes(v.slice(1).toLowerCase()) : g.startsWith(v)
    if (ok) right++; else { wrong++; bad.push(`${k}="${g.slice(0, 80)}" want ${v}`) }
  }
  for (const k of Object.keys(s.facts)) if (!(k in want.facts)) { wrong++; bad.push(`extra ${k}="${s.facts[k].v.slice(0, 80)}"`) }
  tot.right += right; tot.wrong += wrong; tot.blank += blank
  rows.push(`${f.padEnd(62)} ${String(right).padStart(3)} right ${String(wrong).padStart(2)} wrong ${String(blank).padStart(3)} blank  ${(ms / 1000).toFixed(1)} s`)
  for (const b of bad) rows.push(`      ${b}`)
}
console.log(rows.join('\n'))
console.log(`\nSummaries: ${tot.right} right, ${tot.wrong} wrong, ${tot.blank} blank`)
console.log(`Rates: ${tot.rRight} right, ${tot.rWrong} wrong, ${tot.rMissing} missing`)
process.exit(tot.wrong || tot.rWrong ? 1 : 0)
