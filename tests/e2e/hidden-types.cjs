// Quotes and Case Preparation switched off (web/src/lib/features.ts, Kumar 10 Dec 2026).
// Run AFTER run.cjs (which makes quote and case preparation requests), against a dev server started WITHOUT
// VITE_REQUEST_TYPES / VITE_REQUEST_JOURNEY, e.g. `npx vite --port 5174`. BASE=http://127.0.0.1:5174 node hidden-types.cjs
const { chromium } = require('playwright')
const { Client } = require('pg')
const BASE = process.env.BASE || 'http://127.0.0.1:5174'
let pass = 0, failed = 0
const check = async (cond, m) => ((await cond) ? (pass++, console.log('PASS', m)) : (failed++, console.log('FAIL', m)))

;(async () => {
  const db = new Client({ connectionString: 'postgres://postgres:pw@127.0.0.1:5432/e2e' })
  await db.connect()
  const { rows } = await db.query(`select ref, request_type, introducer_id from pi_requests where status <> 'removed' order by ref`)
  const hidden = rows.filter((r) => r.request_type === 'quote' || r.request_type === 'case_prep')
  const shown = rows.filter((r) => !r.request_type || r.request_type === 'pi')
  await check(Promise.resolve(hidden.length > 0 && shown.length > 0), `the database has ${hidden.length} quote/case requests and ${shown.length} PI requests (nothing deleted)`)

  const browser = await chromium.launch()
  const errors = []
  async function session(email) {
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } })
    const p = await ctx.newPage()
    p.on('pageerror', (e) => errors.push(e.message))
    await p.goto(BASE)
    await p.getByLabel('Email').fill(email)
    await p.getByLabel('Password').fill('password123')
    await p.getByRole('button', { name: 'Sign In', exact: true }).click()
    await p.locator('.topbar .user-btn').waitFor()
    return p
  }
  const noWords = (p, re) => p.locator('main').innerText().then((t) => !re.test(t))
  const QC = /\bQuotes?\b|Case Preparation|Prepare Case|Request Journey|Quick Actions/i

  // Introducer
  const sam = await session('introducer1@example.com')
  const tile = sam.locator('a.tile').filter({ has: sam.locator('.tile-name', { hasText: /^Requests$/ }) })
  await check(tile.getByText('Submit and track requests for policy illustrations.').waitFor().then(() => true, () => false), 'home: the Requests tile mentions only policy illustrations')
  const latest = sam.getByRole('table', { name: 'My Latest Requests' })
  await latest.waitFor()
  await check(latest.locator('th', { hasText: /Appointment|Documents/ }).count().then((n) => n === 0), 'home: no Appointment / Documents columns')
  await check(noWords(sam, /Quote|Case Preparation/), 'home: no Quote or Case Preparation text')

  await sam.goto(BASE + '/backlog')
  const table = sam.getByRole('table', { name: 'My Requests' })
  await table.waitFor()
  await sam.waitForTimeout(500)
  await check(noWords(sam, QC), 'My Requests: no Quotes, Case Preparation, Request Journey or Quick Actions anywhere')
  await check(sam.getByRole('heading', { name: 'Policy Illustration Hub' }).isVisible(), 'My Requests: the hub is called Policy Illustration Hub')
  await check(sam.getByRole('tab').count().then((n) => n === 2), 'My Requests: only the All Requests and Illustration tabs')
  const mine = hidden.filter((r) => r.introducer_id === '00000000-0000-0000-0000-000000000001').map((r) => r.ref)
  const text = await table.innerText()
  await check(Promise.resolve(mine.length > 0 && mine.every((ref) => !text.includes(ref))), `My Requests: Sam's ${mine.length} quote/case requests are not listed`)
  await check(table.locator('tbody tr').count().then((n) => n > 0), 'My Requests: PI requests are listed')
  await table.locator('button.dots').first().click()
  await check(sam.getByRole('menuitem').allInnerTexts().then((t) => !t.some((x) => QC.test(x)) && t.includes('Duplicate')), 'My Requests: the row menu offers no Get Quote / Request Case Preparation')
  await sam.keyboard.press('Escape')
  await sam.getByRole('link', { name: 'New Request', exact: true }).first().click()
  await check(sam.waitForURL(/\/requests\/new\/pi$/).then(() => true, () => false), 'New Request opens the PI form directly')
  await check(sam.getByRole('heading', { name: 'Request A Policy Illustration' }).waitFor().then(() => true, () => false), 'the PI form loads')
  for (const path of ['/requests/new/quote', '/requests/new/case', '/requests/new']) {
    await sam.goto(BASE + path)
    await check(sam.waitForURL(/\/requests\/new\/pi$/).then(() => true, () => false), `${path} goes to the PI form`)
  }
  await sam.goto(BASE + '/notifications')
  await sam.waitForTimeout(800)
  await check(noWords(sam, /appointment|case prep/i), 'notifications: no case preparation notices')

  // Ops and BSD
  for (const email of ['ops1@example.com', 'bsd@example.com']) {
    const p = await session(email)
    await p.goto(BASE + '/backlog')
    await p.getByRole('table', { name: 'Requests' }).waitFor()
    await p.waitForTimeout(800)
    const t = await p.locator('main').innerText()
    await check(Promise.resolve(hidden.every((r) => !new RegExp(`\\b${r.ref}\\b`).test(t))), `${email} backlog: no quote/case requests`)
    await check(Promise.resolve(!QC.test(t)), `${email} backlog: no Quote / Case Preparation text`)
    await p.goto(BASE + '/board')
    await p.waitForTimeout(1500)
    const b = await p.locator('main').innerText()
    await check(Promise.resolve(hidden.every((r) => !new RegExp(`\\b${r.ref}\\b`).test(b)) && !QC.test(b)), `${email} board: no quote/case requests or text`)
    await p.context().close()
  }
  await check(Promise.resolve(errors.length === 0), `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`)
  await browser.close(); await db.end()
  console.log(`\n${pass} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(2) })
