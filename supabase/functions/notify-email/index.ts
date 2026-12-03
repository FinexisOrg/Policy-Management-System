// notify-email: emails introducers when their PIs are ready, or a request is sent back or reopened, and when a case
// preparation request is completed or its appointment is confirmed.
//
// Kumar, 2 Dec 2026: "email introducers when a PI pack is ready or a request is sent back". Introducers otherwise only
// find out by signing in. Staff (ops, BSD, admin) get no emails for now; EMAIL_ROLES can widen that later.
//
// How it runs: a Supabase Database Webhook on INSERT into public.notifications calls this Edge Function, which sends
// one email through Resend's HTTP API (Edge Functions cannot use ordinary SMTP). Setup: supabase/cloud/README.md,
// "Email alerts for introducers". It uses only fetch, no imports, so it can be pasted into the dashboard editor.
//
// PDPA: the email holds only the PI number, a fixed sentence and a link to sign in. It never holds client names,
// contact details, dates of birth, the send-back reason or any other text typed by a person (a reason could mention
// a client). The introducer reads the details after signing in. Each introducer can switch emails off on their
// Notifications page (profiles.email_alerts). Resend sees the introducer's email address and the PI number: include it
// in the outsourcing / PDPA review.
//
// Secrets (Edge Functions > Secrets):
//   RESEND_API_KEY   the API key from Resend
//   EMAIL_FROM       e.g. "PWS Service Hub <alerts@yourdomain.sg>" (the domain must be verified in Resend)
//   APP_URL          the web app address, e.g. https://policy-management-systems.pages.dev
//   WEBHOOK_SECRET   any long random text; the webhook sends it in the x-webhook-secret header
//   EMAIL_ROLES      optional, default "introducer" (comma-separated roles that get emails)
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase automatically.

export type Env = (name: string) => string | undefined

interface NotificationRow { id: string; user_id: string; request_id: string | null; kind: string; message: string }

/** What each kind of notice says by email. Kinds not listed here are not emailed. */
export const EMAILS: Record<string, { subject: (ref: string) => string; line: (ref: string) => string }> = {
  completed: { subject: (ref) => `${ref}: your policy illustrations are ready`, line: (ref) => `${ref} is completed. Your policy illustrations are ready to download.` },
  sent_back: { subject: (ref) => `${ref} was sent back to you`, line: (ref) => `${ref} was sent back to you. Sign in to see what to change, then resubmit it.` },
  reopened: { subject: (ref) => `${ref} was reopened`, line: (ref) => `${ref} was reopened by the ops team. Sign in to see why.` },
  // Case preparation requests (3 Dec 2026). The email never names the date (a person typed it) beyond "your appointment".
  case_completed: { subject: (ref) => `${ref}: case preparation completed`, line: (ref) => `${ref} is completed. The case preparation is done.` },
  appointment_confirmed: { subject: (ref) => `${ref}: appointment confirmed`, line: (ref) => `The appointment for ${ref} is confirmed. Sign in to see the date.` },
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

export async function handle(req: Request, env: Env, fetchFn: typeof fetch = fetch): Promise<Response> {
  const secret = env('WEBHOOK_SECRET')
  if (!secret || req.headers.get('x-webhook-secret') !== secret) return new Response('Forbidden', { status: 401 })
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 })

  const body = await req.json().catch(() => null)
  const n = body?.record as NotificationRow | undefined
  if (body?.type !== 'INSERT' || body?.table !== 'notifications' || !n?.user_id) return json({ skipped: 'not a new notification' })
  const email = EMAILS[n.kind]
  if (!email || !n.request_id) return json({ skipped: `no email for "${n.kind}" notices` })

  const url = env('SUPABASE_URL'), key = env('SUPABASE_SERVICE_ROLE_KEY')
  const apiKey = env('RESEND_API_KEY'), from = env('EMAIL_FROM'), app = (env('APP_URL') ?? '').replace(/\/$/, '')
  if (!url || !key || !apiKey || !from) return new Response('Email alerts are not configured', { status: 500 })
  const roles = (env('EMAIL_ROLES') || 'introducer').split(',').map((r) => r.trim()).filter(Boolean)
  const headers = { apikey: key, Authorization: `Bearer ${key}` }

  const pr = await fetchFn(`${url}/rest/v1/profiles?id=eq.${encodeURIComponent(n.user_id)}&select=email,full_name,active,role,email_alerts`, { headers })
  if (!pr.ok) return new Response('Could not read the profile', { status: 502 })
  const [p] = (await pr.json()) as { email: string; full_name: string; active: boolean; role: string | null; email_alerts: boolean }[]
  if (!p?.email || !p.active || !p.role) return json({ skipped: 'user has no access' })
  if (!roles.includes(p.role)) return json({ skipped: `no emails for the ${p.role} role` })
  if (p.email_alerts === false) return json({ skipped: 'user switched emails off' })

  // The PI number from the request itself (not from the notice text, which may hold a typed reason).
  const rr = await fetchFn(`${url}/rest/v1/pi_requests?id=eq.${encodeURIComponent(n.request_id)}&select=ref`, { headers })
  if (!rr.ok) return new Response('Could not read the request', { status: 502 })
  const ref = ((await rr.json()) as { ref: string }[])[0]?.ref
  if (!ref || !/^PI-[A-Z0-9-]+$/.test(ref)) return json({ skipped: 'request not found' })

  const first = (p.full_name || '').trim().split(/\s+/)[0] || 'there'
  const link = app ? `${app}/requests/${n.request_id}` : ''
  const subject = `PWS Service Hub: ${email.subject(ref)}`
  const footer = 'You get this because email alerts are on. Switch them off on the Notifications page of the PWS Service Hub.'
  const text = `Hi ${first},\n\n${email.line(ref)}\n\n${link ? `Open it (sign-in needed): ${link}\n\n` : ''}${footer}`
  const html = `<p>Hi ${esc(first)},</p><p><strong>${esc(email.line(ref))}</strong></p>` +
    (link ? `<p><a href="${esc(link)}">Open ${esc(ref)}</a> (sign-in needed)</p>` : '') +
    `<p style="color:#666;font-size:12px">${esc(footer)}</p>`

  const sent = await fetchFn('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': `notice-${n.id}` },
    body: JSON.stringify({ from, to: [p.email], subject, text, html }),
  })
  if (!sent.ok) return new Response(`Email provider error: ${sent.status} ${await sent.text()}`, { status: 502 })
  return json({ sent: true })
}

// deno-lint-ignore no-explicit-any
const D = (globalThis as any).Deno
if (D?.serve) D.serve((req: Request) => handle(req, (k) => D.env.get(k)))
