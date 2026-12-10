// Supabase Edge Function: lets an admin user create a new login from the Admin page.
//
// Why a server function: creating a user needs the service_role (secret) key, which must never be in the
// web app. This function runs on Supabase's servers, where that key is provided automatically.
//
// What it does, in order:
//   1. Checks the caller is signed in and is an active admin user (the database rule has_role('admin')).
//   2. Creates the login (email + temporary password, already confirmed).
//   3. Gives it the chosen role, name and firm by calling admin_update_user AS THE CALLER, so the database
//      checks admin again and the audit log records who did it. If that fails, the new login is deleted again.
//
// It also resets a person's password (body { action: 'reset_password', user_id }): the password is always
// RESET_PASSWORD below, the person is marked so the app asks them to choose their own at next sign-in
// (user_metadata.must_change_password), and the audit log records who reset whose password, never the password.
//
// Deploy: see supabase/cloud/README.md ("Let admins create users"). It uses only fetch, no imports, so it can
// be pasted into the dashboard editor as one file.

const ROLES = ['introducer', 'ops', 'bsd', 'admin'] as const
const MIN_PASSWORD = 8
/** The password an admin's "Reset password" sets (Kumar's choice). The person must change it at next sign-in. */
export const RESET_PASSWORD = 'Finexis2026!'

export interface Env { url: string; anonKey: string; serviceKey: string }

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
}
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json' } })

async function readError(r: Response) {
  const t = await r.text()
  try { const j = JSON.parse(t); return String(j.msg || j.message || j.error_description || j.error || t) } catch { return t }
}

export async function handle(req: Request, env: Env): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return reply(405, { error: 'Use POST' })
  if (!env.url || !env.anonKey || !env.serviceKey) return reply(500, { error: 'Function is missing its Supabase settings' })

  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
  if (!token) return reply(401, { error: 'Sign in first' })

  // 1. Who is calling, and are they an admin? Both answered by Supabase with the caller's own token.
  const me = await fetch(`${env.url}/auth/v1/user`, { headers: { apikey: env.anonKey, authorization: `Bearer ${token}` } })
  if (!me.ok) return reply(401, { error: 'Your session has expired. Sign in again.' })
  const asCaller = { apikey: env.anonKey, authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  const isAdmin = await fetch(`${env.url}/rest/v1/rpc/has_role`, { method: 'POST', headers: asCaller, body: JSON.stringify({ r: 'admin' }) })
  let body: Record<string, unknown>
  try { body = await req.json() } catch { return reply(400, { error: 'Send the details as JSON' }) }
  const resetting = body.action === 'reset_password'
  if (!isAdmin.ok || (await isAdmin.json()) !== true) {
    return reply(403, { error: resetting ? 'Only an admin can reset passwords' : 'Only an admin can create users' })
  }
  const admin = { apikey: env.serviceKey, authorization: `Bearer ${env.serviceKey}`, 'content-type': 'application/json' }
  if (resetting) return resetPassword(String(body.user_id ?? ''), String((await me.json()).id ?? ''), env, admin)

  // Check the form.
  const email = String(body.email ?? '').trim().toLowerCase()
  const password = String(body.password ?? '')
  const fullName = String(body.full_name ?? '').trim()
  const company = String(body.company ?? '').trim()
  const role = String(body.role ?? '')
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply(400, { error: 'Enter a valid email address' })
  if (password.length < MIN_PASSWORD) return reply(400, { error: `The temporary password needs at least ${MIN_PASSWORD} characters` })
  if (!fullName) return reply(400, { error: 'Enter the person’s name' })
  if (!(ROLES as readonly string[]).includes(role)) return reply(400, { error: 'Choose a role: introducer, ops, bsd or admin' })

  // 2. Create the login. Only this call uses the secret key.
  const created = await fetch(`${env.url}/auth/v1/admin/users`, {
    method: 'POST', headers: admin,
    body: JSON.stringify({ email, password, email_confirm: true, user_metadata: { full_name: fullName } }),
  })
  if (!created.ok) {
    const msg = await readError(created)
    if (created.status === 422 && /already|exists|registered/i.test(msg)) return reply(409, { error: `${email} already has an account` })
    return reply(400, { error: msg })
  }
  const user = await created.json()
  const id: string = user.id ?? user.user?.id

  // 3. Role, name and firm, as the caller (database re-checks admin and writes the audit log).
  const assign = await fetch(`${env.url}/rest/v1/rpc/admin_update_user`, {
    method: 'POST', headers: asCaller,
    body: JSON.stringify({ p_user: id, p_role: role, p_active: true, p_full_name: fullName, p_company: company }),
  })
  if (!assign.ok) {
    const msg = await readError(assign)
    await fetch(`${env.url}/auth/v1/admin/users/${id}`, { method: 'DELETE', headers: admin })
    return reply(400, { error: `Could not set the role, so the account was not created: ${msg}` })
  }
  return reply(200, { id, email, role, full_name: fullName })
}

/** Sets RESET_PASSWORD on another person's login, asks them to change it at next sign-in, and writes the audit log. */
async function resetPassword(userId: string, callerId: string, env: Env, admin: Record<string, string>): Promise<Response> {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) return reply(400, { error: 'Choose the person whose password to reset' })
  if (userId === callerId) return reply(400, { error: 'Change your own password under Account instead' })
  const found = await fetch(`${env.url}/auth/v1/admin/users/${userId}`, { headers: admin })
  if (!found.ok) return reply(404, { error: 'That person has no login' })
  const email = String((await found.json()).email ?? '')
  const changed = await fetch(`${env.url}/auth/v1/admin/users/${userId}`, {
    method: 'PUT', headers: admin,
    body: JSON.stringify({ password: RESET_PASSWORD, user_metadata: { must_change_password: true } }),
  })
  if (!changed.ok) return reply(400, { error: `Could not reset the password: ${await readError(changed)}` })
  // Audit entry in the caller's name. The password itself is never written anywhere.
  const logged = await fetch(`${env.url}/rest/v1/audit_log`, {
    method: 'POST', headers: { ...admin, prefer: 'return=minimal' },
    body: JSON.stringify({ actor_id: callerId, action: 'user.password_reset', entity: 'profile', entity_id: userId, details: {} }),
  })
  return reply(200, { id: userId, email, password: RESET_PASSWORD, audited: logged.ok })
}

// Runs on Supabase (Deno). Not used when the test gateway imports handle() directly.
declare const Deno: { env: { get(k: string): string | undefined }; serve(h: (r: Request) => Promise<Response>): void } | undefined
if (typeof Deno !== 'undefined') {
  Deno.serve((req) => handle(req, {
    url: Deno!.env.get('SUPABASE_URL') ?? '',
    anonKey: Deno!.env.get('SUPABASE_ANON_KEY') ?? '',
    serviceKey: Deno!.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  }))
}
