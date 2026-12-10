import { useCallback, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { packState } from '../lib/piPdf'
import { nameOf, usePeople } from '../lib/people'
import { usePiMembers } from '../lib/modules'
import { REQUEST_TYPES_ON } from '../lib/features'
import { APPOINTMENT_LABEL, DOCUMENTS_LABEL, EVENT_LABEL, ageOn, dobDmy, dueInfo, fmtDate, fmtDateTime, says, TYPE_PATH } from '../lib/options'
import { useSettings } from '../lib/settings'
import type { PiRequest, RequestClient, RequestComment, RequestDocument, RequestEvent, RequestStatus } from '../lib/types'
import { fmtMoney, vipName } from '../lib/formOptions'
import { Fact, ReasonDialog, StatusPill, UrgentPill } from '../components/ui'
import Files from '../components/Files'
import PiComparison from '../components/PiComparison'
import { fmtNum, plain } from '../lib/num'

export default function RequestView() {
  const { id } = useParams()
  const { profile, has } = useAuth()
  const people = usePeople()
  const piMembers = usePiMembers()
  const settings = useSettings()
  const [r, setR] = useState<PiRequest | null | undefined>(undefined)
  const [client, setClient] = useState<RequestClient | null>(null)
  const [comments, setComments] = useState<RequestComment[]>([])
  const [events, setEvents] = useState<RequestEvent[]>([])
  const [docs, setDocs] = useState<RequestDocument[]>([])
  const [body, setBody] = useState('')
  const [internal, setInternal] = useState(false)
  const [assignTo, setAssignTo] = useState('')
  const [dialog, setDialog] = useState<'send_back' | 'remove' | 'reopen' | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    if (!id) return
    const [req, cl, cm, ev, dc] = await Promise.all([
      supabase.from('request_list').select('*').eq('id', id).maybeSingle(),
      supabase.from('request_clients').select('*').eq('request_id', id).maybeSingle(),
      supabase.from('request_comments').select('*').eq('request_id', id).order('created_at'),
      supabase.from('request_events').select('*').eq('request_id', id).order('at', { ascending: false }),
      supabase.from('request_documents').select('*').eq('request_id', id).order('uploaded_at'),
    ])
    setR((req.data as PiRequest) ?? null)
    setClient((cl.data as RequestClient) ?? null)
    setComments((cm.data as RequestComment[]) ?? [])
    setEvents((ev.data as RequestEvent[]) ?? [])
    setDocs((dc.data as RequestDocument[]) ?? [])
  }, [id])
  useEffect(() => { load() }, [load])

  async function call(fn: string, args: Record<string, unknown>) {
    setError('')
    const { error } = await supabase.rpc(fn, args)
    if (error) setError(says(error.message))
    await load()
    return !error
  }

  if (r === undefined) return <div className="empty">Loading…</div>
  if (r === null || !profile) return <main className="page"><div className="card">Request not found, or you do not have access.</div></main>

  const intro = has('introducer')
  const who = (id: string | null) => (intro ? (id === profile.id ? 'You' : 'Ops team') : id ? nameOf(people, id) : 'Automatic')
  const mineAssigned = has('ops') && r.assignee_id === profile.id
  const staffActs = (mineAssigned || has('bsd')) && r.status !== 'removed'
  const ops = Object.values(people).filter((p) => p.role === 'ops' && p.active && (!piMembers || piMembers.has(p.id)))
  const move = (to: RequestStatus) => call('change_status', { p_request: r.id, p_to: to })
  const piCount = docs.filter((d) => d.kind === 'pi_output').length
  const pack = packState(docs)
  const piPdfCount = pack.pdfs.length
  // The introducer gets only the PI pack (the comparison and the PIs in one PDF), so an up-to-date one must be saved.
  const isCase = r.request_type === 'case_prep'
  const completeBlock = isCase ? '' : !piCount ? 'Upload a PI first' : !piPdfCount ? 'Upload the PIs as PDF files: only PDFs go into the PI pack'
    : !pack.pack ? 'Save the PI pack to this request first (PI comparison section)'
    : !pack.current ? 'The PIs changed after the PI pack was saved: save the PI pack again' : ''
  const canUploadAttachment = has('introducer') && r.introducer_id === profile.id && ['submitted', 'assigned', 'in_progress', 'sent_back'].includes(r.status)
  const canUploadPi = (mineAssigned || has('bsd')) && ['assigned', 'in_progress'].includes(r.status)
  const introducerSeesPi = !has('introducer') || r.status === 'completed'
  const owner = intro && r.introducer_id === profile.id
  const open = !['completed', 'removed'].includes(r.status)
  const canFlag = open && (has('bsd') || mineAssigned)
  const canReopen = r.status === 'completed' && (owner || has('bsd'))
  const due = !intro ? dueInfo(r, settings.due_soon_hours) : null
  const urgent = !intro && r.priority === 'urgent'
  const keepUrgent = urgent && !!due?.overdue

  return (
    <main className={`page${intro ? '' : ' wide'}`}>
      <div className="row between">
        <div>
          <p className="muted small" style={{ margin: 0 }}>{intro ? <Link to="/backlog">My Requests</Link> : <Link to="/board">Board</Link>} / {r.ref}</p>
          <h1>{r.ref} {isCase ? <span className="pill info">Case Preparation</span> : r.request_type === 'quote' ? <span className="pill ok">Quote</span> : null} <StatusPill status={r.status} />{urgent && <> <UrgentPill auto={r.urgent_auto} /></>}{due && <span className={`due ${due.level}`} style={{ marginLeft: 8, fontSize: 14 }}>{due.label}</span>}</h1>
        </div>
        <div className="row">
          <button className="btn" aria-haspopup="dialog" onClick={() => setHistoryOpen(true)}>History ({fmtNum(events.length)})</button>
          {has('introducer') && r.introducer_id === profile.id && r.status === 'submitted' &&
            <Link className="btn" to={`/requests/${r.id}/edit`}>Edit Request</Link>}
          {owner && <Link className="btn" to={`${TYPE_PATH[r.request_type ?? 'pi'] ?? TYPE_PATH.pi}?from=${r.id}`}>Duplicate</Link>}
          {owner && !isCase && REQUEST_TYPES_ON.case_prep && <Link className="btn" to={`/requests/new/case?from=${r.id}`}>Request Case Preparation</Link>}
          {canReopen && <button className="btn" onClick={() => setDialog('reopen')}>Reopen</button>}
          {canFlag && <button className="btn" disabled={keepUrgent} title={keepUrgent ? 'Overdue requests stay urgent' : undefined}
            onClick={() => call('set_priority', { p_request: r.id, p_priority: urgent ? 'normal' : 'urgent' })}>
            {urgent ? 'Remove Urgent Flag' : 'Mark Urgent'}</button>}
          {has('ops') && r.status === 'submitted' && !r.assignee_id &&
            <button className="btn primary" onClick={() => call('claim_request', { p_request: r.id })}>Assign To Me</button>}
          {staffActs && r.status === 'assigned' && <button className="btn primary" onClick={() => move('in_progress')}>Start Work</button>}
          {staffActs && ['assigned', 'in_progress'].includes(r.status) && <button className="btn" onClick={() => setDialog('send_back')}>Send Back To Introducer</button>}
          {staffActs && r.status === 'in_progress' && <button className="btn primary" disabled={!!completeBlock} title={completeBlock} onClick={() => move('completed')}>Mark Completed</button>}
          {has('bsd') && r.status !== 'removed' && <button className="btn danger" onClick={() => setDialog('remove')}>Remove</button>}
        </div>
      </div>

      {error && <div className="notice bad" role="alert"><strong>{error}</strong></div>}
      {r.status === 'sent_back' && (
        <div className="notice warn"><strong>Sent back</strong><span>{r.status_reason}</span></div>
      )}
      {open && r.status !== 'sent_back' && r.status_reason && (
        <div className="notice warn"><strong>Reopened</strong><span>{r.status_reason}</span></div>
      )}
      {r.status === 'removed' && (
        <div className="notice bad"><strong>Removed</strong><span>{r.status_reason}</span></div>
      )}

      {has('introducer') && r.status === 'sent_back' && r.introducer_id === profile.id && (
        <section className="card">
          <h2 className="eyebrow">Fix And Resubmit</h2>
          <p className="small muted" style={{ margin: 0 }}>Edit any detail of the request, including the client details and attachments, then resubmit it.</p>
          <div className="row">
            <Link className="btn" to={`/requests/${r.id}/edit`}>Edit Request</Link>
            <button className="btn primary" onClick={() => call('resubmit_request', { p_request: r.id })}>Resubmit</button>
          </div>
        </section>
      )}

      <div className="main" style={{ display: 'flex', flexDirection: 'column', gap: 20, minWidth: 0 }}>
        {has('bsd') && !['completed', 'removed'].includes(r.status) && (
          <section className="card" aria-label="Assign" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, padding: '16px 24px' }}>
            <h2 className="eyebrow">Assign</h2>
            <select style={{ maxWidth: 320 }} aria-label="Assign to" value={assignTo || r.assignee_id || ''} onChange={(e) => setAssignTo(e.target.value)}>
              <option value="">Choose an ops user</option>
              {ops.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
            </select>
            <div><button className="btn small" disabled={!assignTo || assignTo === r.assignee_id}
              onClick={async () => { if (await call('assign_request', { p_request: r.id, p_user: assignTo })) setAssignTo('') }}>
              {r.assignee_id ? 'Reassign' : 'Assign'}</button></div>
          </section>
        )}
          {isCase && (
            <section className="card" aria-label="Case preparation">
              <h2 className="eyebrow">Case Preparation</h2>
              <dl className="facts">
                <Fact label="Preferred Preparation / Appointment Date">{r.preferred_date ? dobDmy(r.preferred_date) : '—'}</Fact>
                <Fact label="Appointment"><span className={`pill ${r.appointment_status === 'confirmed' ? 'ok' : 'warn'}`}>{APPOINTMENT_LABEL[r.appointment_status ?? 'tentative']}</span></Fact>
                <Fact label="Case Documents"><span className={`pill ${r.documents_status === 'received' ? 'ok' : 'warn'}`}>{DOCUMENTS_LABEL[r.documents_status ?? 'awaiting']}</span></Fact>
              </dl>
              <p className="small muted" style={{ margin: 0 }}>Case documents are sent by email through the existing process; this page tracks their status only.
                {intro ? ' The appointment stays tentative until PWS confirms it.' : ''}</p>
              {staffActs && open && (
                <div className="row">
                  {r.appointment_status === 'confirmed'
                    ? <button className="btn" onClick={() => call('set_case_progress', { p_request: r.id, p_appointment: 'tentative', p_documents: null })}>Set Appointment Back To Tentative</button>
                    : <button className="btn primary" onClick={() => call('set_case_progress', { p_request: r.id, p_appointment: 'confirmed', p_documents: null })}>Confirm Appointment</button>}
                  {r.documents_status === 'received'
                    ? <button className="btn" onClick={() => call('set_case_progress', { p_request: r.id, p_appointment: null, p_documents: 'awaiting' })}>Mark Documents As Awaiting</button>
                    : <button className="btn primary" onClick={() => call('set_case_progress', { p_request: r.id, p_appointment: null, p_documents: 'received' })}>Mark Documents Received</button>}
                </div>
              )}
            </section>
          )}
          <section className="card">
            <h2 className="eyebrow">{isCase ? 'Client And Policy' : 'Request'}</h2>
            <dl className="facts">
              {!intro && <Fact label="Client">{vipName(r.gender)}</Fact>}
              {r.insurer || r.plan_name
                ? <Fact label="Insurer · Product">{[r.insurer, r.plan_name].filter(Boolean).join(' · ')}{r.plan_name && !r.plan_kb_id ? ' (not in the Knowledge Bank)' : ''}</Fact>
                : <Fact label="Product">{r.product} · {r.plan_category}</Fact>}
              {r.client_type && <Fact label="Client Type">{r.client_type}</Fact>}
              {r.residency && <Fact label="Residency · Nationality">{r.residency} · {r.nationality ?? '—'}</Fact>}
              {r.date_of_birth ? <Fact label="Date Of Birth">{dobDmy(r.date_of_birth)} (age {plain(ageOn(r.date_of_birth))})</Fact> : <Fact label="Age Band">{r.age_band}</Fact>}
              {isCase ? <Fact label="Gender">{r.gender}</Fact> : <Fact label="Gender · Smoker">{r.gender} · {r.smoker ? 'Yes' : 'No'}</Fact>}
              {!isCase && <Fact label="Coverage Term">{r.coverage_term}</Fact>}
              {r.amount != null && r.currency
                ? <Fact label={r.amount_basis === 'premium' ? 'Premium (a year)' : 'Sum Assured'}>{fmtMoney(r.amount, r.currency)}</Fact>
                : <Fact label="Sum Assured">{r.sum_assured_band}</Fact>}
              {!isCase && <Fact label={r.amount != null ? 'CI Benefit' : 'Premium · CI Benefit'}>{r.amount != null ? '' : `${r.premium_type} · `}{r.ci_benefit ? 'Yes' : 'No'}</Fact>}
              {!intro && <Fact label="Introducer">{nameOf(people, r.introducer_id)}{people[r.introducer_id]?.company ? ` · ${people[r.introducer_id].company}` : ''}</Fact>}
              {!intro && <Fact label="Handled By">{nameOf(people, r.assignee_id)}</Fact>}
              <Fact label="Submitted">{fmtDate(r.submitted_at)}</Fact>
              {!intro && <Fact label="Due">{open && r.due_at ? fmtDateTime(r.due_at) : '—'}</Fact>}
              {!intro && <Fact label="Priority">{urgent ? (r.urgent_auto ? 'Urgent (overdue)' : 'Urgent') : 'Normal'}</Fact>}
            </dl>
            {r.compare_term && (
              <div>
                <span className="muted small">Term product comparison (Knowledge Bank products to illustrate)</span>
                <ol style={{ margin: '4px 0 0', paddingLeft: 20 }}>
                  {r.plan_kb_id && <li>{r.insurer} · {r.plan_name} <span className="small muted">(product)</span></li>}
                  {r.compare_product_1 && <li>{r.compare_product_1} <span className="small muted">(1st product)</span></li>}
                  {r.compare_product_2 && <li>{r.compare_product_2} <span className="small muted">(2nd product)</span></li>}
                </ol>
              </div>
            )}
            {r.remarks && <p style={{ margin: 0 }}><span className="muted small">{isCase ? 'Case remarks' : 'Remarks'}</span><br />{r.remarks}</p>}
          </section>

          {client && (
            <section className="card" aria-label="Client details">
              <h2 className="eyebrow">Client (only you can see this)</h2>
              <dl className="facts">
                <Fact label="Name">{client.client_name}</Fact>
                <Fact label="Contact">{client.contact ?? '—'}</Fact>
              </dl>
            </section>
          )}

          {(!isCase || docs.some((d) => d.kind === 'attachment')) && <Files title="Attachments" hint="Files the introducer adds to the request." requestId={r.id} kind="attachment" docs={docs}
            canUpload={canUploadAttachment && !isCase} userId={profile.id} onChange={load} />}
          {introducerSeesPi && !isCase && (
            <Files title="Policy Illustrations (PIs)" hint={has('introducer') ? undefined : 'Upload the PIs made outside the portal, as PDFs. They are compared below; then save the PI pack. When the request is completed, the introducer gets only the PI pack (the comparison and all the PIs in one PDF), never the separate files or the Excel.'}
              requestId={r.id} kind="pi_output" docs={docs} canUpload={canUploadPi} userId={profile.id} onChange={load} />
          )}
          {(has('ops') || has('bsd')) && piPdfCount > 0 && !isCase && (
            <>
              {staffActs && r.status === 'in_progress' && completeBlock && piCount > 0 && <div className="small muted">{completeBlock}, before marking it completed.</div>}
              <PiComparison req={r} docs={docs} userId={profile.id} isBsd={has('bsd')} onSaved={load} />
            </>
          )}

          {r.status !== 'sent_back' && (
          <section className="card" aria-label="Comments">
            <h2 className="eyebrow">Comments</h2>
            <ul className="comments">
              {comments.map((c) => (
                <li key={c.id} className={c.internal ? 'internal' : ''}>
                  <div className="small muted">{who(c.author_id)} · {fmtDateTime(c.created_at)}{c.internal && ' · internal note'}</div>
                  <div>{c.body}</div>
                </li>
              ))}
              {!comments.length && <li className="muted small">No comments yet</li>}
            </ul>
            {r.status !== 'removed' && (
              <form onSubmit={async (e) => { e.preventDefault(); const text = body; setBody(''); setInternal(false); if (!(await call('add_comment', { p_request: r.id, p_body: text, p_internal: internal }))) setBody(text) }}
                style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <textarea rows={2} value={body} onChange={(e) => setBody(e.target.value)} aria-label="Write a comment" placeholder="Write a comment" />
                <div className="row">
                  <button className="btn primary small" disabled={!body.trim()}>Post Comment</button>
                  {!has('introducer') && <label className="row small" style={{ gap: 6 }}>
                    <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} /> Internal Note (hidden from the introducer)
                  </label>}
                </div>
              </form>
            )}
          </section>
          )}
      </div>

      {historyOpen && (
        <div className="overlay drawer-overlay" onClick={(e) => { if (e.target === e.currentTarget) setHistoryOpen(false) }}
          onKeyDown={(e) => { if (e.key === 'Escape') setHistoryOpen(false) }}>
          <section className="card drawer" role="dialog" aria-modal="true" aria-label="Activity">
            <div className="row between">
              <h2 className="eyebrow" style={{ margin: 0 }}>Activity</h2>
              <button className="btn small" autoFocus onClick={() => setHistoryOpen(false)}>Close</button>
            </div>
            <ol className="timeline">
              {events.map((e) => (
                <li key={e.id}>
                  <strong>{EVENT_LABEL[e.kind] ?? e.kind}</strong>{e.detail && <span> · {e.detail}</span>}
                  <div className="small muted">{who(e.actor_id)} · {fmtDateTime(e.at)}</div>
                </li>
              ))}
              {!events.length && <li className="muted small">No activity yet</li>}
            </ol>
          </section>
        </div>
      )}
      {dialog === 'send_back' && (
        <ReasonDialog title="Send back to the introducer" confirmLabel="Send back" onCancel={() => setDialog(null)}
          onConfirm={(reason) => { setDialog(null); call('change_status', { p_request: r.id, p_to: 'sent_back', p_reason: reason }) }} />
      )}
      {dialog === 'reopen' && (
        <ReasonDialog title={`Reopen ${r.ref}`} fieldLabel="What does the client want changed?" confirmLabel="Reopen request" onCancel={() => setDialog(null)}
          onConfirm={(reason) => { setDialog(null); call('reopen_request', { p_request: r.id, p_reason: reason }) }} />
      )}
      {dialog === 'remove' && (
        <ReasonDialog title={`Remove ${r.ref}`} confirmLabel="Remove request" onCancel={() => setDialog(null)}
          onConfirm={(reason) => { setDialog(null); call('remove_request', { p_request: r.id, p_reason: reason }) }} />
      )}
    </main>
  )
}
