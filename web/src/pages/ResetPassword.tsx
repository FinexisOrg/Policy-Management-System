import { useState, type FormEvent } from 'react'
import { supabase } from '../lib/supabase'
import { says } from '../lib/options'
import { useAuth } from '../lib/auth'

/**
 * Opened from the "reset your password" email (the link signs the user in for this one step).
 * The rest of the app stays closed until a new password is saved; "Cancel" signs out again.
 */
export default function ResetPassword() {
  const { profile, clearRecovering } = useAuth()
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  async function save(e: FormEvent) {
    e.preventDefault()
    setError('')
    if (pw.length < 8) return setError('Use at least 8 characters.')
    if (pw !== pw2) return setError('The two passwords do not match.')
    setBusy(true)
    const { error } = await supabase.auth.updateUser({ password: pw })
    setBusy(false)
    if (error) return setError(/same|different from the old/i.test(error.message) ? 'Choose a password different from your old one.' : says(error.message))
    setPw(''); setPw2(''); setDone(true)
  }

  function carryOn() {
    window.history.replaceState(null, '', '/home')
    clearRecovering()
  }

  async function cancel() {
    window.history.replaceState(null, '', '/')
    clearRecovering()
    await supabase.auth.signOut()
  }

  return (
    <div className="login">
      <div className="card">
        <div className="login-head">
          <div className="brand-mark"><span className="brand-logo" aria-hidden="true">P</span>PWS Service Hub</div>
          <h1>{done ? 'Password Changed' : 'Set A New Password'}</h1>
          {!done && <p className="small muted" style={{ margin: 0 }}>For {profile?.email ?? 'your account'}. Use at least 8 characters.</p>}
        </div>
        {done ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="notice ok small" role="status">Your new password is saved. Use it next time you sign in.</div>
            <button type="button" className="btn primary" onClick={carryOn}>Continue</button>
          </div>
        ) : (
          <form onSubmit={save} aria-label="Set a new password" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <label className="field">New Password
              <input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
            </label>
            <label className="field">Repeat New Password
              <input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
            </label>
            {error && <div className="error" role="alert">{error}</div>}
            <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save New Password'}</button>
            <button type="button" className="linkbtn" onClick={cancel}>Cancel And Sign Out</button>
          </form>
        )}
      </div>
    </div>
  )
}
