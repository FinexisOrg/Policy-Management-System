// Supabase Edge Function: reads PIs and Knowledge Bank documents with Claude (Anthropic API), when an admin has
// switched the Document reader to Claude (Admin > Document reader). The switch is one setting for everyone.
//
// Why a server function: the Claude API keys must never reach a browser. Keys are kept in public.reader_keys,
// encrypted here (AES-GCM, key derived from READER_SECRET, or the service role key when that is not set), and only
// this function can read that table. Browsers send the document and which kind it is; the instructions and the
// answer's shape are fixed here, so a signed-in user cannot use the key for anything else.
//
// Actions (POST JSON, signed in):
//   read        ops, BSD, admin: { task: 'pi' | 'kb_summary' | 'kb_rates' | 'kb_financing', file_name, pdf_base64 | text,
//               pdf_text? (true: `text` is a PDF's text, page by page) }. The same document read again within CACHE_DAYS
//               days is answered from reader_cache, free.
//   save_key    admin: { slot: 'main' | 'second', key }   checks the key with Anthropic first, then stores it
//   remove_key  admin: { slot }
//   test        admin: { slot }                         a tiny call, to check the key and the model
//
// Deploy: see supabase/cloud/README.md ("Claude document reader"). Verify JWT on.

const MODELS: Record<string, { label: string; inPerM: number; outPerM: number; fallbacks: boolean }> = {
  'claude-haiku-5-5': { label: 'Claude Haiku 5.5', inPerM: 0.1, outPerM: 0.5, fallbacks: false },
  'claude-sonnet-5-5': { label: 'Claude Sonnet 5.5', inPerM: 2, outPerM: 10, fallbacks: true },
}
/** The model to use for a saved setting: Opus is no longer offered (Kumar, 9 Dec 2026), so a setting saved with it,
 *  or any model not listed, reads with Sonnet. */
export const modelOf = (saved: string | null | undefined) => (saved && MODELS[saved] ? saved : 'claude-sonnet-5-5')
const MAX_BYTES = 24 * 1024 * 1024
export const SLOTS = ['main', 'second'] as const
type Slot = typeof SLOTS[number]
type Task = 'pi' | 'kb_summary' | 'kb_rates' | 'kb_financing'
const TASKS: Task[] = ['pi', 'kb_summary', 'kb_rates', 'kb_financing']

/** The Anthropic message as the SDK returns it (only what is used here). */
export interface ClaudeMessage {
  content: { type: string; text?: string }[]
  stop_reason: string | null
  usage: { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null }
  model: string
}
/** Calls the Messages API with this key (the SDK on Supabase; a stand-in in tests). */
export type CallClaude = (apiKey: string, params: Record<string, unknown>) => Promise<ClaudeMessage>

export interface Env { url: string; anonKey: string; serviceKey: string; secret?: string; callClaude: CallClaude }

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
}
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'content-type': 'application/json' } })

// ---------------------------------------------------------------------------------------------------------------
// Keys: what is accepted, and how they are kept
// ---------------------------------------------------------------------------------------------------------------

/** Empty when the text is a Claude Console API key; else why not, in plain words. */
export function keyProblem(key: string): string {
  if (!key) return 'Paste the API key.'
  if (/^sk-ant-oat/i.test(key)) return 'This is a Claude Code sign-in token (it starts with sk-ant-oat). Anthropic does not allow these in other apps. Create an API key in the Claude Console (it starts with sk-ant-api).'
  if (/^sk-ant-admin/i.test(key)) return 'This is an Admin API key, which cannot read documents. Create a normal API key in the Claude Console (it starts with sk-ant-api).'
  if (!/^sk-ant-api\d{2}-[A-Za-z0-9_-]{20,}$/.test(key)) return 'This does not look like a Claude Console API key. It starts with sk-ant-api and has no spaces.'
  return ''
}

const enc = new TextEncoder()
const b64 = (u: Uint8Array) => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s) }
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
async function aesKey(secret: string) {
  const raw = await crypto.subtle.digest('SHA-256', enc.encode('pws-reader-keys-v1:' + secret))
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
}
export async function seal(secret: string, plain: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const c = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(secret), enc.encode(plain))
  return { cipher: b64(new Uint8Array(c)), iv: b64(iv) }
}
export async function open(secret: string, cipher: string, iv: string) {
  const p = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await aesKey(secret), unb64(cipher))
  return new TextDecoder().decode(p)
}

// ---------------------------------------------------------------------------------------------------------------
// What Claude is asked, and the shape of its answer (structured output)
// ---------------------------------------------------------------------------------------------------------------

const str = { type: 'string' }
const nullable = (t: Record<string, unknown>) => ({ anyOf: [t, { type: 'null' }] })
const obj = (props: Record<string, unknown>) => ({ type: 'object', properties: props, required: Object.keys(props), additionalProperties: false })

/** The PI comparison rows (web/src/lib/piExtract.ts FIELDS), with how each value must be written. */
export const PI_FIELDS: [string, string][] = [
  ['insured_name', 'Life assured / insured person as printed (often "Mr VIP", "Ms VIP" or a placeholder)'],
  ['date_of_birth', 'Date of birth of the life assured, DD/MM/YYYY. Empty if the PI gives only an age'],
  ['gender', '"Male" or "Female"; when the PI states no gender, from the life assured\'s title only: Mr = Male, Mrs / Ms / Miss / Mdm = Female'],
  ['residency', 'Country of residence only, e.g. "Singapore", "Indonesia"'],
  ['underwriting_class', '"Smoker" or "Non-Smoker"'],
  ['currency', 'Policy currency as an ISO code: SGD, USD, AUD, GBP, EUR, HKD, CAD, MYR ...'],
  ['cover_age', 'The age the cover ends at, digits only ("85")'],
  ['insurer', 'Short insurer name: Singlife, Tokio Marine, Great Eastern, Income, AIA, Prudential, Manulife, HSBC Life, FWD, China Life, China Taiping, Etiqa, Raffles Health, or as printed for others. Often shown only in the logo, a page header or footer, or the legal name ("... Limited"): use that'],
  ['policy_name', 'Base plan name without the insurer name and without "(Regular Pay)" etc., e.g. "Elite Term II"'],
  ['policy_term', 'Policy term in years, digits only. For "to age N" plans: N minus the age at entry'],
  ['premium_term', 'Premium term in years, digits only'],
  ['annual_premium', 'Total ANNUAL premium payable for the base plan plus all riders, per year (monthly x 12 if only monthly is given), 2 decimals, no commas or currency ("2478.51")'],
  ['total_premium', 'Total of all premiums paid over the whole policy (the last "total premiums paid to date" of the main illustration plus each rider illustration; for renewable term, up to the last renewal shown), 2 decimals, no commas'],
  ['death_sa', 'Death benefit / sum assured of the base plan, whole number, no commas ("500000")'],
  ['terminal_illness', 'Terminal illness: "Included" if covered by the base plan, an amount if one is stated, "NA" if the PI says it is not covered; empty if the PI never mentions it'],
  ['accidental_death', 'Accidental death benefit: "Included", an amount, or "NA" if the PI does not include it'],
  ['base_premium', 'Annual premium of the base plan alone (without riders), 2 decimals, no commas'],
  ['tpd_sa', 'Total and permanent disability sum assured (rider or base), whole number; "NA" if there is no TPD cover'],
  ['tpd_premium', 'Annual premium of the TPD rider, 2 decimals; "NA" if no TPD rider (or TPD is part of the base plan premium)'],
  ['ci_sa', 'Critical illness sum assured, whole number; "NA" if there is no CI cover'],
  ['ci_premium', 'Annual premium of the critical illness rider, 2 decimals; "NA" if none'],
  ['cash_value', 'Cash / surrender value at the end of the policy term, whole number; "NA" if the plan has no cash value'],
  ['campaigns', 'Any discount or promotion on the premium, copied briefly as written; "NA" if none'],
]
// Anthropic refuses answer shapes with more than 16 optional (nullable) values, and one object per field is too large a
// grammar, so the values are plain strings ("" = not in the PI) and the page and quote come in a separate list.
// piAnswerToFields() turns it back into one { value, page, quote } per field for the app.
const PI_SCHEMA = obj({
  fields: obj(Object.fromEntries(PI_FIELDS.map(([k]) => [k, str]))),
  evidence: { type: 'array', items: obj({ field: { type: 'string', enum: PI_FIELDS.map(([k]) => k) }, page: { type: 'integer' }, quote: str }) },
  issue_date: nullable(str),
  discounted: { type: 'boolean' },
  notes: { type: 'array', items: str },
})
const PI_PROMPT = `You read a life insurance policy illustration (PI) for a Singapore insurance distribution agency and fill
a term plan comparison. For each field give the value, and in evidence, for each field you filled, the PDF page number
it is on (1 = first page) and a short exact quote from the PI that shows it. Use an empty string for a field the PI
does not give: never guess or work a value out from general knowledge. Write the values exactly in these formats:
${PI_FIELDS.map(([k, d]) => `- ${k}: ${d}`).join('\n')}
Also give issue_date (the date the PI was printed or prepared, DD/MM/YYYY, or null), discounted (true when the premium
shown is after a discount) and notes (short points an operations person should check, such as a premium given only
monthly; at most 5, plain English).`

/** Knowledge Bank product facts (web/src/lib/kb.ts FACT_ROWS, the keys without "_"). */
export const KB_FACTS: [string, string][] = [
  ['uw', 'Underwriting'], ['premTerm', 'Premium term'], ['guaranteed', 'Premium rates (guaranteed or not)'], ['modes', 'Payment modes'],
  ['coverTo', 'Cover until (age or term)'], ['death', 'Death benefit'], ['ti', 'Terminal illness'], ['tpd', 'Total and permanent disability'],
  ['ci', 'Critical illness'], ['eci', 'Early critical illness'], ['ad', 'Accidental death'], ['hospital', 'Hospital and surgical benefits'],
  ['deduct', 'Deductible and co-insurance'], ['paBen', 'Accident benefits'], ['income', 'Monthly benefit'], ['conversion', 'Conversion option'],
  ['renew', 'Renewal'], ['inc', 'Increase cover without medical'], ['invest', 'Investment component'], ['account', 'Policy / account value'],
  ['minRate', 'Guaranteed minimum crediting rate'], ['funds', 'Fund choices'], ['bonus', 'Bonuses'], ['maturity', 'Maturity benefit'],
  ['payout', 'Income payouts'], ['cash', 'Cash / surrender value'], ['dist', 'Total distribution cost'], ['surrCharge', 'Surrender charges'],
  ['fees', 'Other fees'], ['freelook', 'Free-look period'], ['grace', 'Grace period'], ['reinstate', 'Reinstatement'],
  ['excl', 'Main exclusions'], ['special', 'Special provisions'], ['consider', 'Important considerations'],
]
export const FIN_FACTS: [string, string][] = [
  ['finPolicies', 'Policies it can finance'], ['finPricing', 'Pricing'], ['finSpread', 'Spread'], ['finCof', 'Cost of funds (COF)'],
  ['finReprice', 'Repricing'], ['finTenor', 'Financing tenors'], ['finQuantum', 'Quantum of finance (how much can be borrowed)'],
  ['finCancel', 'Cancellation fee'], ['finMargin', 'Margin call and close out'], ['finRisks', 'Key risks'], ['finTerms', 'Conditions on the rates'],
  ['fees', 'Other fees'], ['special', 'Special provisions'], ['consider', 'Important considerations'],
]
export const PLAN_TYPES = ['Term life', 'Critical illness', 'Whole life', 'Health', 'Personal accident', 'Disability income', 'Long-term care',
  'Mortgage cover', 'Investment-linked', 'Universal life', 'Endowment', 'Retirement and annuity']
const CURRENCIES = ['SGD', 'USD', 'AUD', 'GBP', 'EUR', 'HKD']
const LOAN_CURRENCIES = ['SGD', 'USD', 'HKD', 'AUD', 'GBP', 'EUR', 'CHF', 'JPY', 'CNY']
const RESIDENCY = ['Singapore citizen', 'Singapore PR', 'Foreigner living in Singapore', 'Non-resident']
const factItems = (keys: [string, string][]) => ({ type: 'array', items: obj({ key: { type: 'string', enum: keys.map(([k]) => k) }, value: str, page: nullable({ type: 'integer' }) }) })

/** Claude's PI answer as the app reads it: one { value, page, quote } per field, null where the PI gives nothing. */
export function piAnswerToFields(a: { fields?: Record<string, string | null>; evidence?: { field: string; page: number; quote: string }[] } & Record<string, unknown>) {
  const fields: Record<string, { value: string; page: number | null; quote: string } | null> = {}
  for (const [k] of PI_FIELDS) {
    const value = String(a.fields?.[k] ?? '').trim()
    const ev = (a.evidence ?? []).find((e) => e.field === k)
    fields[k] = value ? { value, page: ev && ev.page > 0 ? ev.page : null, quote: ev?.quote ?? '' } : null
  }
  const { evidence: _e, ...rest } = a
  return { ...rest, fields }
}

/** How many values in an answer shape may be null or of several types (Anthropic allows at most 16). */
export function unionCount(schema: unknown): number {
  if (!schema || typeof schema !== 'object') return 0
  const o = schema as Record<string, unknown>
  let n = o.anyOf || Array.isArray(o.type) ? 1 : 0
  for (const v of Object.values(o)) n += Array.isArray(v) ? v.reduce((t: number, x) => t + unionCount(x), 0) : unionCount(v)
  return n
}

const KB_SUMMARY_SCHEMA = obj({
  name: nullable(str), insurer: nullable(str),
  plan_type: nullable({ type: 'string', enum: PLAN_TYPES }),
  currencies: { type: 'array', items: { type: 'string', enum: CURRENCIES } },
  entry_age_min: nullable({ type: 'integer' }), entry_age_max: nullable({ type: 'integer' }),
  residency: { type: 'array', items: { type: 'string', enum: RESIDENCY } },
  sa_min: nullable({ type: 'number' }), sa_max: nullable({ type: 'number' }),
  dpi: { type: 'boolean' }, offshore: { type: 'boolean' },
  facts: factItems(KB_FACTS),
  notes: { type: 'array', items: str },
})
const KB_SUMMARY_PROMPT = `You read an insurer's Product Summary (Singapore) for a Knowledge Bank of insurance products. Give
only what the document states, never general knowledge. name: the plan's name without the insurer and without
"(Regular Pay)" etc.; insurer: short insurer name; plan_type: the kind of plan (null if the document does not say);
currencies: policy currencies offered; entry ages and minimum / maximum sum assured as numbers (null if not stated);
residency: who can apply; dpi: true only for Direct Purchase Insurance; offshore: true only if the plan is offshore.
facts: one short sentence or phrase per topic the document covers, in the document's own words (at most 300
characters each), with the PDF page (1 = first page); leave a topic out when the document does not cover it:
${KB_FACTS.map(([k, d]) => `- ${k}: ${d}`).join('\n')}
notes: at most 5 short points someone should check.`

const KB_RATES_SCHEMA = obj({
  per_sum_assured: nullable({ type: 'number' }),
  frequency: { type: 'string', enum: ['annual', 'semi-annual', 'quarterly', 'monthly', 'not stated'] },
  rates: { type: 'array', items: obj({ age: { type: 'integer' }, gender: { type: 'string', enum: ['Male', 'Female'] }, smoker: { type: 'boolean' }, rate: { type: 'number' }, ci_rate: nullable({ type: 'number' }) }) },
  notes: { type: 'array', items: str },
})
const KB_RATES_PROMPT = `You read an insurer's premium rate sheet. Give every premium rate in it: one row per age, gender and
smoker status, the base plan's rate and the critical illness rider's rate when the sheet has one (else null). When the
sheet gives one rate per age band, give a row for every age in the band. per_sum_assured: the amount of sum assured the
rates are per (1000 for "per $1,000 sum assured"; null if not stated). frequency: how often the rate is paid. Copy the
numbers exactly; do not convert them. If the sheet has tables for several policy terms, use the first and say so in notes.`

const KB_FIN_SCHEMA = obj({
  name: nullable(str), provider: nullable(str),
  currencies: { type: 'array', items: { type: 'string', enum: LOAN_CURRENCIES } },
  facts: factItems(FIN_FACTS),
  fin_rates: { type: 'array', items: obj({ currency: { type: 'string', enum: LOAN_CURRENCIES }, tenor_months: { type: 'integer' }, rate: { type: 'number' }, as_of: nullable(str), kind: { type: 'string', enum: ['cof', 'drawdown'] } }) },
  notes: { type: 'array', items: str },
})
const KB_FIN_PROMPT = `You read a bank's premium financing document (a loan to pay a life insurance premium). Give only what it
states. name: the product's name; provider: the bank's short name; currencies: loan currencies. facts: one short passage
per topic, in the document's words (at most 300 characters), with the PDF page; leave out topics it does not cover:
${FIN_FACTS.map(([k, d]) => `- ${k}: ${d}`).join('\n')}
fin_rates: each cost-of-funds ("cof") or drawdown rate in its tables, in percent per year, with the tenor in months and
as_of as YYYY-MM-DD when the document dates the rates. notes: at most 5 short points to check.`

// Effort stays 'medium' for every kind: at 'low', Haiku 5.5 read 5 wrong premiums on 17 test PIs (10 Dec 2026) for
// about a fifth less cost.
const TASK_SETUP: Record<Task, { prompt: string; schema: unknown; maxTokens: number }> = {
  pi: { prompt: PI_PROMPT, schema: PI_SCHEMA, maxTokens: 16000 },
  kb_summary: { prompt: KB_SUMMARY_PROMPT, schema: KB_SUMMARY_SCHEMA, maxTokens: 16000 },
  kb_rates: { prompt: KB_RATES_PROMPT, schema: KB_RATES_SCHEMA, maxTokens: 64000 },
  kb_financing: { prompt: KB_FIN_PROMPT, schema: KB_FIN_SCHEMA, maxTokens: 16000 },
}

export const schemaFor = (task: Task) => TASK_SETUP[task].schema

/** The Messages API request for one document: a PDF, a spreadsheet's text, or (`pdfText`) the text the app read from
 *  a PDF, page by page. Text costs about a third of a PDF page (a PDF page is sent as its text and a picture of it),
 *  and read as well on every test (10 Dec 2026), so the app sends a PDF's text whenever every page has its own text. */
export function requestFor(task: Task, model: string, doc: { pdf_base64?: string; text?: string; pdf_text?: boolean }, fileName: string) {
  const s = TASK_SETUP[task]
  const source = doc.pdf_base64
    ? { type: 'base64', media_type: 'application/pdf', data: doc.pdf_base64 }
    : { type: 'text', media_type: 'text/plain', data: doc.text ?? '' }
  const ask = !doc.pdf_base64 && doc.pdf_text
    ? 'This is the text of a PDF document, page by page: "=== Page N ===" starts page N (use those page numbers). The columns of a table are separated by two or more spaces. Pictures (such as a logo) are not included. Read it and answer in the required JSON format.'
    : 'Read this document and answer in the required JSON format.'
  const params: Record<string, unknown> = {
    model, max_tokens: s.maxTokens,
    // The instructions are the same for every document of a kind: cached, so the next document read within 5 minutes
    // (the other PIs of the same request) pays a tenth for them (about 2,600 tokens for a PI).
    system: [{ type: 'text', text: s.prompt, cache_control: { type: 'ephemeral' } }],
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: s.schema } },
    messages: [{ role: 'user', content: [
      { type: 'document', source, title: fileName.slice(0, 200) },
      { type: 'text', text: ask },
    ] }],
  }
  // Server-side fallback: if a safety check declines the request, Anthropic retries it on another model.
  if (MODELS[model]?.fallbacks) { params.betas = ['server-side-fallback-2026-07-01']; params.fallbacks = 'default' }
  return params
}

export function costOf(model: string, u: ClaudeMessage['usage']) {
  const m = MODELS[model] ?? MODELS['claude-sonnet-5-5']
  const input = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) * 1.25 + (u.cache_read_input_tokens ?? 0) * 0.1
  // Haiku 5.5 costs more for prompts over 100,000 tokens.
  const big = model === 'claude-haiku-5-5' && input > 100_000
  return (input * (big ? 0.5 : m.inPerM) + (u.output_tokens ?? 0) * (big ? 2.5 : m.outPerM)) / 1_000_000
}

/** How long a reading is kept for the same document read again. Short, as it holds what Claude read from the PI
 *  (date of birth, gender, the name as printed): long enough for a request's PIs to be opened again while it is
 *  worked on. */
export const CACHE_DAYS = 14
/** The cache key of one reading: a SHA-256 of the instructions, answer shape, model and the document as sent. A
 *  change to the instructions or the answer shape reads documents afresh. */
export async function cacheKey(task: Task, model: string, content: string, pdfText: boolean) {
  const s = TASK_SETUP[task]
  const raw = enc.encode(JSON.stringify([task, model, s.prompt, s.schema, pdfText]) + '\n' + content)
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', raw))].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const status = (e: unknown) => Number((e as { status?: number })?.status ?? 0)
/** Plain words for an API error (never the key). */
export function sayApiError(e: unknown): string {
  const s = status(e)
  if (s === 401) return 'Anthropic did not accept the API key (it may have been deleted or disabled in the Claude Console).'
  if (s === 403) return 'This API key is not allowed to use this model.'
  if (s === 429) return 'Anthropic is limiting requests on this key right now (rate or spending limit in the Claude Console).'
  if (s === 529 || s >= 500) return 'Anthropic is busy or unavailable right now.'
  if (s === 400) return 'Anthropic could not take this document: ' + String((e as Error)?.message ?? '').replace(/sk-ant-[\w-]+/g, '').slice(0, 200)
  return 'Could not reach Anthropic: ' + String((e as Error)?.message ?? e).replace(/sk-ant-[\w-]+/g, '').slice(0, 200)
}
/** Worth trying the second key: this key failed, not the document. */
const keyFailed = (e: unknown) => [401, 403, 429, 529].includes(status(e)) || status(e) >= 500

// ---------------------------------------------------------------------------------------------------------------
// The handler
// ---------------------------------------------------------------------------------------------------------------

export async function handle(req: Request, env: Env, fetchFn: typeof fetch = fetch): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return reply(405, { error: 'Use POST' })
  if (!env.url || !env.anonKey || !env.serviceKey) return reply(500, { error: 'Function is missing its Supabase settings' })
  const secret = env.secret || env.serviceKey

  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
  if (!token) return reply(401, { error: 'Sign in first' })
  const me = await fetchFn(`${env.url}/auth/v1/user`, { headers: { apikey: env.anonKey, authorization: `Bearer ${token}` } })
  if (!me.ok) return reply(401, { error: 'Your session has expired. Sign in again.' })
  const userId: string = (await me.json()).id
  const asCaller = { apikey: env.anonKey, authorization: `Bearer ${token}`, 'content-type': 'application/json' }
  const asServer = { apikey: env.serviceKey, authorization: `Bearer ${env.serviceKey}`, 'content-type': 'application/json' }
  const rpc = async (name: string, args: unknown, headers = asCaller) => {
    const r = await fetchFn(`${env.url}/rest/v1/rpc/${name}`, { method: 'POST', headers, body: JSON.stringify(args ?? {}) })
    const t = await r.text()
    let j: unknown = null
    try { j = t ? JSON.parse(t) : null } catch { j = t }
    return { ok: r.ok, data: j, error: r.ok ? '' : String((j as { message?: string })?.message ?? t) }
  }
  const rest = (path: string, init: RequestInit = {}) => fetchFn(`${env.url}/rest/v1/${path}`, { ...init, headers: { ...asServer, ...(init.headers ?? {}) } })
  const isAdmin = async () => (await rpc('has_role', { r: 'admin' })).data === true

  let body: Record<string, unknown>
  try { body = await req.json() } catch { return reply(400, { error: 'Send the details as JSON' }) }
  const action = String(body.action ?? '')

  const settings = async () => {
    const r = await rest('reader_settings?select=mode,model,monthly_limit_usd&id=eq.true')
    const rows = r.ok ? await r.json() : []
    const row = (rows[0] ?? { mode: 'current', model: 'claude-sonnet-5-5', monthly_limit_usd: 50 }) as { mode: string; model: string; monthly_limit_usd: number }
    return { ...row, model: modelOf(row.model) }
  }
  const keys = async (): Promise<{ slot: Slot; key: string }[]> => {
    const r = await rest('reader_keys?select=slot,cipher,iv&order=slot.asc')
    if (!r.ok) return []
    const out: { slot: Slot; key: string }[] = []
    for (const row of await r.json()) {
      try { out.push({ slot: row.slot, key: await open(secret, row.cipher, row.iv) }) } catch { /* a key saved with another secret: unusable */ }
    }
    return out
  }
  const logUsage = (row: Record<string, unknown>) => rest('reader_usage', { method: 'POST', headers: { prefer: 'return=minimal' }, body: JSON.stringify({ user_id: userId, ...row }) }).catch(() => null)
  const testCall = (apiKey: string, model: string) => env.callClaude(apiKey, {
    model, max_tokens: 2000, output_config: { effort: 'low' },
    messages: [{ role: 'user', content: 'Reply with the single word OK.' }],
  })

  // ---- Admin: keys ----
  if (action === 'save_key' || action === 'remove_key' || action === 'test') {
    if (!await isAdmin()) return reply(403, { error: 'Only an admin can change the document reader' })
    const slot = String(body.slot ?? '') as Slot
    if (!SLOTS.includes(slot)) return reply(400, { error: 'Choose the main or second key' })
    const { model } = await settings()

    if (action === 'remove_key') {
      const r = await rest(`reader_keys?slot=eq.${slot}`, { method: 'DELETE' })
      if (!r.ok) return reply(500, { error: 'Could not remove the key' })
      const l = await rpc('reader_log_key', { p_slot: slot, p_action: 'removed', p_last4: '' })
      if (!l.ok) return reply(400, { error: l.error })
      return reply(200, { ok: true })
    }

    let apiKey = ''
    if (action === 'save_key') {
      apiKey = String(body.key ?? '').trim()
      const problem = keyProblem(apiKey)
      if (problem) return reply(400, { error: problem })
    } else {
      apiKey = (await keys()).find((k) => k.slot === slot)?.key ?? ''
      if (!apiKey) return reply(400, { error: 'There is no key saved here, or it can no longer be read: save it again.' })
    }
    const started = Date.now()
    let ok = true, note = ''
    try {
      const m = await testCall(apiKey, model)
      const cost = costOf(model, m.usage)
      note = `${MODELS[model]?.label ?? model} answered in ${(Math.round((Date.now() - started) / 100) / 10).toFixed(1)} s.`
      await logUsage({ task: 'test', model, key_slot: slot, input_tokens: m.usage.input_tokens, output_tokens: m.usage.output_tokens, cost_usd: cost })
    } catch (e) {
      ok = false; note = sayApiError(e)
      if (action === 'save_key' && status(e) === 401) return reply(400, { error: 'Anthropic did not accept this key. Check that it was copied whole and has not been deleted in the Claude Console.' })
      await logUsage({ task: 'test', model, key_slot: slot, ok: false, error: note })
    }
    const last4 = apiKey.slice(-4)
    if (action === 'save_key') {
      const sealed = await seal(secret, apiKey)
      const r = await rest('reader_keys?on_conflict=slot', {
        method: 'POST', headers: { prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({ slot, ...sealed, last4, saved_by: userId, saved_at: new Date().toISOString(), test_ok: ok, test_at: new Date().toISOString(), test_note: note }),
      })
      if (!r.ok) return reply(500, { error: 'Could not save the key: ' + (await r.text()).slice(0, 200) })
      const l = await rpc('reader_log_key', { p_slot: slot, p_action: 'saved', p_last4: last4 })
      if (!l.ok) return reply(400, { error: l.error })
    } else {
      await rest(`reader_keys?slot=eq.${slot}`, { method: 'PATCH', headers: { prefer: 'return=minimal' }, body: JSON.stringify({ test_ok: ok, test_at: new Date().toISOString(), test_note: note }) })
    }
    return reply(200, { ok, note, last4 })
  }

  // ---- Reading a document ----
  if (action !== 'read') return reply(400, { error: 'Unknown action' })
  const can = await rpc('reader_can_use', {})
  if (can.data !== true) return reply(403, { error: 'Your role cannot have documents read' })
  const task = String(body.task ?? '') as Task
  if (!TASKS.includes(task)) return reply(400, { error: 'Unknown kind of document' })
  const fileName = String(body.file_name ?? 'document').slice(0, 200)
  const pdf = typeof body.pdf_base64 === 'string' ? body.pdf_base64 : ''
  const text = typeof body.text === 'string' ? body.text : ''
  if (!pdf && !text) return reply(400, { error: 'Send the document' })
  if (pdf.length * 0.75 > MAX_BYTES || text.length > MAX_BYTES) return reply(413, { error: 'The document is too large for Claude to read (over 24 MB)' })

  const pdfText = !pdf && body.pdf_text === true
  const s = await settings()
  if (s.mode !== 'claude') return reply(409, { error: 'The document reader is set to the current reader', fallback: true })

  // The same document read again (the request page opened again, the same PDF on another request): the answer kept
  // from the first reading is given, free. Kept CACHE_DAYS days, only for the same instructions, answer shape and model.
  const key = await cacheKey(task, s.model, pdf || text, pdfText)
  const since = new Date(Date.now() - CACHE_DAYS * 86_400_000).toISOString()
  const hit = await rest(`reader_cache?select=result&key=eq.${key}&at=gte.${encodeURIComponent(since)}`).then((r) => (r.ok ? r.json() : []), () => [])
  if (Array.isArray(hit) && hit[0]?.result) {
    await logUsage({ task, file_name: fileName, model: s.model, key_slot: 'cache', input_tokens: 0, output_tokens: 0, cost_usd: 0, ok: true })
    return reply(200, { result: hit[0].result, model: s.model, cost_usd: 0, cached: true })
  }

  const spent = Number((await rpc('reader_month_spent', {}, asServer)).data ?? 0)
  if (Number(s.monthly_limit_usd) >= 0 && spent >= Number(s.monthly_limit_usd)) {
    return reply(402, { error: `This month's Claude spending limit (US$${Number(s.monthly_limit_usd).toFixed(2)}) is reached`, fallback: true })
  }
  const all = await keys()
  if (!all.length) return reply(409, { error: 'No Claude API key is saved', fallback: true })

  const params = requestFor(task, s.model, { pdf_base64: pdf || undefined, text: pdf ? undefined : text, pdf_text: pdfText }, fileName)
  let lastError = ''
  for (const k of all) {
    try {
      const m = await env.callClaude(k.key, params)
      const cost = costOf(s.model, m.usage)
      const base = { task, file_name: fileName, model: m.model || s.model, key_slot: k.slot, input_tokens: m.usage.input_tokens, output_tokens: m.usage.output_tokens, cost_usd: cost }
      if (m.stop_reason === 'refusal') { await logUsage({ ...base, ok: false, error: 'Claude declined to read this document' }); return reply(422, { error: 'Claude declined to read this document', fallback: true }) }
      if (m.stop_reason === 'max_tokens') { await logUsage({ ...base, ok: false, error: 'The answer was too long' }); return reply(422, { error: 'The document is too long for one reading', fallback: true }) }
      const t = m.content.find((c) => c.type === 'text')?.text ?? ''
      let result: unknown
      try { result = JSON.parse(t) } catch { await logUsage({ ...base, ok: false, error: 'Unreadable answer' }); return reply(502, { error: 'Claude gave an answer that could not be read', fallback: true }) }
      if (task === 'pi' && result && typeof result === 'object') result = piAnswerToFields(result as Parameters<typeof piAnswerToFields>[0])
      await logUsage({ ...base, ok: true })
      // Kept for the next reading of the same document; older answers are removed (before 1zh-upgrade.sql there is no
      // table, and nothing is kept).
      await rest('reader_cache?on_conflict=key', { method: 'POST', headers: { prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ key, task, model: s.model, result, at: new Date().toISOString() }) }).catch(() => null)
      await rest(`reader_cache?at=lt.${encodeURIComponent(since)}`, { method: 'DELETE' }).catch(() => null)
      return reply(200, { result, model: base.model, cost_usd: cost })
    } catch (e) {
      lastError = sayApiError(e)
      if (!keyFailed(e)) break
    }
  }
  await logUsage({ task, file_name: fileName, model: s.model, ok: false, error: lastError })
  return reply(502, { error: lastError, fallback: true })
}

// Runs on Supabase (Deno), with the Anthropic SDK. Not used when tests import handle() directly.
declare const Deno: { env: { get(k: string): string | undefined }; serve(h: (r: Request) => Promise<Response>): void } | undefined
if (typeof Deno !== 'undefined') {
  const sdk = import('npm:@anthropic-ai/sdk@1.18.0')
  const callClaude: CallClaude = async (apiKey, params) => {
    // deno-lint-ignore no-explicit-any
    const { default: Anthropic } = await sdk as any
    const client = new Anthropic({ apiKey, maxRetries: 1, timeout: 140_000 })
    const stream = params.betas ? client.beta.messages.stream(params) : client.messages.stream(params)
    return await stream.finalMessage()
  }
  Deno.serve((req) => handle(req, {
    url: Deno!.env.get('SUPABASE_URL') ?? '',
    anonKey: Deno!.env.get('SUPABASE_ANON_KEY') ?? '',
    serviceKey: Deno!.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    secret: Deno!.env.get('READER_SECRET') ?? '',
    callClaude,
  }))
}
