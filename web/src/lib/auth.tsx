import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from './supabase'
import { isModuleKey } from './modules'
import type { Profile, Role } from './types'

interface AuthState {
  session: Session | null
  profile: Profile | null
  loading: boolean
  has: (r: Role) => boolean
  /** Modules the user can open (role default or the admin's per-user switch). */
  modules: string[]
  can: (module: string) => boolean
  /** True after the user opened a password-reset link, until they set a new password. */
  recovering: boolean
  clearRecovering: () => void
}

/** Where the reset email's link lands. Add it to Supabase Authentication > URL Configuration > Redirect URLs. */
export const RESET_PATH = '/reset-password'

// The reset link opens the app at /reset-password (with "type=recovery" in the address). Supabase also sends a
// PASSWORD_RECOVERY event, but it can fire before the app listens, so the address is checked too.
function openedFromResetLink() {
  if (typeof window === 'undefined' || resetLinkError()) return false
  return window.location.pathname === RESET_PATH || /type=recovery/.test(window.location.hash)
}

/** The error Supabase puts in the address when a reset link has expired or was already used. */
export function resetLinkError(): string {
  if (typeof window === 'undefined') return ''
  const params = new URLSearchParams(window.location.hash.replace(/^#/, '') || window.location.search)
  if (!params.get('error') && !params.get('error_code')) return ''
  return params.get('error_code') === 'otp_expired' || /expired|invalid/i.test(params.get('error_description') ?? '')
    ? 'That reset link has expired or has already been used. Ask your admin to reset your password.'
    : 'That reset link did not work. Ask your admin to reset your password.'
}

const Ctx = createContext<AuthState>({ session: null, profile: null, loading: true, has: () => false, modules: [], can: () => false, recovering: false, clearRecovering: () => {} })

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [modules, setModules] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [recovering, setRecovering] = useState(openedFromResetLink)

  async function loadProfile(s: Session | null) {
    if (!s) { setProfile(null); setModules([]); return }
    const [{ data }, mods] = await Promise.all([
      supabase.from('profiles').select('*').eq('id', s.user.id).maybeSingle(),
      supabase.rpc('my_modules'),
    ])
    // Before 1i-upgrade.sql is run the database has no modules yet: keep PI Requests working as before.
    setModules(mods.error ? ['pi_requests'] : ((mods.data as string[] | null) ?? []).filter(isModuleKey))
    setProfile((data as Profile) ?? null)
  }

  useEffect(() => {
    supabase.auth.getSession().then(async ({ data }) => {
      setSession(data.session)
      await loadProfile(data.session)
      setLoading(false)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((e, s) => {
      if (e === 'PASSWORD_RECOVERY') setRecovering(true)
      setSession(s); loadProfile(s)
    })
    return () => sub.subscription.unsubscribe()
  }, [])

  const has = (r: Role) => !!profile?.active && profile.role === r
  const can = (m: string) => modules.includes(m)
  return <Ctx.Provider value={{ session, profile, loading, has, modules, can, recovering, clearRecovering: () => setRecovering(false) }}>{children}</Ctx.Provider>
}

export const useAuth = () => useContext(Ctx)
