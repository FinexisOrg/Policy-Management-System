import { useState, type FormEvent } from 'react'
import { supabase } from '../lib/supabase'
import { says } from '../lib/options'
import { useAuth } from '../lib/auth'

/** The password an admin's "Reset password" sets; it cannot be kept as the person's own. */
const ADMIN_RESET_PASSWORD = 'Finexis2026!'

/**
 * Opened from the "reset your password" email (the link signs the user in for this one step), or, with `forced`,
 * after an admin reset this person's password: they must choose their own before using the app.
 * The rest of the app stays closed until a new password is saved; "Cancel" signs out again.
 */
export default function ResetPassword({ forced = false }: { forced?: boolean }) {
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
    if (pw === ADMIN_RESET_PASSWORD) return setError('Choose a password different from the one the admin gave you.')
    setBusy(true)
    // Saving also clears the "change your password" mark an admin's reset put on the account; the app then opens.
    const { error } = await supabase.auth.updateUser(forced ? { password: pw, data: { must_change_password: false } } : { password: pw })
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
          <h1>{done ? 'Password Changed' : forced ? 'Choose Your Own Password' : 'Set A New Password'}</h1>
          {!done && forced && <p className="small" style={{ margin: 0 }}>An admin reset your password. Choose a new one that only you know to carry on.</p>}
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
