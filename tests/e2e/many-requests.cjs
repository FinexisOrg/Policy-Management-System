// Load check: 3,000 requests (2,600 completed over the last ~4 months, 400 open and overdue). Supabase answers at most
// 1,000 rows per call; before 2 Dec 2026 the board then silently lost the oldest (open) requests and took ~6 s to load.
// Needs the stack from README.md (pgrst.conf has Supabase's db-max-rows = 1000). Run after ./reset.sh (adds rows to the
// e2e database; run ./reset.sh again afterwards). Usage: node many-requests.cjs [max seconds per page, default 3]
const { chromium } = require('playwright')
const pg = require('pg')
const BASE = 'http://127.0.0.1:5173'
const MAX_MS = Number(process.argv[2] || 3) * 1000
let pass = 0, failed = 0
const check = (c, m) => { if (c) { pass++; console.log('PASS', m) } else { failed++; console.log('FAIL', m) } }

;(async () => {
  const db = new pg.Client({ connectionString: 'postgres://postgres:pw@127.0.0.1:5432/e2e' })
  await db.connect()
  const cols = (await db.query(`select string_agg(column_name, ',' order by ordinal_position) c from information_schema.columns
    where table_schema = 'public' and table_name = 'pi_requests' and column_name not in ('id','ref','status','submitted_at','completed_at','created_at','updated_at','urgent_auto','due_at','priority')`)).rows[0].c
  await db.query(`alter table pi_requests disable trigger user`)
  await db.query(`insert into pi_requests (id, ref, status, submitted_at, completed_at, due_at, priority, ${cols})
    select gen_random_uuid(), 'PI-L' || lpad(g::text, 5, '0'), (case when g <= 2600 then 'completed' else 'in_progress' end)::request_status,
           now() - (g || ' hours')::interval, case when g <= 2600 then now() - (g || ' hours')::interval + interval '1 day' end,
           now() - (g || ' hours')::interval + interval '2 days', 'normal', ${cols}
      from generate_series(1, 3000) g, (select * from pi_requests where status <> 'removed' and assignee_id = '00000000-0000-0000-0000-000000000003' order by ref limit 1) s`)
  await db.query(`alter table pi_requests enable trigger user`)
  await db.query(`insert into request_clients (request_id, owner_id, client_name, contact)
    select id, introducer_id, 'Load client ' || ref, null from pi_requests where ref like 'PI-L%'`)
  const want = (await db.query(`select count(*) filter (where status not in ('completed','removed'))::int open,
    count(*) filter (where status = 'completed' and completed_at >= now() - interval '30 days')::int recent
    from pi_requests where assignee_id = '00000000-0000-0000-0000-000000000003'`)).rows[0]
  await db.end()

  const b = await chromium.launch()
  const p = await (await b.newContext({ viewport: { width: 1366, height: 768 } })).newPage()
  await p.goto(BASE)
  await p.getByLabel('Email').fill('ops1@example.com'); await p.getByLabel('Password').fill('password123')
  await p.getByRole('button', { name: 'Sign in', exact: true }).click()
  await p.locator('.topbar .user-btn').waitFor({ state: 'attached' })
  let t = Date.now()
  await p.goto(BASE + '/board')
  await p.locator('.cardlet').first().waitFor()
  const boardMs = Date.now() - t
  const count = async (name) => Number((await p.getByRole('region', { name, exact: true }).locator('.count').innerText()).replace(/,/g, ''))
  const open = (await count('Unassigned')) + (await count('Assigned')) + (await count('In progress')) + (await count('Sent back'))
  check(open >= want.open, `every open request is on the board (${open} shown, ${want.open} assigned to Olivia)`)
  check(await count('Completed') === want.recent, `Completed shows the last 30 days only (${want.recent})`)
  check(boardMs < MAX_MS, `board loads in ${boardMs} ms`)
  t = Date.now()
  await p.goto(BASE + '/backlog')
  await p.getByRole('link', { name: 'PI-L03000' }).waitFor()
  const backMs = Date.now() - t
  check(backMs < MAX_MS, `backlog loads in ${backMs} ms, the oldest open request included`)
  await p.getByLabel('Status').selectOption({ label: 'All' })
  check(await p.getByRole('link', { name: 'PI-L00001' }).isVisible(), 'Backlog > All lists past the first 1,000')
  await b.close()
  console.log(`\n${pass} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})()
