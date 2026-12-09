import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { fmtDateTime, says } from '../lib/options'
import { fmtNum } from '../lib/num'
import { readerAdmin, readerMode } from '../lib/reader'

type Slot = 'main' | 'second'
interface KeyInfo { slot: Slot; last4: string; saved_at: string; saved_by: string | null; test_ok: boolean | null; test_at: string | null; test_note: string | null }
interface Status {
  mode: 'current' | 'claude'; model: string; monthly_limit_usd: number; updated_at: string | null; updated_by: string | null
  keys: KeyInfo[]; month_docs: number; month_pi: number; month_kb: number; month_spent: number; errors_7d: number
  last: { at: string; task: string; file_name: string | null; ok: boolean; error: string | null } | null
}

/** The models offered, with the cost per PI measured on 20 test PIs (10 Dec 2026, a digital PI sent as its text, a
 *  scanned one as the PDF: Haiku US$0.003, Sonnet US$0.038). Opus is not offered (Kumar, 9 Dec 2026): a setting saved with it shows and reads as Sonnet. */
const MODELS = [
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', perPi: 0.003, line: 'Lowest cost' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', perPi: 0.04, line: 'Fastest' },
]
const offered = (m: string) => (MODELS.some((x) => x.id === m) ? m : 'claude-sonnet-5-5')
const TASK_LABEL: Record<string, string> = { pi: 'PI', kb_summary: 'Product Summary', kb_rates: 'Rate sheet', kb_financing: 'Product Financing' }
const usd = (n: number, dp = 2) => `US$${fmtNum(n, dp)}`

/** Admin > Document reader: one setting for everyone. Current reader (in the browser) or Claude, which reads every PI
 *  and Knowledge Bank document through the claude-reader server function. The keys never come back to the browser. */
export default function DocumentReader() {
  const [st, setSt] = useState<Status | null>(null)
  const [missing, setMissing] = useState(false)
  const [mode, setMode] = useState<'current' | 'claude'>('current')
  const [model, setModel] = useState('claude-sonnet-5-5')
  const [limit, setLimit] = useState('50')
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  // keepPicks: after a key is saved, tested or removed, refresh the figures but keep the admin's unsaved choice
  // (otherwise picking Claude, then saving a key, would flip back to the saved setting and hide the keys again).
  const load = useCallback(async (keepPicks = false) => {
    const { data, error } = await supabase.rpc('reader_status')
    if (error) { if (/reader_status|schema cache|does not exist/i.test(error.message)) setMissing(true); else setError(says(error.message)); return }
    const s = data as Status
    setSt(s)
    if (!keepPicks) { setMode(s.mode); setModel(offered(s.model)); setLimit(String(s.monthly_limit_usd)) }
  }, [])
  useEffect(() => { load() }, [load])

  if (missing) {
    return (
      <section className="card" style={{ maxWidth: 720 }}>
        <h2 style={{ margin: 0 }}>Document Reader</h2>
        <p className="small muted" style={{ margin: 0 }}>Run <code>supabase/cloud/1zd-upgrade.sql</code> in Supabase to set this up.</p>
      </section>
    )
  }
  if (!st) return error ? <div className="error" role="alert">{error}</div> : null

  const changed = mode !== st.mode || model !== offered(st.model) || Number(limit) !== Number(st.monthly_limit_usd)
  async function save() {
    setError(''); setNote(''); setBusy(true)
    const { error } = await supabase.rpc('reader_save_settings', { p_mode: mode, p_model: model, p_limit: Number(limit) })
    setBusy(false)
    if (error) { setError(says(error.message)); return }
    readerMode(true)
    setNote(mode === 'claude' ? 'Saved. For everyone, documents are read by the current reader first, and by Claude when it does not recognise one.' : 'Saved. Every document is now read by the current reader, for everyone.')
    load()
  }

  const keyOf = (slot: Slot) => st.keys.find((k) => k.slot === slot) ?? null
  const spentPct = st.monthly_limit_usd > 0 ? Math.min(100, (st.month_spent / st.monthly_limit_usd) * 100) : 0

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <section className="card" aria-label="Document reader">
        <div className="row between" style={{ alignItems: 'flex-start' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <h2 style={{ margin: 0 }}>Document Reader</h2>
            <p className="small muted" style={{ margin: 0 }}>Reads PIs in the PI comparison and Knowledge Bank documents, for every user.</p>
          </div>
          {st.updated_at && st.updated_by && <span className="small muted">Last changed {fmtDateTime(st.updated_at)} by {st.updated_by}</span>}
        </div>
        <div className="seg" role="group" aria-label="Reader">
          <button type="button" aria-pressed={mode === 'current'} onClick={() => setMode('current')}>Current Reader</button>
          <button type="button" aria-pressed={mode === 'claude'} onClick={() => setMode('claude')}>Claude</button>
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          {mode === 'claude'
            ? 'Every document is read by the current reader first. Only when it does not recognise a document (main values not read) is the document sent to Anthropic, and Claude fills what the current reader left blank. Its own values are kept. When a person saves or marks the result as reviewed, the current reader learns from it, so the next document of that layout needs no Claude. If Claude cannot read one, the current reader\'s values are used.'
            : 'Documents are read in the browser: PDF text, OCR for scanned pages, the reading rules and the free AI helper.'}
        </p>
        {mode === 'claude' && (
          <>
            <fieldset className="model-pick" style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexWrap: 'wrap', gap: 12 }}>
              <legend className="small" style={{ fontWeight: 600, marginBottom: 8 }}>Model</legend>
              {MODELS.map((m) => (
                <label key={m.id} className={`model-opt${model === m.id ? ' on' : ''}`}>
                  <input type="radio" name="reader-model" value={m.id} checked={model === m.id} onChange={() => setModel(m.id)} />
                  <span><strong>{m.label}</strong><br /><span className="small muted">{m.line}. About {usd(m.perPi, 3)} per PI.</span></span>
                </label>
              ))}
            </fieldset>
            <label className="field" style={{ maxWidth: 260 }}>Monthly Limit (US$)
              <input type="number" min={0} step={1} value={limit} onChange={(e) => setLimit(e.target.value)} />
            </label>
            <span className="small muted">When the limit is reached, documents are read by the current reader until the next month.</span>
          </>
        )}
        <div className="row">
          <button className="btn primary" disabled={busy || !changed} onClick={save}>Save</button>
          {note && <span className="small" role="status" style={{ color: 'var(--ok)' }}>{note}</span>}
        </div>
        {error && <div className="error" role="alert">{error}</div>}
      </section>

      {/* Keys and usage only matter for Claude: shown as soon as Claude is picked (before Save, so a key can go in first). */}
      {mode === 'claude' && (<>
      <section className="card" aria-label="Claude API keys">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <h2 style={{ margin: 0 }}>Claude API Keys</h2>
          <p className="small muted" style={{ margin: 0 }}>
            Create keys in the Claude Console (console.anthropic.com, API keys). They are stored encrypted on the server and only their last 4 characters are shown.
          </p>
        </div>
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' }}>
          <KeyPanel slot="main" title="Main key" info={keyOf('main')} onChange={() => load(true)} />
          <KeyPanel slot="second" title="Second key" hint="Optional. Used when the main key fails or reaches its limit." info={keyOf('second')} onChange={() => load(true)} />
        </div>
      </section>

      <section className="card" aria-label="Claude usage">
        <h2 style={{ margin: 0 }}>Usage</h2>
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
          <div className="tile-stat"><span className="small muted">Last used</span>
            <strong>{st.last ? fmtDateTime(st.last.at) : 'Not yet'}</strong>
            {st.last && <span className="small muted">{TASK_LABEL[st.last.task] ?? st.last.task}{st.last.file_name ? `: ${st.last.file_name}` : ''}{st.last.ok ? '' : ' (failed)'}</span>}
          </div>
          <div className="tile-stat"><span className="small muted">Documents this month</span>
            <strong>{fmtNum(st.month_docs)}</strong>
            <span className="small muted">PIs {fmtNum(st.month_pi)} · Knowledge Bank {fmtNum(st.month_kb)}</span>
          </div>
          <div className="tile-stat"><span className="small muted">Spent this month</span>
            <strong>{usd(st.month_spent)} of {usd(st.monthly_limit_usd)}</strong>
            <span className="small muted">{fmtNum(spentPct, 0)}% of the limit</span>
          </div>
          <div className="tile-stat"><span className="small muted">Errors, last 7 days</span>
            <strong>{fmtNum(st.errors_7d)}</strong>
            <span className="small muted">Read by the current reader instead</span>
          </div>
        </div>
      </section>
      </>)}
    </div>
  )
}

function KeyPanel({ slot, title, hint, info, onChange }: { slot: Slot; title: string; hint?: string; info: KeyInfo | null; onChange: () => void }) {
  const [editing, setEditing] = useState(false)
  const [key, setKey] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [confirmRemove, setConfirmRemove] = useState(false)

  async function run(action: 'save_key' | 'remove_key' | 'test') {
    setError(''); setNote(''); setBusy(action)
    const r = await readerAdmin({ action, slot, ...(action === 'save_key' ? { key: key.trim() } : {}) })
    setBusy('')
    if (r.error) { setError(r.error); return }
    if (action === 'save_key') { setKey(''); setEditing(false); setShow(false); setNote(r.ok ? `Saved. ${r.note}` : `Saved, but the test failed: ${r.note}`) }
    if (action === 'remove_key') { setConfirmRemove(false); setNote('Removed.'); readerMode(true) }
    if (action === 'test') setNote(r.ok ? `Connected. ${r.note}` : r.note ?? '')
    onChange()
  }

  const form = !info || editing
  return (
    <section className="key-panel" aria-label={title}>
      <div className="row between">
        <strong>{title}</strong>
        {info ? (info.test_ok === false ? <span className="pill bad">Not working</span> : <span className="pill ok">Saved</span>) : <span className="pill grey">Not set</span>}
      </div>
      {hint && <span className="small muted">{hint}</span>}
      {info && !editing && (
        <>
          <code className="key-mask" aria-label={`Key ending ${info.last4}`}>sk-ant-api…••••••••{info.last4}</code>
          <span className="small muted">Saved {fmtDateTime(info.saved_at)}{info.saved_by ? ` by ${info.saved_by}` : ''}
            {info.test_at ? ` · Last test ${fmtDateTime(info.test_at)}: ${info.test_ok ? 'passed' : 'failed'}` : ''}</span>
          {info.test_ok === false && info.test_note && <span className="small error">{info.test_note}</span>}
        </>
      )}
      {form && (
        <>
          <label className="field">API Key
            <input type={show ? 'text' : 'password'} autoComplete="off" spellCheck={false} placeholder="sk-ant-api03-…" value={key} onChange={(e) => setKey(e.target.value)} />
          </label>
          <div className="row">
            <button type="button" className="btn small primary" disabled={!!busy || !key.trim()} onClick={() => run('save_key')}>{busy === 'save_key' ? 'Checking…' : 'Save Key'}</button>
            <button type="button" className="btn small" onClick={() => setShow((x) => !x)}>{show ? 'Hide' : 'Show'}</button>
            {info && <button type="button" className="btn small" onClick={() => { setEditing(false); setKey(''); setError('') }}>Cancel</button>}
          </div>
        </>
      )}
      {info && !editing && (
        <div className="row">
          <button type="button" className="btn small" disabled={!!busy} onClick={() => run('test')}>{busy === 'test' ? 'Testing…' : 'Test Connection'}</button>
          <button type="button" className="btn small" disabled={!!busy} onClick={() => { setEditing(true); setNote('') }}>Replace</button>
          {confirmRemove
            ? <><button type="button" className="btn small danger" disabled={!!busy} onClick={() => run('remove_key')}>Remove The Key</button>
              <button type="button" className="btn small" onClick={() => setConfirmRemove(false)}>Keep It</button></>
            : <button type="button" className="btn small danger" disabled={!!busy} onClick={() => setConfirmRemove(true)}>Remove</button>}
        </div>
      )}
      {note && <span className="small" role="status">{note}</span>}
      {error && <div className="error" role="alert">{error}</div>}
    </section>
  )
}
