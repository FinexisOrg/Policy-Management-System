import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { fmtDateTime, says } from '../lib/options'
import { useAuth } from '../lib/auth'
import type { Notice } from '../lib/notifications'
import { HIDDEN_NOTICE_KINDS } from '../lib/features'

const ICON: Record<string, string> = {
  sent_back: '↩', completed: '✓', case_completed: '✓', appointment_confirmed: '📅', due_soon: '⏰', overdue: '⚠', assigned: '→', resubmitted: '↻', comment: '💬',
  urgent: '❗', reopened: '↺',
}

/** Introducers can have an email when their PIs are ready, a request is sent back or reopened (2 Dec 2026, Kumar).
 *  The email carries only the PI number and a link, never client details (see supabase/functions/notify-email). */
function EmailAlerts() {
  const { profile } = useAuth()
  const [on, setOn] = useState<boolean | null>(null)
  const [msg, setMsg] = useState('')
  useEffect(() => {
    if (!profile) return
    supabase.from('profiles').select('email_alerts').eq('id', profile.id).maybeSingle().then(({ data }) => setOn(data?.email_alerts ?? true))
  }, [profile])
  if (on === null) return null
  async function change(v: boolean) {
    setOn(v); setMsg('')
    const { error } = await supabase.rpc('set_email_alerts', { p_on: v })
    if (error) { setOn(!v); setMsg(says(error.message)) } else setMsg(v ? 'Emails are on.' : 'Emails are off.')
  }
  return (
    <div className="card email-alerts">
      <label className="row" style={{ gap: 8 }}>
        <input type="checkbox" checked={on} onChange={(e) => change(e.target.checked)} />
        Email me at {profile?.email} when my PIs are ready, or a request is sent back or reopened
      </label>
      <p className="small muted" style={{ margin: '6px 0 0' }}>The email gives only the PI number and a link to sign in. It never contains client details.</p>
      {msg && <p className="small" role="status" style={{ margin: '6px 0 0' }}>{msg}</p>}
    </div>
  )
}

export default function Notifications() {
  const { has } = useAuth()
  const [rows, setRows] = useState<Notice[] | null>(null)
  const load = useCallback(async () => {
    let q = supabase.from('notifications').select('*')
    if (HIDDEN_NOTICE_KINDS.length) q = q.not('kind', 'in', `(${HIDDEN_NOTICE_KINDS.join(',')})`)
    const { data } = await q.order('created_at', { ascending: false }).limit(100)
    setRows((data as Notice[]) ?? [])
  }, [])
  useEffect(() => { load() }, [load])

  async function markRead(ids: string[] | null) {
    await supabase.rpc('mark_notifications_read', { p_ids: ids })
    window.dispatchEvent(new Event('notifications-changed'))
    load()
  }

  if (!rows) return <div className="empty">Loading…</div>
  const unread = rows.filter((n) => !n.read_at).length
  return (
    <main className="page">
      <div className="row between">
        <h1>Notifications</h1>
        {unread > 0 && <button className="btn" onClick={() => markRead(null)}>Mark All As Read</button>}
      </div>
      {has('introducer') && <EmailAlerts />}
      <div className="card" style={{ padding: 0 }}>
        <ul className="notices">
          {rows.map((n) => (
            <li key={n.id} className={`${n.read_at ? '' : 'unread'} ${n.kind}`}>
              <span className="nicon" aria-hidden="true">{ICON[n.kind] ?? '•'}</span>
              <Link to={`/requests/${n.request_id}`} onClick={() => !n.read_at && markRead([n.id])}>{n.message}</Link>
              <span className="small muted">{fmtDateTime(n.created_at)}</span>
            </li>
          ))}
        </ul>
        {!rows.length && <div className="empty">No notifications yet.</div>}
      </div>
    </main>
  )
}
