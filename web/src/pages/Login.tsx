import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { says } from '../lib/options'
import { RESET_PATH, resetLinkError, useAuth } from '../lib/auth'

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

export default function Login() {
  const [email, setEmail] = useState(LOCAL ? 'introducer1@example.com' : '')
  const [password, setPassword] = useState(LOCAL ? 'password123' : '')
  const linkError = resetLinkError()
  const [error, setError] = useState(linkError)
  const [info, setInfo] = useState('')
  const [busy, setBusy] = useState(false)
  // "Forgot password?" swaps the form for one that only asks for the email.
  const [forgotMode, setForgotMode] = useState(!!linkError)
  const { clearRecovering } = useAuth()
  const nav = useNavigate()

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setBusy(true); setError(''); setInfo('')
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) setError(says(error.message))
    else { clearRecovering(); nav('/home', { replace: true }) }   // every login starts on the module picker
    setBusy(false)
  }

  // Sends Supabase's password-reset email. The answer is the same whether or not the email has an account,
  // so nobody can use this page to find out who has one. The email holds only the link, never client details.
  async function forgot(e: FormEvent) {
    e.preventDefault()
    setError(''); setInfo('')
    const to = email.trim()
    if (!to) { setError('Enter the email you sign in with.'); return }
    setBusy(true)
    const { error } = await supabase.auth.resetPasswordForEmail(to, { redirectTo: window.location.origin + RESET_PATH })
    setBusy(false)
    if (error && (error.status === 429 || /rate limit|too many|seconds/i.test(error.message))) {
      setError('Too many reset requests. Please wait a few minutes and try again.')
      return
    }
    if (error && error.status !== undefined && error.status >= 500) {
      setError('The reset email could not be sent right now. Please try again later.')
      return
    }
    setInfo('If an account uses that email, a link to set a new password is on its way. It can take a few minutes; check your spam folder too. The link works once and expires after an hour.')
  }

  function showForgot(on: boolean) {
    setForgotMode(on); setError(''); setInfo('')
    if (on) setPassword('')
  }

  if (forgotMode) {
    return (
      <div className="login">
        <div className="card">
          <div className="login-head">
            <div className="brand-mark"><span className="brand-logo" aria-hidden="true">P</span>PWS Service Hub</div>
            <h1>Forgot password</h1>
            <p className="small muted" style={{ margin: 0 }}>Enter the email you sign in with. We'll send a link to set a new password.</p>
          </div>
          <form onSubmit={forgot} style={{ display: 'flex', flexDirection: 'column', gap: 12 }} aria-label="Forgot password">
            <label className="field">Email
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" required />
            </label>
            {error && <div className="error" role="alert">{error}</div>}
            {info && <div className="notice ok small" role="status">{info}</div>}
            <button className="btn primary" disabled={busy}>{busy ? 'Sending…' : info ? 'Send again' : 'Send reset link'}</button>
            <button type="button" className="linkbtn" onClick={() => showForgot(false)}>Back to sign in</button>
          </form>
        </div>
      </div>
    )
  }

  return (
    <div className="login">
      <div className="card">
        <div className="login-head">
          <div className="brand-mark"><span className="brand-logo" aria-hidden="true">P</span>PWS Service Hub</div>
          <h1>Sign in</h1>
          <p className="muted small" style={{ margin: 0 }}>Use the email and password your admin gave you.</p>
        </div>
        <form onSubmit={onSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <label className="field">Email
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
          </label>
          <label className="field">Password
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          </label>
          {error && <div className="error" role="alert">{error}</div>}
          {info && <div className="small muted" role="status">{info}</div>}
          <button className="btn primary" disabled={busy}>Sign in</button>
          <button type="button" className="linkbtn" onClick={() => showForgot(true)}>Forgot password?</button>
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
