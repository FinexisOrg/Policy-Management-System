// The document reader: one site-wide setting (Admin > Document reader). 'current' = the reader in the browser
// (pdf.js, OCR, the reading rules and the free AI helper); 'claude' = every PI and Knowledge Bank document is read by
// Claude through the claude-reader Edge Function (Kumar, 9 Dec 2026). If Claude cannot read a document (no key, the
// monthly limit, Anthropic unavailable), that document is read by the current reader instead.
import { supabase } from './supabase'
import { says } from './options'

export type ReaderMode = 'current' | 'claude'
export type ClaudeTask = 'pi' | 'kb_summary' | 'kb_rates' | 'kb_financing'

let cached: { at: number; mode: Promise<ReaderMode> } | null = null
/** Which reader is on for everyone. 'current' when the database has no setting yet (before 1zd-upgrade.sql). */
export function readerMode(fresh = false): Promise<ReaderMode> {
  if (fresh || !cached || Date.now() - cached.at > 60_000) {
    const mode = Promise.resolve(supabase.rpc('reader_mode')).then(({ data, error }) => (!error && data === 'claude' ? 'claude' : 'current') as ReaderMode, () => 'current' as ReaderMode)
    cached = { at: Date.now(), mode }
  }
  return cached.mode
}

const toBase64 = (buf: ArrayBuffer) => {
  const u = new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000))
  return btoa(s)
}

/** What the claude-reader function answers for a document. */
export interface ClaudeAnswer<T> { result: T; model: string }

/** Has Claude read one document: a PDF (sent as is), a spreadsheet's text, or (`pdfText`) the text the reader read
 *  from a PDF, page by page (see pdfTextForClaude). Throws with plain words when it can't. */
export async function claudeRead<T>(task: ClaudeTask, doc: { pdf?: ArrayBuffer; text?: string; pdfText?: boolean }, fileName: string): Promise<ClaudeAnswer<T>> {
  const body = { action: 'read', task, file_name: fileName, ...(doc.pdf ? { pdf_base64: toBase64(doc.pdf) } : { text: doc.text ?? '', pdf_text: !!doc.pdfText }) }
  const { data, error } = await supabase.functions.invoke('claude-reader', { body })
  if (!error) return data as ClaudeAnswer<T>
  let msg = says(error.message)
  const ctx = (error as { context?: Response }).context
  if (ctx && typeof ctx.json === 'function') {
    try { msg = says((await ctx.json()).error ?? msg) } catch { /* not JSON */ }
  } else if (/fetch|send a request|not found/i.test(msg)) {
    msg = 'The claude-reader server function is not reachable'
  }
  throw new Error(msg)
}

/** Admin calls to the claude-reader function (keys and the connection test). Returns the answer, or an error. */
export async function readerAdmin(body: { action: 'save_key' | 'remove_key' | 'test'; slot: 'main' | 'second'; key?: string }): Promise<{ ok?: boolean; note?: string; last4?: string; error?: string }> {
  const { data, error } = await supabase.functions.invoke('claude-reader', { body })
  if (!error) return data
  let msg = says(error.message)
  const ctx = (error as { context?: Response }).context
  if (ctx && typeof ctx.json === 'function') {
    try { msg = says((await ctx.json()).error ?? msg) } catch { /* not JSON */ }
  } else if (/fetch|send a request|not found/i.test(msg)) {
    msg = 'The claude-reader server function is not deployed yet (see supabase/cloud/README.md, "Claude document reader")'
  }
  return { error: msg }
}

/** Money and whole numbers as the reader writes them: "2,478.51" -> "2478.51", "S$ 500,000" -> "500000". */
export function plainAmount(v: string, decimals: 0 | 2): string {
  const t = v.trim()
  if (/^(na|n\/a|included)$/i.test(t)) return /^inc/i.test(t) ? 'Included' : 'NA'
  const m = t.replace(/[A-Z$\s]/gi, '').replace(/,/g, '').match(/^-?\d+(?:\.\d+)?$/)
  if (!m) return t
  const n = Number(m[0])
  return decimals ? n.toFixed(2) : String(Math.round(n))
}
