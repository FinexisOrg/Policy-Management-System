import { supabase } from './supabase'
import { says } from './options'
import type { Role } from './types'
import { plain } from './num.ts'

/** A readable temporary password, e.g. "Kite-7342-Moss". */
export function tempPassword() {
  const words = ['Kite', 'Moss', 'Reef', 'Pine', 'Lark', 'Opal', 'Fern', 'Dune', 'Cove', 'Teal', 'Wren', 'Jade']
  const n = new Uint32Array(3); crypto.getRandomValues(n)
  return `${words[n[0] % words.length]}-${plain(1000 + (n[1] % 9000))}-${words[n[2] % words.length]}`
}

export interface NewUser { full_name: string; email: string; role: Role; company: string; password: string }

/** Creates a login with a role straight away (runs the admin-create-user server function). Returns an error message or ''. */
export async function createUser(u: NewUser): Promise<string> {
  const { error } = await supabase.functions.invoke('admin-create-user', {
    body: { ...u, company: u.role === 'introducer' ? u.company : '' },
  })
  return error ? functionError(error) : ''
}

/**
 * Resets another person's password to the fixed reset password (runs the admin-create-user server function, which
 * also asks them to change it at next sign-in and writes the audit log). Returns the new password, or an error.
 */
export async function resetPassword(userId: string): Promise<{ password: string; audited: boolean } | { error: string }> {
  const { data, error } = await supabase.functions.invoke('admin-create-user', { body: { action: 'reset_password', user_id: userId } })
  if (error) {
    const msg = await functionError(error)
    // An older copy of the function (before reset was added) reads the request as "create a user".
    return { error: /valid email address/i.test(msg) ? 'The admin-create-user server function needs redeploying before passwords can be reset (see supabase/cloud/README.md).' : msg }
  }
  const d = data as { password?: string; audited?: boolean }
  return { password: String(d.password ?? ''), audited: d.audited !== false }
}

async function functionError(error: Error): Promise<string> {
  let msg = says(error.message)
  const ctx = (error as { context?: Response }).context
  if (ctx && typeof ctx.json === 'function') {
    try { msg = says((await ctx.json()).error ?? msg) } catch { /* not JSON */ }
  } else if (/fetch|send a request|not found/i.test(msg)) {
    msg = 'Could not reach the user-creation function. It may not be deployed yet (see supabase/cloud/README.md, "Let admins create users").'
  }
  return msg
}
