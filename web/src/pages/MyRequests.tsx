import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { fetchAll, useRequests } from '../lib/requests'
import { STATUS_LABEL, TYPE_PATH, daysSince, fmtDate, introGroup, says, summary, typeLabel } from '../lib/options'
import { StatusPill } from '../components/ui'
import { fmtNum } from '../lib/num'
import { REQUEST_TYPES_ON, SHOW_REQUEST_JOURNEY, TYPES_ON } from '../lib/features'
import type { PiRequest, SavedFilter } from '../lib/types'

/**
 * The introducer's My Requests page (Kumar's PWS feedback, 9 Dec 2026): a hub header, counts per request type with the
 * change against the 30 days before, the request journey, quick actions, then one table with a tab per request type.
 * Ops and BSD keep the Backlog page.
 */

type Kind = 'pi' | 'quote' | 'case_prep'
type Tab = 'all' | Kind
type SortKey = 'ref' | 'client' | 'type' | 'age' | 'submitted' | 'updated'
interface Filters { status: string; product: string; from: string; to: string; q: string }
const BLANK: Filters = { status: 'all', product: '', from: '', to: '', q: '' }
const kindOf = (r: PiRequest): Kind => (r.request_type === 'case_prep' || r.request_type === 'quote' ? r.request_type : 'pi')
const productOf = (r: PiRequest) => [r.insurer, r.plan_name].filter(Boolean).join(' ')
const DAY = 86_400_000

/** Simple stroke icons for the three request types and the totals. */
const ICONS: Record<Kind | 'total', ReactNode> = {
  pi: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /><path d="M9 17v-3M12 17v-5M15 17v-2" /></>,
  quote: <><rect x="5" y="3" width="14" height="18" rx="2" /><rect x="8" y="6" width="8" height="3" rx=".5" /><path d="M8.5 13h.01M12 13h.01M15.5 13h.01M8.5 17h.01M12 17h.01M15.5 17h.01" /></>,
  case_prep: <><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></>,
  total: <><path d="M12 3 3 8l9 5 9-5z" /><path d="m3 12 9 5 9-5" /><path d="m3 16 9 5 9-5" /></>,
}
export const TypeIcon = ({ k, size = 22 }: { k: Kind | 'total'; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[k]}</svg>
)

const PLURAL: Record<Kind, string> = { pi: 'Policy Illustrations', quote: 'Quotes', case_prep: 'Case Preparation' }
const TAB_LABEL: Record<Tab, string> = { all: 'All Requests', pi: 'Illustration', quote: 'Quotes', case_prep: 'Case Preparation' }
/** The request types shown (switched in lib/features.ts). */
const KINDS: Kind[] = TYPES_ON
const ONLY_PI = KINDS.length === 1

/** "+20%" against the 30 days before; null when there is nothing to compare with. */
function trend(rows: PiRequest[]) {
  const now = Date.now()
  const at = (r: PiRequest) => new Date(r.submitted_at).getTime()
  const last = rows.filter((r) => at(r) > now - 30 * DAY).length
  const prior = rows.filter((r) => at(r) <= now - 30 * DAY && at(r) > now - 60 * DAY).length
  if (!prior) return last ? { text: `${fmtNum(last)} new`, up: true } : null
  const pct = Math.round(((last - prior) / prior) * 100)
  return { text: `${pct > 0 ? '+' : ''}${fmtNum(pct)}%`, up: pct >= 0 }
}

function fmtUpdated(s: string) {
  const d = new Date(s)
  return <>{fmtDate(s)}<br /><span className="muted">{d.toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit' })}</span></>
}

type SortState = { key: SortKey; asc: boolean }
function SortTh({ k, sort, onSort, children, className }: { k: SortKey; sort: SortState; onSort: (s: SortState) => void; children: ReactNode; className?: string }) {
  const on = sort.key === k
  return (
    <th className={className} aria-sort={on ? (sort.asc ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="sort-btn" onClick={() => onSort({ key: k, asc: on ? !sort.asc : k === 'ref' || k === 'client' || k === 'type' })}>
        {children}<span aria-hidden="true" className={`sort-arrow${on ? ' on' : ''}`}>{on ? (sort.asc ? '↑' : '↓') : '↑↓'}</span>
      </button>
    </th>
  )
}

export default function MyRequests() {
  const nav = useNavigate()
  const { rows: all, loading, error: loadError } = useRequests()
  const rows = useMemo(() => all.filter((r) => r.status !== 'removed'), [all])
  const [clients, setClients] = useState<Record<string, string>>({})
  const [tab, setTab] = useState<Tab>('all')
  const [f, setF] = useState<Filters>(BLANK)
  const set = (patch: Partial<Filters>) => setF((s) => ({ ...s, ...patch }))
  const [sort, setSort] = useState<SortState>({ key: 'submitted', asc: false })
  const [more, setMore] = useState(false)
  const [newOpen, setNewOpen] = useState(false)
  const [rowMenu, setRowMenu] = useState('')
  const [saved, setSaved] = useState<SavedFilter[]>([])
  const [savedId, setSavedId] = useState('')
  const [saveName, setSaveName] = useState<string | null>(null)
  const [error, setError] = useState('')
  const newRef = useRef<HTMLDivElement>(null)

  // The introducer's own clients' names (only they can read them).
  useEffect(() => {
    fetchAll<{ request_id: string; client_name: string }>((a, b) => supabase.from('request_clients').select('request_id, client_name').order('request_id').range(a, b))
      .then((data) => setClients(Object.fromEntries(data.map((c) => [c.request_id, c.client_name]))), () => {})
  }, [])

  const loadSaved = useCallback(async () => {
    const { data } = await supabase.from('saved_filters').select('id, name, filters').order('name')
    setSaved((data as SavedFilter[]) ?? [])
  }, [])
  useEffect(() => { loadSaved() }, [loadSaved])

  // Close the pop-up menus on a click elsewhere or Escape.
  useEffect(() => {
    if (!newOpen && !rowMenu) return
    const click = (e: MouseEvent) => {
      const t = e.target as HTMLElement
      if (newOpen && newRef.current && !newRef.current.contains(t)) setNewOpen(false)
      if (rowMenu && !t.closest('.row-menu')) setRowMenu('')
    }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setNewOpen(false); setRowMenu('') } }
    document.addEventListener('mousedown', click)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('mousedown', click); document.removeEventListener('keydown', key) }
  }, [newOpen, rowMenu])

  const byKind = useMemo(() => Object.fromEntries(KINDS.map((k) => [k, rows.filter((r) => kindOf(r) === k)])) as Record<Kind, PiRequest[]>, [rows])
  const products = useMemo(() => [...new Set(rows.map(productOf).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [rows])

  const list = useMemo(() => {
    const q = f.q.trim().toLowerCase()
    const out = rows
      .filter((r) => tab === 'all' || kindOf(r) === tab)
      .filter((r) => f.status === 'all' || introGroup(r.status) === f.status)
      .filter((r) => !f.product || productOf(r) === f.product)
      .filter((r) => !f.from || r.submitted_at.slice(0, 10) >= f.from)
      .filter((r) => !f.to || r.submitted_at.slice(0, 10) <= f.to)
      .filter((r) => !q || [r.ref, summary(r), clients[r.id] ?? '', typeLabel(r.request_type)].join(' ').toLowerCase().includes(q))
    const val = (r: PiRequest): string | number => {
      switch (sort.key) {
        case 'ref': return r.ref
        case 'client': return (clients[r.id] ?? '').toLowerCase()
        case 'type': return typeLabel(r.request_type)
        case 'age': return daysSince(r.submitted_at)
        case 'submitted': return r.submitted_at
        case 'updated': return r.updated_at
      }
    }
    return out.sort((a, b) => {
      const x = val(a), y = val(b)
      const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })
      return sort.asc ? c : -c
    })
  }, [rows, tab, f, clients, sort])

  async function saveFilter() {
    if (!saveName?.trim()) return
    const { data, error } = await supabase.rpc('save_filter', { p_name: saveName.trim(), p_filters: { ...f, tab } })
    if (error) { setError(says(error.message)); return }
    setSaveName(null); await loadSaved(); setSavedId(data as string)
  }
  async function deleteFilter() {
    await supabase.rpc('delete_saved_filter', { p_id: savedId })
    setSavedId(''); loadSaved()
  }
  function applySaved(id: string) {
    setSavedId(id)
    const s = saved.find((x) => x.id === id)?.filters as (Partial<Filters> & { tab?: Tab }) | undefined
    if (!s) return
    setF({ ...BLANK, status: ['all', 'in_progress', 'sent_back', 'completed'].includes(s.status ?? '') ? s.status! : 'all',
      product: s.product ?? '', from: s.from ?? '', to: s.to ?? '', q: s.q ?? '' })
    setTab(s.tab && (s.tab === 'all' || KINDS.includes(s.tab)) ? s.tab : 'all')
  }
  const clear = () => { setF(BLANK); setSavedId('') }

  if (loading) return <div className="empty">Loading…</div>
  const total = rows.length
  return (
    <main className="page wide my-requests">
      <div className="mr-head">
        <div>
          <h1 className="mr-title">My Requests</h1>
          <p className="muted" style={{ margin: '2px 0 0' }}>{ONLY_PI ? 'Manage your policy illustration requests in one place.' : 'Manage policy illustrations, quotes and case preparations in one place.'}</p>
        </div>
        <div className="mr-head-actions">
          <label className="mr-search">
            <span className="sr-only">Search My Requests</span>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
            <input type="search" value={f.q} onChange={(e) => set({ q: e.target.value })} placeholder="Search by client name, reference or product…" />
          </label>
          {ONLY_PI ? <Link className="btn primary" to={TYPE_PATH.pi}>New Request</Link> : <div className="new-menu" ref={newRef}>
            <button type="button" className="btn primary" aria-haspopup="menu" aria-expanded={newOpen} onClick={() => setNewOpen(!newOpen)}>
              New Request <span aria-hidden="true">▾</span>
            </button>
            {newOpen && (
              <div className="dropdown" role="menu">
                {KINDS.map((k) => <Link key={k} role="menuitem" to={TYPE_PATH[k]}>{typeLabel(k)}</Link>)}
                <Link role="menuitem" to="/requests/new">Your Drafts</Link>
              </div>
            )}
          </div>}
        </div>
      </div>
      {loadError && <div className="notice bad" role="alert"><strong>The requests could not be loaded.</strong><span>{says(loadError)} Reload the page to try again.</span></div>}

      <div className="mr-top">
        <section className="card mr-hub" aria-label={ONLY_PI ? 'Policy Illustration Hub' : 'Illustration, Quote And Case Preparation Hub'}>
          <HubArt />
          <div>
            <h2>{ONLY_PI ? 'Policy Illustration Hub' : <>Illustration, Quote &amp; Case Preparation Hub</>}</h2>
            <p className="muted small" style={{ margin: '6px 0 0' }}>{ONLY_PI
              ? 'Create, track and manage your client requests for policy illustrations.'
              : 'Create, track and manage your client requests from illustration to quote and case submission.'}</p>
          </div>
        </section>
        <section className={`card mr-stats${ONLY_PI ? ' n2' : ''}`} aria-label="Request Counts">
          {KINDS.map((k) => {
            const t = trend(byKind[k])
            return (
              <button type="button" key={k} className={`mr-stat t-${k}${tab === k ? ' on' : ''}`} onClick={() => setTab(k)} aria-pressed={tab === k}>
                <span className="mr-stat-icon"><TypeIcon k={k} size={30} /></span>
                <span className="mr-stat-text"><strong>{fmtNum(byKind[k].length)}</strong><span>{PLURAL[k]}</span></span>
                <span className="mr-trend small">{t
                  ? <><span className={t.up ? 'up' : 'down'}>{t.up ? '▲' : '▼'} {t.text}</span> vs. prior 30 days</>
                  : <span className="muted">No change vs. prior 30 days</span>}</span>
              </button>
            )
          })}
          <button type="button" className={`mr-stat t-total${tab === 'all' ? ' on' : ''}`} onClick={() => setTab('all')} aria-pressed={tab === 'all'}>
            <span className="mr-stat-icon"><TypeIcon k="total" size={30} /></span>
            <span className="mr-stat-text"><strong>{fmtNum(total)}</strong><span>Total Requests</span></span>
          </button>
        </section>
      </div>

      {SHOW_REQUEST_JOURNEY && <div className="mr-mid">
        <section className="card mr-journey" aria-label="Request Journey">
          <div>
            <h2>Request Journey</h2>
            <p className="muted small" style={{ margin: '4px 0 0' }}>Track requests across the process.</p>
          </div>
          <ol className="mr-steps">
            {KINDS.map((k) => (
              <li key={k}>
                <button type="button" className={`mr-step t-${k}`} onClick={() => setTab(k)}>
                  <span className="mr-step-icon"><TypeIcon k={k} /></span>
                  <span><strong>{k === 'quote' ? 'Quotes' : typeLabel(k)}</strong><span className="small muted">{fmtNum(byKind[k].length)} request{byKind[k].length === 1 ? '' : 's'}</span></span>
                </button>
              </li>
            ))}
          </ol>
        </section>
        <section className="card mr-quick" aria-label="Quick Actions">
          <h2>Quick Actions</h2>
          <div className="mr-quick-row">
            <Link to={TYPE_PATH.pi} className={'mr-quick-btn t-pi'}><TypeIcon k="pi" size={20} />Policy Illustration</Link>
            {REQUEST_TYPES_ON.quote && <Link to={TYPE_PATH.quote} className={'mr-quick-btn t-quote'}><TypeIcon k="quote" size={20} />Get Quote</Link>}
            {REQUEST_TYPES_ON.case_prep && <Link to={TYPE_PATH.case_prep} className={'mr-quick-btn t-case_prep'}><TypeIcon k="case_prep" size={20} />Prepare Case</Link>}
          </div>
        </section>
      </div>}

      <section className="card mr-table" aria-label="Requests">
        <div className="mr-tabs" role="tablist" aria-label="Request Types">
          {(['all', ...KINDS] as Tab[]).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
              {TAB_LABEL[t]} ({fmtNum(t === 'all' ? total : byKind[t].length)})
            </button>
          ))}
        </div>
        <div className="mr-filters">
          <label className="field">Status
            <select value={f.status} onChange={(e) => set({ status: e.target.value })}>
              <option value="all">All</option>
              {['in_progress', 'sent_back', 'completed'].map((k) => <option key={k} value={k}>{STATUS_LABEL[k]}</option>)}
            </select>
          </label>
          <label className="field">Product
            <select value={f.product} onChange={(e) => set({ product: e.target.value })}>
              <option value="">All Products</option>
              {products.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
          <label className="field">Submitted From
            <input type="date" value={f.from} onChange={(e) => set({ from: e.target.value })} />
          </label>
          <label className="field">Submitted To
            <input type="date" value={f.to} onChange={(e) => set({ to: e.target.value })} />
          </label>
          <label className="field mr-q">Client / Reference
            <input type="search" value={f.q} onChange={(e) => set({ q: e.target.value })} placeholder="Client name, reference, product" />
          </label>
          <button type="button" className="btn" aria-expanded={more} onClick={() => setMore(!more)}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M3 5h18l-7 8v6l-4 2v-8z" /></svg> More Filters
          </button>
        </div>
        {more && (
          <div className="row small mr-more" role="region" aria-label="More Filters">
            <label className="row" style={{ gap: 6 }}>Saved Filters
              <select aria-label="Saved Filters" value={savedId} onChange={(e) => applySaved(e.target.value)} style={{ height: 34 }}>
                <option value="">Choose…</option>
                {saved.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
            {saveName === null
              ? <button className="btn small" onClick={() => setSaveName(saved.find((s) => s.id === savedId)?.name ?? '')}>Save These Filters</button>
              : <>
                  <input type="text" aria-label="Filter Name" placeholder="Name, e.g. Sent back this month" value={saveName} autoFocus
                    onChange={(e) => setSaveName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && saveFilter()} style={{ height: 34, maxWidth: 220 }} />
                  <button className="btn small primary" disabled={!saveName.trim()} onClick={saveFilter}>Save</button>
                  <button className="btn small" onClick={() => setSaveName(null)}>Cancel</button>
                </>}
            {savedId && <button className="btn small" onClick={deleteFilter}>Delete Saved Filter</button>}
            <button className="btn small" onClick={clear}>Clear Filters</button>
          </div>
        )}
        {error && <div className="error" role="alert">{error}</div>}

        <div className="tablewrap">
          <table aria-label="My Requests">
            <thead><tr>
              <SortTh sort={sort} onSort={setSort} k="ref">Ref</SortTh><th>Status</th><SortTh sort={sort} onSort={setSort} k="client">Client</SortTh><th>Product / Profile</th>
              <SortTh sort={sort} onSort={setSort} k="type">Request Type</SortTh><SortTh sort={sort} onSort={setSort} k="age" className="num">Age</SortTh><SortTh sort={sort} onSort={setSort} k="submitted">Submitted</SortTh><SortTh sort={sort} onSort={setSort} k="updated">Last Updated</SortTh>
              <th><span className="sr-only">Actions</span></th>
            </tr></thead>
            <tbody>
              {list.map((r) => {
                const k = kindOf(r)
                const editable = r.status === 'submitted' || r.status === 'sent_back'
                return (
                  <tr key={r.id}>
                    <td className="mr-ref"><Link to={`/requests/${r.id}`}><strong>{r.ref}</strong></Link></td>
                    <td><StatusPill status={r.status} /></td>
                    <td>{clients[r.id] ?? ''}</td>
                    <td className="mr-profile">{summary(r).replace(/^(Case preparation|Quote) · /, '')}</td>
                    <td><span className={`type-badge t-${k}`}><TypeIcon k={k} size={15} />{typeLabel(k)}</span></td>
                    <td className="num">{fmtNum(daysSince(r.submitted_at))}d</td>
                    <td>{fmtDate(r.submitted_at)}</td>
                    <td className="small">{fmtUpdated(r.updated_at)}</td>
                    <td className="row-menu">
                      <button type="button" className="dots" aria-label={`Actions for ${r.ref}`} aria-haspopup="menu" aria-expanded={rowMenu === r.id}
                        onClick={() => setRowMenu(rowMenu === r.id ? '' : r.id)}>⋯</button>
                      {rowMenu === r.id && (
                        <div className="dropdown" role="menu">
                          <button role="menuitem" type="button" onClick={() => nav(`/requests/${r.id}`)}>Open</button>
                          {editable && <button role="menuitem" type="button" onClick={() => nav(`/requests/${r.id}/edit`)}>Edit Request</button>}
                          <button role="menuitem" type="button" onClick={() => nav(`${TYPE_PATH[k]}?from=${r.id}`)}>Duplicate</button>
                          {k !== 'case_prep' && REQUEST_TYPES_ON.case_prep && <button role="menuitem" type="button" onClick={() => nav(`${TYPE_PATH.case_prep}?from=${r.id}`)}>Request Case Preparation</button>}
                          {k === 'pi' && REQUEST_TYPES_ON.quote && <button role="menuitem" type="button" onClick={() => nav(`${TYPE_PATH.quote}?from=${r.id}`)}>Get Quote</button>}
                        </div>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {!list.length && <div className="empty">{total ? 'No requests match.' : <>No requests yet. <Link to="/requests/new">New Request</Link></>}</div>}
        </div>
      </section>
    </main>
  )
}

/** The hub picture: a laptop with a chart and a document, drawn in the brand colours. */
function HubArt() {
  return (
    <svg className="mr-hub-art" viewBox="0 0 160 110" aria-hidden="true">
      <ellipse cx="80" cy="100" rx="74" ry="8" fill="#DDEFF6" />
      <rect x="22" y="14" width="100" height="66" rx="6" fill="#fff" stroke="#2E7FD0" strokeWidth="3" transform="skewX(-8)" />
      <rect x="30" y="24" width="84" height="46" rx="2" fill="#EAF4FC" transform="skewX(-8)" />
      <g transform="skewX(-8)" fill="#5AA2E6">
        <rect x="40" y="52" width="8" height="12" rx="1" /><rect x="53" y="44" width="8" height="20" rx="1" />
        <rect x="66" y="36" width="8" height="28" rx="1" /><rect x="79" y="46" width="8" height="18" rx="1" />
      </g>
      <path d="M36 50 52 40l14 6 20-16" fill="none" stroke="#1F6FBF" strokeWidth="2" transform="skewX(-8)" />
      <path d="M2 84h118l-8 8H10z" fill="#2E7FD0" />
      <rect x="104" y="40" width="44" height="56" rx="4" fill="#fff" stroke="#2E7FD0" strokeWidth="2.5" />
      <path d="M112 52h28M112 60h28M112 68h20" stroke="#8FC1EE" strokeWidth="3" strokeLinecap="round" />
      <rect x="112" y="76" width="14" height="10" rx="1" fill="#5AA2E6" />
    </svg>
  )
}
