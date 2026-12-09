// Checks the claude-reader Edge Function with made-up calls (no Supabase, no Anthropic needed).
// Usage: node tests/claude-reader/check.mjs
import { handle, keyProblem, seal, open, costOf, requestFor, PI_FIELDS, unionCount, schemaFor, modelOf, cacheKey, CACHE_DAYS } from '../../supabase/functions/claude-reader/index.ts'

let pass = 0, fail = 0
const ok = (c, m) => { if (c) { pass++; console.log('✓', m) } else { fail++; console.log('✗', m) } }
const GOOD = 'sk-ant-api03-' + 'a'.repeat(80) + 'Xb7Q'
const GOOD2 = 'sk-ant-api03-' + 'b'.repeat(80) + 'Zz99'

// A fake Supabase: who is signed in, their role, the settings, the keys table and the usage log.
// `cache`: the reader_cache table exists (1zh-upgrade.sql); without it the table is missing (404), as before 1zh.
function fakeDb({ role = 'admin', mode = 'claude', model = 'claude-sonnet-5-5', limit = 50, spent = 0, cache = false } = {}) {
  const db = { keys: [], usage: [], logs: [], cache: [], settings: { mode, model, monthly_limit_usd: limit } }
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url), p = u.pathname, method = init.method ?? 'GET'
    const body = init.body ? JSON.parse(init.body) : null
    if (p === '/auth/v1/user') return new Response(JSON.stringify({ id: 'u-' + role }))
    if (p === '/rest/v1/rpc/has_role') return new Response(JSON.stringify(role === body.r))
    if (p === '/rest/v1/rpc/reader_can_use') return new Response(JSON.stringify(['ops', 'bsd', 'admin'].includes(role)))
    if (p === '/rest/v1/rpc/reader_month_spent') return new Response(JSON.stringify(spent))
    if (p === '/rest/v1/rpc/reader_log_key') { db.logs.push(body); return new Response('null') }
    if (p === '/rest/v1/reader_settings') return new Response(JSON.stringify([db.settings]))
    if (p === '/rest/v1/reader_usage') { db.usage.push(body); return new Response('', { status: 201 }) }
    if (p === '/rest/v1/reader_cache') {
      if (!cache) return new Response(JSON.stringify({ message: 'relation "public.reader_cache" does not exist' }), { status: 404 })
      const key = u.searchParams.get('key')?.slice(3), since = u.searchParams.get('at')
      if (method === 'GET') return new Response(JSON.stringify(db.cache.filter((c) => c.key === key && c.at >= since.slice(4))))
      if (method === 'POST') { db.cache = db.cache.filter((c) => c.key !== body.key).concat(body); return new Response('', { status: 201 }) }
      if (method === 'DELETE') { db.cache = db.cache.filter((c) => !(c.at < since.slice(3))); return new Response(null, { status: 204 }) }
    }
    if (p === '/rest/v1/reader_keys') {
      if (method === 'GET') return new Response(JSON.stringify(db.keys))
      if (method === 'POST') { db.keys = db.keys.filter((k) => k.slot !== body.slot).concat(body); return new Response('', { status: 201 }) }
      if (method === 'DELETE') { const s = u.searchParams.get('slot').slice(3); db.keys = db.keys.filter((k) => k.slot !== s); return new Response(null, { status: 204 }) }
      if (method === 'PATCH') { const s = u.searchParams.get('slot').slice(3); db.keys = db.keys.map((k) => (k.slot === s ? { ...k, ...body } : k)); return new Response(null, { status: 204 }) }
    }
    throw new Error('unexpected call ' + method + ' ' + url)
  }
  return { db, fetchFn }
}
const apiError = (status) => Object.assign(new Error('err ' + status), { status })
const answer = (obj, extra = {}) => ({ content: [{ type: 'text', text: JSON.stringify(obj) }], stop_reason: 'end_turn', usage: { input_tokens: 25000, output_tokens: 1000 }, model: 'claude-sonnet-5-5', ...extra })
async function call(f, body, callClaude, token = 't') {
  const calls = []
  const env = { url: 'https://db.example', anonKey: 'anon', serviceKey: 'svc-secret', callClaude: async (k, p) => { calls.push({ k, p }); return callClaude(k, p) } }
  const req = new Request('https://fn', { method: 'POST', headers: token ? { authorization: 'Bearer ' + token } : {}, body: JSON.stringify(body) })
  const res = await handle(req, env, f.fetchFn)
  return { status: res.status, body: await res.json(), calls }
}

// Key checks
ok(keyProblem(GOOD) === '', 'a Console API key (sk-ant-api...) is accepted')
ok(/Claude Code sign-in token/.test(keyProblem('sk-ant-oat01-abcdefghijklmnopqrstuvwxyz')), 'a Claude Code subscription token is refused, saying why')
ok(/Admin API key/.test(keyProblem('sk-ant-admin01-abcdefghijklmnopqrstuvwxyz')), 'an Admin API key is refused')
ok(keyProblem('hello') !== '' && keyProblem('') !== '', 'anything else is refused')
const s = await seal('x', GOOD)
ok(s.cipher && !s.cipher.includes('sk-ant') && await open('x', s.cipher, s.iv) === GOOD, 'keys are stored encrypted and read back with the same secret')
let threw = false; try { await open('other', s.cipher, s.iv) } catch { threw = true }
ok(threw, 'another secret cannot read a stored key')
ok(Math.abs(costOf('claude-sonnet-5-5', { input_tokens: 25000, output_tokens: 1000 }) - 0.06) < 1e-9, 'cost: Sonnet 5.5, 25,000 in + 1,000 out = US$0.06')
ok(Math.abs(costOf('claude-haiku-5-5', { input_tokens: 25000, output_tokens: 1000 }) - 0.003) < 1e-9, 'cost: Haiku 5.5 = US$0.003')
const rq = requestFor('pi', 'claude-sonnet-5-5', { pdf_base64: 'JVBERi0=' }, 'PI.pdf')
ok(rq.messages[0].content[0].source.media_type === 'application/pdf' && rq.output_config.format.type === 'json_schema', 'a PI is sent as a PDF document with a fixed JSON answer shape')
ok(Object.keys(rq.output_config.format.schema.properties.fields.properties).length === PI_FIELDS.length && PI_FIELDS.length === 23, 'the answer has all 23 PI comparison fields')
for (const t of ['pi', 'kb_summary', 'kb_rates', 'kb_financing']) ok(unionCount(schemaFor(t)) <= 16, `the ${t} answer shape has at most 16 optional values (Anthropic's limit): ${unionCount(schemaFor(t))}`)
ok(rq.fallbacks === 'default' && requestFor('pi', 'claude-haiku-5-5', { text: 'x' }, 'a').fallbacks === undefined, 'server-side fallback on Sonnet, not Haiku')
ok(rq.system[0].cache_control?.type === 'ephemeral' && rq.system[0].text.includes('policy illustration'), 'the fixed instructions are marked for caching (the next PI within 5 minutes pays a tenth for them)')
const tq = requestFor('pi', 'claude-haiku-5-5', { text: '=== Page 1 ===\nPlan  Term Life', pdf_text: true }, 'PI.pdf')
ok(tq.messages[0].content[0].source.media_type === 'text/plain' && /text of a PDF document, page by page/.test(tq.messages[0].content[1].text), "a PDF's text is sent as text, with how its pages and columns are written")
ok(!/text of a PDF/.test(requestFor('kb_rates', 'claude-haiku-5-5', { text: 'age,rate' }, 'r.csv').messages[0].content[1].text), "a spreadsheet's text is not called a PDF's text")
ok(rq.output_config.effort === 'medium', "effort stays medium (low read wrong premiums in the 10 Dec test)")
const k1 = await cacheKey('pi', 'claude-haiku-5-5', 'abc', false)
ok(/^[0-9a-f]{64}$/.test(k1) && k1 === await cacheKey('pi', 'claude-haiku-5-5', 'abc', false), 'cache key: a SHA-256, the same for the same document')
ok(k1 !== await cacheKey('pi', 'claude-sonnet-5-5', 'abc', false) && k1 !== await cacheKey('pi', 'claude-haiku-5-5', 'abd', false) && k1 !== await cacheKey('kb_summary', 'claude-haiku-5-5', 'abc', false) && k1 !== await cacheKey('pi', 'claude-haiku-5-5', 'abc', true), 'cache key: another model, document, kind or form gives another key')
ok(CACHE_DAYS === 14, 'answers are kept 14 days')
ok(modelOf('claude-opus-5-5') === 'claude-sonnet-5-5' && modelOf(null) === 'claude-sonnet-5-5' && modelOf('claude-haiku-5-5') === 'claude-haiku-5-5', 'Opus is no longer offered: a setting saved with it reads with Sonnet')

// Admin saves a key
let f = fakeDb()
let r = await call(f, { action: 'save_key', slot: 'main', key: GOOD }, async () => answer({}))
ok(r.status === 200 && r.body.ok && r.body.last4 === 'Xb7Q', 'admin saves a key: tested with Anthropic first, last 4 returned')
ok(f.db.keys.length === 1 && !JSON.stringify(f.db.keys).includes(GOOD) && f.db.keys[0].last4 === 'Xb7Q', 'the stored row holds only the encrypted key and its last 4')
ok(f.db.logs[0]?.p_action === 'saved' && f.db.logs[0]?.p_last4 === 'Xb7Q', 'the change is written to the audit log (last 4 only)')
ok(!JSON.stringify(r.body).includes(GOOD), 'the key is never sent back')
r = await call(f, { action: 'save_key', slot: 'second', key: 'sk-ant-oat01-' + 'c'.repeat(60) }, async () => answer({}))
ok(r.status === 400 && /sign-in token/.test(r.body.error) && r.calls.length === 0, 'a Claude Code token is refused without calling Anthropic')
r = await call(f, { action: 'save_key', slot: 'second', key: GOOD2 }, async () => { throw apiError(401) })
ok(r.status === 400 && /did not accept/.test(r.body.error) && f.db.keys.length === 1, 'a key Anthropic rejects is not saved')
r = await call(f, { action: 'test', slot: 'main' }, async (k) => (k === GOOD ? answer({}) : null))
ok(r.status === 200 && r.body.ok && /answered/.test(r.body.note) && r.calls[0].k === GOOD, 'Test connection uses the stored key')
r = await call(fakeDb({ role: 'ops' }), { action: 'save_key', slot: 'main', key: GOOD }, async () => answer({}))
ok(r.status === 403, 'only an admin can save keys')

// Reading
const piAnswer = { fields: { ...Object.fromEntries(PI_FIELDS.map(([k]) => [k, ''])), insurer: 'FWD', policy_name: 'Future First' }, evidence: [{ field: 'insurer', page: 1, quote: 'FWD Singapore' }], issue_date: '01/12/2026', discounted: false, notes: [] }
f.db.keys.push({ slot: 'second', ...(await seal('svc-secret', GOOD2)) })
r = await call(f, { action: 'read', task: 'pi', file_name: 'PI1.pdf', pdf_base64: 'JVBERi0=' }, async () => answer(piAnswer))
ok(r.status === 200 && r.body.result.fields.insurer.value === 'FWD' && Math.abs(r.body.cost_usd - 0.06) < 1e-9, 'a PI is read and the answer returned with its cost')
ok(r.body.result.fields.insurer.page === 1 && r.body.result.fields.insurer.quote === 'FWD Singapore' && r.body.result.fields.policy_name.page === null && r.body.result.fields.cover_age === null && !('evidence' in r.body.result), 'the PI answer goes to the app as value, page and quote per field (null when blank)')
ok(f.db.usage.at(-1)?.task === 'pi' && f.db.usage.at(-1)?.ok && f.db.usage.at(-1)?.file_name === 'PI1.pdf', 'the reading is logged (no contents)')
ok(!JSON.stringify(f.db.usage).includes('FWD'), 'nothing read from the document is kept in the log')
r = await call(f, { action: 'read', task: 'pi', file_name: 'PI1.pdf', pdf_base64: 'JVBERi0=' }, async (k) => { if (k === GOOD) throw apiError(429); return answer(piAnswer) })
ok(r.status === 200 && r.calls.length === 2 && r.calls[1].k === GOOD2, 'when the main key is limited, the second key is used')
r = await call(f, { action: 'read', task: 'pi', file_name: 'PI1.pdf', pdf_base64: 'JVBERi0=' }, async () => { throw apiError(400) })
ok(r.status === 502 && r.body.fallback && r.calls.length === 1, 'a document Anthropic cannot take is not retried on the second key; the browser falls back')
r = await call(f, { action: 'read', task: 'pi', file_name: 'x.pdf', pdf_base64: 'JVBERi0=' }, async () => answer({}, { stop_reason: 'refusal' }))
ok(r.status === 422 && r.body.fallback, 'a declined reading falls back to the current reader')
r = await call(fakeDb({ role: 'ops', mode: 'current' }), { action: 'read', task: 'pi', file_name: 'x.pdf', pdf_base64: 'JVBERi0=' }, async () => answer(piAnswer))
ok(r.status === 409 && r.calls.length === 0, 'nothing is sent to Claude while the current reader is on')
f = fakeDb({ role: 'ops', spent: 50 }); f.db.keys.push({ slot: 'main', ...(await seal('svc-secret', GOOD)) })
r = await call(f, { action: 'read', task: 'pi', file_name: 'x.pdf', pdf_base64: 'JVBERi0=' }, async () => answer(piAnswer))
ok(r.status === 402 && r.calls.length === 0 && r.body.fallback, 'the monthly limit stops Claude; the browser falls back')
f = fakeDb({ role: 'introducer' }); f.db.keys.push({ slot: 'main', ...(await seal('svc-secret', GOOD)) })
r = await call(f, { action: 'read', task: 'pi', file_name: 'x.pdf', pdf_base64: 'JVBERi0=' }, async () => answer(piAnswer))
ok(r.status === 403 && r.calls.length === 0, 'introducers cannot have documents read')
r = await call(f, { action: 'read', task: 'free_prompt', text: 'write me a poem' }, async () => answer({}))
ok(r.status >= 400 && r.calls.length === 0, 'only the fixed reading tasks are possible')
r = await call(fakeDb(), { action: 'read' }, async () => answer({}), '')
ok(r.status === 401, 'not signed in: refused')

// The same document read again: answered from reader_cache, free (1zh-upgrade.sql)
f = fakeDb({ role: 'ops', cache: true }); f.db.keys.push({ slot: 'main', ...(await seal('svc-secret', GOOD)) })
const pdfText = { action: 'read', task: 'pi', file_name: 'PI1.pdf', text: '=== Page 1 ===\nFWD Future First', pdf_text: true }
r = await call(f, pdfText, async () => answer(piAnswer))
ok(r.status === 200 && r.calls.length === 1 && r.calls[0].p.messages[0].content[0].source.media_type === 'text/plain' && f.db.cache.length === 1, "a PDF's text is read by Claude and the answer kept")
ok(f.db.cache[0].task === 'pi' && !('file_name' in f.db.cache[0]) && /^[0-9a-f]{64}$/.test(f.db.cache[0].key), 'the kept answer has no file name, only a hash of the document')
r = await call(f, pdfText, async () => answer(piAnswer))
ok(r.status === 200 && r.calls.length === 0 && r.body.cached && r.body.cost_usd === 0 && r.body.result.fields.insurer.value === 'FWD', 'read again: the kept answer, no call to Claude, no cost')
ok(f.db.usage.at(-1)?.key_slot === 'cache' && f.db.usage.at(-1)?.cost_usd === 0 && f.db.usage.at(-1)?.ok, 'a kept answer is logged as a free reading')
r = await call(f, { ...pdfText, text: pdfText.text + ' changed' }, async () => answer(piAnswer))
ok(r.calls.length === 1 && f.db.cache.length === 2, 'another document is read by Claude')
f.db.settings.monthly_limit_usd = 0
r = await call(f, pdfText, async () => answer(piAnswer))
ok(r.status === 200 && r.body.cached && r.calls.length === 0, 'a kept answer is given even when the monthly limit is reached (it costs nothing)')
f.db.settings.monthly_limit_usd = 50
f.db.cache = f.db.cache.map((c) => ({ ...c, at: new Date(Date.now() - (CACHE_DAYS + 1) * 86_400_000).toISOString() }))
r = await call(f, pdfText, async () => answer(piAnswer))
ok(r.calls.length === 1 && f.db.cache.length === 1 && f.db.cache[0].at > new Date(Date.now() - 60_000).toISOString(), 'an answer older than 14 days is not used, and old answers are removed')
f.db.settings.model = 'claude-haiku-5-5'
r = await call(f, pdfText, async () => answer(piAnswer))
ok(r.calls.length === 1, 'after the model is changed, the document is read again')
f = fakeDb({ role: 'ops' }); f.db.keys.push({ slot: 'main', ...(await seal('svc-secret', GOOD)) })
r = await call(f, pdfText, async () => answer(piAnswer))
ok(r.status === 200 && r.calls.length === 1, 'before 1zh-upgrade.sql (no cache table) reading works as before')

// A setting saved with Opus (before it was taken off the page) reads with Sonnet
f = fakeDb({ model: 'claude-opus-5-5' })
await call(f, { action: 'save_key', slot: 'main', key: GOOD }, async () => answer({}))
r = await call(f, { action: 'read', task: 'kb_rates', file_name: 'r.csv', text: 'age,rate' }, async () => answer({ per_sum_assured: 1000, frequency: 'annual', rates: [], notes: [] }))
ok(r.status === 200 && r.calls.length > 0 && r.calls.every((c) => c.p.model === 'claude-sonnet-5-5'), 'a saved Opus setting is read with Sonnet')

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
