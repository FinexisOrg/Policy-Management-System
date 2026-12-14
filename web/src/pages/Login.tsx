import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { says } from '../lib/options'
import { resetLinkError, useAuth } from '../lib/auth'

const SAMPLE = [
  ['introducer1@example.com', 'Introducer Sam'],
  ['introducer2@example.com', 'Introducer Dana'],
  ['ops1@example.com', 'Ops Olivia'],
  ['ops2@example.com', 'Ops Omar'],
  ['bsd@example.com', 'BSD Pat'],
  ['admin@example.com', 'Admin Alex'],
]

// Sample-login shortcuts only appear against a local Supabase, never a hosted project.
const LOCAL = /127\.0\.0\.1|localhost/.test(import.meta.env.VITE_SUPABASE_URL ?? '')

// No "Forgot password?" email: only an admin resets passwords (Admin > Users > Reset Password); the person then
// must choose their own password before the app opens (ResetPassword forced).
export default function Login() {
  const [email, setEmail] = useState(LOCAL ? 'introducer1@example.com' : '')
  const [password, setPassword] = useState(LOCAL ? 'password123' : '')
  const linkError = resetLinkError()
  const [error, setError] = useState(linkError)
  const [busy, setBusy] = useState(false)
  const { clearRecovering } = useAuth()
  const nav = useNavigate()

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setBusy(true); setError('')
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) setError(says(error.message))
    else { clearRecovering(); nav('/home', { replace: true }) }   // every login starts on the module picker
    setBusy(false)
  }

  return (
    <div className="login">
      <div className="card">
        <div className="login-head">
          <div className="brand-mark"><span className="brand-logo" aria-hidden="true">P</span>PWS Service Hub</div>
          <h1>Sign In</h1>
          <p className="muted small" style={{ margin: 0 }}>Use the email and password your admin gave you. Forgot your password? Ask your admin to reset it.</p>
        </div>
        <form onSubmit={onSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <label className="field">Email
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
          </label>
          <label className="field">Password
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          </label>
          {error && <div className="error" role="alert">{error}</div>}
          <button className="btn primary" disabled={busy}>Sign In</button>
        </form>
        {LOCAL && (
          <div className="small muted">
            <p style={{ margin: '0 0 6px' }}>Prototype sample logins (password <code>password123</code>):</p>
            <div className="chips">
              {SAMPLE.map(([e, label]) => (
                <button key={e} type="button" className="chip" style={{ border: 0, cursor: 'pointer' }}
                  onClick={() => { setEmail(e); setPassword('password123') }}>{label}</button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
