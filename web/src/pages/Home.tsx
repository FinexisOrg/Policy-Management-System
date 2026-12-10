import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { supabase } from '../lib/supabase'
import { fetchAll } from '../lib/requests'
import { APPOINTMENT_LABEL, DOCUMENTS_LABEL, dueInfo, fmtDate, introGroup, typeLabel } from '../lib/options'
import { useSettings } from '../lib/settings'
import { REQUEST_TYPES_ON, typeOn, visibleTypes } from '../lib/features'
import { MODULE_HOME, useModules, type ModuleKey } from '../lib/modules'
import { fmtNum } from '../lib/num'
import { blocking } from '../lib/kbAdmin'
import type { PiRequest } from '../lib/types'
import { StatusPill } from '../components/ui'

/** Introducer home (Kumar's PWS feedback, 3 Dec 2026): the module tiles under these names and descriptions, and their
 *  requests of the past 14 days below. Staff keep the module names from the database. */
const INTRO_TILE: Partial<Record<string, { name: string; description: string }>> = {
  pi_requests: { name: 'Requests', description: `Submit and track requests for ${[
    'policy illustrations', REQUEST_TYPES_ON.quote && 'quotes', REQUEST_TYPES_ON.case_prep && 'case preparation',
  ].filter(Boolean).join(', ').replace(/, ([^,]*)$/, ' and $1')}.` },
  product_matrix: { name: 'Product Matrix', description: 'Explore product features, coverage and key benefits across insurers.' },
  knowledge_hub: { name: 'Knowledge Hub', description: 'Find product information, premium financing updates and the latest promotions' },
}
export const LATEST_DAYS = 14
const caseOn = REQUEST_TYPES_ON.case_prep

/** Simple stroke icons, one per module and admin tool. */
const ICON: Record<string, ReactNode> = {
  pi_requests: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /><path d="M9 13h6M9 17h4" /></>,
  product_matrix: <><rect x="3" y="4" width="7" height="16" rx="1" /><rect x="14" y="4" width="7" height="16" rx="1" /></>,
  knowledge_hub: <><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z" /><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5" /></>,
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 11l2 2 4-4" /></>,
  access: <><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>,
  settings: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  audit: <><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" /><rect x="9" y="3" width="6" height="4" rx="1" /><path d="M9 12h6M9 16h4" /></>,
}
const Icon = ({ k }: { k: string }) => (
  <span className="tile-icon" aria-hidden="true">
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{ICON[k]}</svg>
  </span>
)

type Badge = { text: string; tone: 'info' | 'warn' | 'bad' }

/** Short counts on the PI Requests tile. Introducers never see urgency or deadlines (the database hides them anyway). */
function usePiBadges(on: boolean, introducer: boolean, soonHours: number): Badge[] {
  const [badges, setBadges] = useState<Badge[]>([])
  useEffect(() => {
    if (!on) return
    let live = true
    // Open requests only (the counts never use completed ones), read in pages: Supabase stops at 1,000 rows a call.
    fetchAll<{ status: string; assignee_id: string | null; due_at: string | null; paused_at: string | null; request_type: string | null }>((a, b) =>
      supabase.from('request_list').select('status, assignee_id, due_at, paused_at, request_type').not('status', 'in', '(completed,removed)').order('id').range(a, b)
    ).then((all) => {
      const data = all.filter((r) => typeOn(r.request_type))
      if (!live) return
      const out: Badge[] = []
      if (introducer) {
        const prog = data.filter((r) => introGroup(r.status) === 'in_progress').length
        const back = data.filter((r) => r.status === 'sent_back').length
        if (prog) out.push({ text: `${fmtNum(prog)} in progress`, tone: 'info' })
        if (back) out.push({ text: `${fmtNum(back)} sent back to you`, tone: 'warn' })
      } else {
        const pool = data.filter((r) => r.status === 'submitted' && !r.assignee_id).length
        const late = data.filter((r) => dueInfo(r, soonHours)?.overdue).length
        if (pool) out.push({ text: `${fmtNum(pool)} unassigned`, tone: 'info' })
        if (late) out.push({ text: `${fmtNum(late)} overdue`, tone: 'bad' })
      }
      setBadges(out)
    }, () => {})
    return () => { live = false }
  }, [on, introducer, soonHours])
  return badges
}

/** Counts on the Knowledge Hub tile for ops and bsd: products read but not yet reviewed, products that cannot be
 *  found in search, and documents running out of date. */
function useKbBadges(on: boolean): Badge[] {
  const [badges, setBadges] = useState<Badge[]>([])
  useEffect(() => {
    if (!on) return
    let live = true
    Promise.all([
      supabase.from('kb_documents').select('valid_until, replaced_by'),
      supabase.from('kb_products').select('auto_read, missing, status'),
    ]).then(([d, p]) => {
      if (!live) return
      const soon = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10)
      const docs = (d.data ?? []) as { valid_until: string | null; replaced_by: string | null }[]
      const prods = (p.data ?? []) as { auto_read: boolean; missing: string[] | null; status: string }[]
      const auto = prods.filter((x) => x.auto_read && x.status === 'verified').length
      const stuck = prods.filter((x) => x.status !== 'withdrawn' && blocking(x.missing).length > 0).length
      const expiring = docs.filter((x) => !x.replaced_by && x.valid_until && x.valid_until <= soon).length
      const out: Badge[] = []
      if (auto) out.push({ text: `${fmtNum(auto)} not yet reviewed`, tone: 'info' })
      if (stuck) out.push({ text: `${fmtNum(stuck)} not searchable`, tone: 'warn' })
      if (expiring) out.push({ text: `${fmtNum(expiring)} document${expiring === 1 ? '' : 's'} expiring`, tone: 'warn' })
      setBadges(out)
    })
    return () => { live = false }
  }, [on])
  return badges
}

function Tile({ to, icon, name, description, badges = [], soon, compact }: {
  to?: string; icon: string; name: string; description: string; badges?: Badge[]; soon?: boolean; compact?: boolean
}) {
  const body = (
    <>
      {!compact && <Icon k={icon} />}
      <strong className="tile-name">{name}</strong>
      <span className="small muted">{description}</span>
      {(soon || badges.length > 0) && (
        <span className="tile-badges">
          {soon ? <span className="pill grey">Coming soon</span> : badges.map((b) => <span key={b.text} className={`pill ${b.tone}`}>{b.text}</span>)}
        </span>
      )}
    </>
  )
  return to
    ? <Link to={to} className="queue-item tile">{body}</Link>
    : <div className="queue-item tile disabled" aria-disabled="true">{body}</div>
}

/** The introducer's requests submitted in the past 14 days, newest first, with their own clients' real names. */
function LatestRequests() {
  const [rows, setRows] = useState<(PiRequest & { client: string })[] | null>(null)
  useEffect(() => {
    let live = true
    const since = new Date(Date.now() - LATEST_DAYS * 86_400_000).toISOString()
    fetchAll<PiRequest>((a, b) => supabase.from('request_list').select('*').gte('submitted_at', since).neq('status', 'removed')
      .order('submitted_at', { ascending: false }).order('id').range(a, b))
      .then(async (got) => {
        const reqs = visibleTypes(got)
        const ids = reqs.map((r) => r.id)
        const names: Record<string, string> = {}
        for (let i = 0; i < ids.length; i += 200) {
          const { data } = await supabase.from('request_clients').select('request_id, client_name').in('request_id', ids.slice(i, i + 200))
          for (const c of (data ?? []) as { request_id: string; client_name: string }[]) names[c.request_id] = c.client_name
        }
        if (live) setRows(reqs.map((r) => ({ ...r, client: names[r.id] ?? '' })))
      }, () => { if (live) setRows([]) })
    return () => { live = false }
  }, [])
  return (
    <section className="card" aria-label="My latest requests">
      <div className="row between">
        <h2 style={{ margin: 0, fontSize: 18 }}>My Latest Requests</h2>
        <span className="row small"><span className="muted">Past {fmtNum(LATEST_DAYS)} days</span><Link to="/backlog">All my requests</Link></span>
      </div>
      {rows === null ? <p className="muted small" style={{ margin: 0 }}>Loading…</p>
        : !rows.length ? <p className="muted small" style={{ margin: 0 }}>No requests in the past {fmtNum(LATEST_DAYS)} days. <Link to="/requests/new">New request</Link></p>
        : (
          <div className="tablewrap">
            <table aria-label="My latest requests">
              <thead><tr><th>Reference</th><th>Type</th><th>Client</th><th>Request</th>{caseOn && <><th>Appointment</th><th>Documents</th></>}<th>Submitted</th></tr></thead>
              <tbody>
                {rows.map((r) => {
                  const isCase = r.request_type === 'case_prep'
                  return (
                    <tr key={r.id}>
                      <td><Link to={`/requests/${r.id}`}><strong>{r.ref}</strong></Link></td>
                      <td>{typeLabel(r.request_type)}</td>
                      <td>{r.client || '—'}</td>
                      <td><StatusPill status={r.status} /></td>
                      {caseOn && <><td>{isCase && r.appointment_status
                        ? <span className={`pill ${r.appointment_status === 'confirmed' ? 'ok' : 'warn'}`}>{APPOINTMENT_LABEL[r.appointment_status]}</span> : '–'}</td>
                      <td>{isCase && r.documents_status
                        ? <span className={`pill ${r.documents_status === 'received' ? 'ok' : 'warn'}`}>{DOCUMENTS_LABEL[r.documents_status]}</span> : '–'}</td></>}
                      <td>{fmtDate(r.submitted_at)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
    </section>
  )
}

/** The first page after login: one tile per module this user can open. Live modules open; planned ones say coming soon.
 *  Admins get their admin tools instead (they do not work on requests). */
export default function Home() {
  const { profile, modules, has } = useAuth()
  const settings = useSettings()
  const all = useModules()
  const admin = has('admin')
  const intro = has('introducer')
  const mine = all.filter((m) => modules.includes(m.key))
  const badges = usePiBadges(!admin && modules.includes('pi_requests'), intro, settings.due_soon_hours)
  const kbBadges = useKbBadges(!admin && !intro && modules.includes('knowledge_hub'))
  const first = (profile?.full_name || '').trim().split(/\s+/)[0]
  const hour = new Date().getHours()
  const hello = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'

  return (
    <main className="page">
      <div>
        <h1 style={{ margin: 0 }}>{hello}{first ? `, ${first}` : ''}</h1>
        {admin && <p className="muted" style={{ margin: '6px 0 0' }}>Admin tools. Admins manage the system and do not see requests or client details.</p>}
      </div>

      {admin ? (
        <nav className="tiles" aria-label="Admin tools">
          <Tile to="/admin/users" icon="users" name="Users And Roles" description="Add people, set roles, import or export users." />
          <Tile to="/admin/access" icon="access" name="Module Access" description="Switch modules on or off for each role or person." />
          <Tile to="/admin/settings" icon="settings" name="Deadline Settings" description="Request deadline and due-soon warning." />
          <Tile to="/admin/audit" icon="audit" name="Audit Log" description="Who did what and when, with filters." />
        </nav>
      ) : mine.length === 0 ? (
        <div className="card">
          <p style={{ margin: 0 }}>You don't have access to any modules yet. Ask an admin to switch one on for you.</p>
        </div>
      ) : (
        <nav className={`tiles${intro ? ' compact' : ''}`} aria-label="Modules">
          {mine.map((m) => {
            const to = m.live ? (intro && m.key === 'pi_requests' ? '/backlog' : MODULE_HOME[m.key as ModuleKey]) : undefined
            const t = intro ? INTRO_TILE[m.key] : undefined
            return <Tile key={m.key} to={to} icon={m.key} name={t?.name ?? m.name} description={t?.description ?? m.description} compact={intro}
              badges={m.key === 'pi_requests' ? badges : m.key === 'knowledge_hub' ? kbBadges : []} soon={!to} />
          })}
        </nav>
      )}

      {intro && modules.includes('pi_requests') && <LatestRequests />}

      {admin && <p className="small muted" style={{ margin: 0 }}>
        If an admin also needs to work on requests, give them a separate login with that role (one role per login).
      </p>}
    </main>
  )
}
