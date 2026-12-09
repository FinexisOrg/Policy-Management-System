// A PI read by Claude (Admin > Document reader set to Claude), turned into the PI comparison's cells.
// Claude's answer has a value, page and quote per field (supabase/functions/claude-reader); values are tidied into the
// same formats the reader's rules write, and every cell is tagged "Claude".
import { FIELDS, type Found } from './piExtract'
import { plainAmount } from './reader'

export interface ClaudePi {
  fields: Record<string, { value: string; page: number | null; quote: string } | null>
  issue_date: string | null
  discounted: boolean
  notes: string[]
}

const MONEY = new Set(['annual_premium', 'total_premium', 'base_premium', 'tpd_premium', 'ci_premium'])
const WHOLE = new Set(['death_sa', 'tpd_sa', 'ci_sa', 'cash_value', 'policy_term', 'premium_term', 'cover_age'])

/** One field's value in the reader's format ("" for nothing). */
export function tidyValue(key: string, raw: string): string {
  const v = (raw ?? '').trim()
  if (!v || /^(null|none|not stated|unknown)$/i.test(v)) return ''
  if (MONEY.has(key)) return plainAmount(v, 2)
  if (WHOLE.has(key)) return plainAmount(v.replace(/\b(years?|age)\b/gi, ''), 0)
  if (key === 'terminal_illness' || key === 'accidental_death') return /^(na|n\/a|not covered|no)$/i.test(v) ? 'NA' : /^(yes|included|covered)$/i.test(v) ? 'Included' : plainAmount(v, 0)
  if (key === 'gender') return /^f/i.test(v) ? 'Female' : /^m/i.test(v) ? 'Male' : v
  if (key === 'underwriting_class') return /non/i.test(v) ? 'Non-Smoker' : /smok/i.test(v) ? 'Smoker' : v
  if (key === 'currency') return v.toUpperCase().replace(/^S\$$/, 'SGD').replace(/^US\$$/, 'USD')
  if (key === 'date_of_birth') {
    const m = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/)
    return m ? `${m[1].padStart(2, '0')}/${m[2].padStart(2, '0')}/${m[3]}` : ''
  }
  return v
}

/** The comparison column's cells from Claude's answer. */
export function fromClaude(a: ClaudePi) {
  const found: Record<string, Found> = {}
  for (const f of FIELDS) {
    const x = a.fields?.[f.key]
    const value = x ? tidyValue(f.key, x.value) : ''
    if (value) found[f.key] = { value, page: x?.page ?? null, line: x?.quote?.slice(0, 300) || null, claude: true }
  }
  const d = (a.issue_date ?? '').trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/)
  const issueDate = d ? `${d[1].padStart(2, '0')}/${d[2].padStart(2, '0')}/${d[3]}` : ''
  return { found, notes: (a.notes ?? []).slice(0, 5), discounted: !!a.discounted, issueDate }
}

