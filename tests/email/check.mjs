// Checks the notify-email Edge Function with made-up calls (no Supabase, no Resend needed).
// Usage: node tests/email/check.mjs
import { handle } from '../../supabase/functions/notify-email/index.ts'

let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('✓', m) } else { fail++; console.log('✗', m) } }
const ENV = { WEBHOOK_SECRET: 's3cret', SUPABASE_URL: 'https://db.example', SUPABASE_SERVICE_ROLE_KEY: 'svc', RESEND_API_KEY: 'rk', EMAIL_FROM: 'PWS <a@x.sg>', APP_URL: 'https://app.example/' }
const env = (over = {}) => (k) => ({ ...ENV, ...over })[k]
const profile = { email: 'sam@firm.sg', full_name: 'Sam Introducer', active: true, role: 'introducer', email_alerts: true }

async function run({ kind = 'completed', message = 'PI-00012 is completed.', prof = profile, over = {}, secret = 's3cret', ref = 'PI-00012', resendOk = true } = {}) {
  const sent = []
  const fetchFn = async (url, init) => {
    if (url.includes('/rest/v1/profiles')) return new Response(JSON.stringify(prof ? [prof] : []))
    if (url.includes('/rest/v1/pi_requests')) return new Response(JSON.stringify(ref ? [{ ref }] : []))
    if (url === 'https://api.resend.com/emails') { sent.push({ init, body: JSON.parse(init.body) }); return new Response(resendOk ? '{"id":"x"}' : 'bad', { status: resendOk ? 200 : 422 }) }
    throw new Error('unexpected call ' + url)
  }
  const req = new Request('https://fn', { method: 'POST', headers: { 'x-webhook-secret': secret }, body: JSON.stringify({ type: 'INSERT', table: 'notifications', record: { id: 'n1', user_id: 'u1', request_id: 'r1', kind, message } }) })
  const res = await handle(req, env(over), fetchFn)
  return { status: res.status, body: await res.text(), sent }
}

let r = await run()
ok(r.status === 200 && r.sent.length === 1, 'PIs ready: one email is sent')
const e = r.sent[0]?.body
ok(e?.to?.[0] === 'sam@firm.sg' && e.from === 'PWS <a@x.sg>', 'to the introducer, from the configured sender')
ok(/PI-00012: your policy illustrations are ready/.test(e?.subject), 'subject names the PI number: ' + e?.subject)
ok(e?.text.includes('https://app.example/requests/r1') && e.html.includes('href="https://app.example/requests/r1"'), 'links to the request page')
ok(/^Hi Sam,/.test(e?.text), 'greets by first name')
ok(r.sent[0]?.init.headers['Idempotency-Key'] === 'notice-n1', 'a retried webhook cannot send the same email twice (idempotency key)')

r = await run({ kind: 'sent_back', message: 'PI-00012 was sent back: Mr Tan Ah Kow DOB 01/02/1980 wrong' })
ok(r.sent.length === 1, 'sent back: email sent')
const all = JSON.stringify(r.sent[0]?.body)
ok(!/Tan|Ah Kow|1980|DOB|wrong/.test(all), 'the typed send-back reason (which could name a client) is never in the email')
ok(/sent back to you\. Sign in to see what to change/.test(r.sent[0]?.body.text), 'it says to sign in to see what to change')

r = await run({ kind: 'reopened', message: 'PI-00012 was reopened by the ops team' })
ok(r.sent.length === 1 && /reopened/.test(r.sent[0].body.subject), 'reopened: email sent')

r = await run({ kind: 'case_completed', message: 'PI-00012 is completed. The case preparation is done.' })
ok(r.sent.length === 1 && /case preparation completed/.test(r.sent[0].body.subject) && !/illustrations/.test(r.sent[0].body.text), 'case preparation completed: email sent, no PI wording')
r = await run({ kind: 'appointment_confirmed', message: 'PI-00012: the appointment on 9 Dec 2026 is confirmed.' })
ok(r.sent.length === 1 && /appointment confirmed/.test(r.sent[0].body.subject) && !/Dec 2026/.test(r.sent[0].body.text), 'appointment confirmed: email sent without the date')

for (const kind of ['assigned', 'overdue', 'due_soon', 'comment', 'urgent', 'resubmitted']) {
  r = await run({ kind })
  ok(r.status === 200 && r.sent.length === 0, `"${kind}" notices are not emailed`)
}
r = await run({ prof: { ...profile, role: 'ops' } })
ok(r.sent.length === 0 && /ops role/.test(r.body), 'staff get no emails by default')
r = await run({ prof: { ...profile, role: 'ops' }, over: { EMAIL_ROLES: 'introducer,ops' } })
ok(r.sent.length === 1, 'EMAIL_ROLES can add staff later')
r = await run({ prof: { ...profile, email_alerts: false } })
ok(r.sent.length === 0 && /switched emails off/.test(r.body), 'an introducer who switched emails off gets none')
r = await run({ prof: { ...profile, active: false } })
ok(r.sent.length === 0, 'a switched-off account gets none')
r = await run({ prof: null })
ok(r.sent.length === 0, 'an unknown user gets none')
r = await run({ ref: null })
ok(r.sent.length === 0, 'a deleted request sends nothing')
r = await run({ ref: 'PI-1 <script>' })
ok(r.sent.length === 0, 'an odd reference is not put in an email')
r = await run({ secret: 'wrong' })
ok(r.status === 401 && r.sent.length === 0, 'a call without the webhook secret is refused')
r = await run({ over: { RESEND_API_KEY: '' } })
ok(r.status === 500 && /not configured/.test(r.body), 'missing settings say "not configured"')
r = await run({ resendOk: false })
ok(r.status === 502 && /Email provider error: 422/.test(r.body), 'an email provider error is passed on (shows in the function logs)')
r = await run({ prof: { ...profile, full_name: '<b>Sam</b>' } })
ok(r.sent[0] && !r.sent[0].body.html.includes('<b>Sam'), 'names are escaped in the HTML email')

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
