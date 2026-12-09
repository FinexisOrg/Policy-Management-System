// Test-only stand-in for the Anthropic API, used by gateway.mjs for the claude-reader function (no key, no network).
// It answers like Claude would with structured output: a fixed reading per kind of document.
const usage = { input_tokens: 25000, output_tokens: 1000 }
const msg = (obj) => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj) }], stop_reason: 'end_turn', usage, model: 'claude-sonnet-5-5' })
// A PI answer comes as plain values plus an evidence list (page and quote per filled field), as the real API returns it.
const ev = []
const f = (value, page = 1, quote = value) => { if (value) ev.push({ page, quote }); return value }
const pi = (fields) => { const evidence = []; let i = 0; for (const [k, v] of Object.entries(fields)) if (v) evidence.push({ field: k, ...ev[i++] }); ev.length = 0; return { fields, evidence } }

export async function fakeClaude(apiKey, params) {
  if (!/^sk-ant-api\d{2}-/.test(apiKey) || apiKey.includes('rejected')) throw Object.assign(new Error('invalid x-api-key'), { status: 401 })
  // The instructions come as one cached text block (or a plain string for the connection test).
  const sys = Array.isArray(params.system) ? params.system.map((b) => b.text ?? '').join('\n') : String(params.system ?? '')
  if (!sys) return msg('OK')   // the connection test
  if (/policy illustration/.test(sys)) {
    return msg({
      ...pi({
        insured_name: f('Mr VIP'), date_of_birth: '', gender: f('Male'), residency: f('Singapore'), underwriting_class: f('Non-Smoker'),
        currency: f('SGD'), cover_age: f('65'), insurer: f('Claude Test Life', 1, 'Claude Test Life Ltd'), policy_name: f('Test Term'),
        policy_term: f('30'), premium_term: f('30'), annual_premium: f('1,234.50', 2, 'Total S$1,234.50'), total_premium: f('37,035.00', 3),
        death_sa: f('S$500,000'), terminal_illness: f('Included'), accidental_death: f('NA'), base_premium: f('1,000.00'),
        tpd_sa: f('500,000'), tpd_premium: f('234.50'), ci_sa: f('NA'), ci_premium: f('NA'), cash_value: f('NA'), campaigns: f('NA'),
      }),
      issue_date: '1/12/2026', discounted: false, notes: [],
    })
  }
  if (/Product Summary/.test(sys)) {
    return msg({
      name: 'Fake Term', insurer: 'Claude Fake Life', plan_type: 'Term life', currencies: ['SGD'], entry_age_min: 18, entry_age_max: 60,
      residency: ['Singapore citizen', 'Singapore PR'], sa_min: 50000, sa_max: 2000000, dpi: false, offshore: false,
      facts: [{ key: 'freelook', value: '14 days', page: 2 }, { key: 'tpd', value: 'Included up to age 65', page: 1 }], notes: [],
    })
  }
  if (/rate sheet/.test(sys)) {
    return msg({ per_sum_assured: 1000, frequency: 'annual', rates: [{ age: 30, gender: 'Male', smoker: false, rate: 1.2, ci_rate: null }, { age: 31, gender: 'Male', smoker: false, rate: 1.3, ci_rate: null }], notes: [] })
  }
  return msg({ name: null, provider: 'Fake Bank', currencies: ['USD'], facts: [], fin_rates: [], notes: [] })
}
