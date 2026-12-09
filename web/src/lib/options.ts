import { fmtNum, plain } from './num.ts'
// Form categories (same fields as the first design). Term life only for now.
export const PLAN_CATEGORIES = ['All', 'Direct Purchase Insurance (DPI)', 'Non-DPI']
export const PRODUCTS = ['Term life']
export const AGE_BANDS = ['18 to 24', '25 to 29', '30 to 34', '35 to 39', '40 to 44', '45 to 49', '50 to 54', '55 to 59', '60 to 64']
export const GENDERS = ['Male', 'Female']
export const COVERAGE_TERMS = ['5 years or less', '6 to 10 years', '11 to 20 years', '21 to 30 years']
export const SUM_ASSURED_BANDS = ['Up to S$100,000', 'S$100,001 to 250,000', 'S$250,001 to 500,000', 'Above S$500,000']
export const PREMIUM_TYPES = ['Annual', 'Monthly']

export const BOARD_STATUSES = ['submitted', 'assigned', 'in_progress', 'sent_back', 'completed'] as const

/** Introducers see three simple stages: everything that is not sent back or completed counts as In progress. */
export type IntroGroup = 'in_progress' | 'sent_back' | 'completed'
export const INTRO_GROUPS: IntroGroup[] = ['in_progress', 'sent_back', 'completed']
export function introGroup(status: string): IntroGroup | null {
  if (status === 'sent_back') return 'sent_back'
  if (status === 'completed') return 'completed'
  if (status === 'removed') return null
  return 'in_progress'
}

/** Column colour chips, like a kanban board. */
export const COLUMN_COLOR: Record<string, string> = {
  submitted: '#6E7191', assigned: '#3B82C4', in_progress: '#E08A3C', sent_back: '#D64550', completed: '#3BA668',
}

export const STATUS_LABEL: Record<string, string> = {
  submitted: 'Unassigned',
  assigned: 'Assigned',
  in_progress: 'In progress',
  sent_back: 'Sent back',
  completed: 'Completed',
  removed: 'Removed',
}

/** What a status is called for the person looking at it. */
export function statusLabel(status: string, isIntroducer: boolean) {
  if (isIntroducer) { const g = introGroup(status); return g ? STATUS_LABEL[g] : STATUS_LABEL[status] }
  return STATUS_LABEL[status]
}

export const ROLE_LABEL: Record<string, string> = {
  introducer: 'Introducer',
  ops: 'Ops',
  bsd: 'BSD',
  admin: 'Admin',
}

export const EVENT_LABEL: Record<string, string> = {
  submitted: 'Submitted', edited: 'Details edited', products_added: 'Products added from the Product Comparison Matrix', assigned: 'Assigned', reassigned: 'Reassigned',
  started: 'Work started', sent_back: 'Sent back to introducer', resubmitted: 'Resubmitted by introducer',
  completed: 'Completed', removed: 'Removed', status_changed: 'Status changed',
  pi_uploaded: 'PI document uploaded', attachment_added: 'Attachment added', pi_pack_saved: 'PI pack saved (comparison and PIs in one PDF)',
  released: 'Returned to the unassigned pool', reopened: 'Reopened', priority_changed: 'Priority changed',
  appointment_confirmed: 'Appointment confirmed', appointment_tentative: 'Appointment back to tentative',
  documents_received: 'Case documents received', documents_awaiting: 'Case documents marked as awaiting',
}

export function fmtDate(s: string | null | undefined) {
  if (!s) return '—'
  return new Date(s).toLocaleDateString('en-SG', { day: 'numeric', month: 'short', year: 'numeric' })
}

export function fmtDateTime(s: string) {
  return new Date(s).toLocaleString('en-SG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

export function daysSince(s: string | null) {
  if (!s) return 0
  return Math.floor((Date.now() - new Date(s).getTime()) / 86_400_000)
}

export function summary(r: { age_band: string; gender: string; smoker: boolean | null; sum_assured_band: string; coverage_term: string | null; insurer?: string | null; plan_name?: string | null; request_type?: string | null; preferred_date?: string | null }) {
  const plan = [r.insurer, r.plan_name].filter(Boolean).join(' ')
  if (r.request_type === 'case_prep') {
    return `Case preparation · ${plan ? `${plan} · ` : ''}${r.gender}, ${r.age_band} · ${r.sum_assured_band}${r.preferred_date ? ` · ${dobDmy(r.preferred_date)}` : ''}`
  }
  return `${r.request_type === 'quote' ? 'Quote · ' : ''}${plan ? `${plan} · ` : ''}${r.gender}, ${r.age_band}, ${r.smoker ? 'smoker' : 'non-smoker'} · ${r.sum_assured_band} · ${r.coverage_term}`
}

/** Request types (3 Dec 2026): the PI request and the case preparation request. */
export const TYPE_LABEL: Record<string, string> = { pi: 'Policy Illustration', quote: 'Quote', case_prep: 'Case Preparation' }
export const typeLabel = (t: string | null | undefined) => TYPE_LABEL[t || 'pi'] ?? 'Policy Illustration'
/** Where each request type's new-request form lives. */
export const TYPE_PATH: Record<string, string> = { pi: '/requests/new/pi', quote: '/requests/new/quote', case_prep: '/requests/new/case' }
export const APPOINTMENT_LABEL: Record<string, string> = { tentative: 'Tentative', confirmed: 'Confirmed' }
export const DOCUMENTS_LABEL: Record<string, string> = { awaiting: 'Awaiting email submission', received: 'Received' }

/** "48 hours" -> "2 days". */
export function fmtHours(h: number) {
  if (h % 24 === 0) return h === 24 ? '1 day' : `${fmtNum(h / 24)} days`
  return h === 1 ? '1 hour' : `${fmtNum(h)} hours`
}

/** Each request has a due time (set from the deadline in Admin > Settings). Orange: the "due soon" window.
 *  Red: past the due time. Completed and removed requests are never flagged. While a request is sent back
 *  the clock can be paused. */
export type DueLevel = 'ok' | 'soon' | 'late' | 'paused'
export function dueInfo(r: { status: string; due_at: string | null; paused_at?: string | null }, soonHours = 24):
  { level: DueLevel; overdue: boolean; label: string } | null {
  if (!r.due_at || r.status === 'completed' || r.status === 'removed') return null
  if (r.paused_at) return { level: 'paused', overdue: false, label: 'Clock paused' }
  const left = (new Date(r.due_at).getTime() - Date.now()) / 3_600_000
  if (left < 0) {
    const over = Math.floor(-left)
    const label = over >= 24 ? `Overdue by ${fmtNum(Math.floor(over / 24))}d` : `Overdue by ${fmtNum(Math.max(over, 1))}h`
    return { level: 'late', overdue: true, label }
  }
  const label = left >= 24 ? `Due in ${fmtNum(Math.ceil(left / 24))}d` : `Due in ${fmtNum(Math.max(Math.ceil(left), 1))}h`
  return { level: left <= soonHours ? 'soon' : 'ok', overdue: false, label }
}

/** Urgent first, then the earliest due time. Introducers get neither field, so their requests sort oldest first. */
type Sortable = { priority: string | null; due_at: string | null; submitted_at: string }
export function byPriorityThenDue(a: Sortable, b: Sortable) {
  return (a.priority === 'urgent' ? 0 : 1) - (b.priority === 'urgent' ? 0 : 1)
    || (a.due_at ?? a.submitted_at).localeCompare(b.due_at ?? b.submitted_at)
}

/** Server messages use the database's lower-case role name "bsd". Show it as "BSD". */
export function says(msg: string) {
  return msg.replace(/\bbsd\b/gi, 'BSD')
}

/** Age last birthday on the given day (YYYY-MM-DD in, whole years out). */
export function ageOn(dob: string, today = new Date()): number | null {
  const m = dob.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return null
  let a = today.getFullYear() - Number(m[1])
  if (today.getMonth() + 1 < Number(m[2]) || (today.getMonth() + 1 === Number(m[2]) && today.getDate() < Number(m[3]))) a--
  return a
}
export const isoToday = () => { const d = new Date(); return `${plain(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

/** "1990-05-17" -> "17/05/1990" (day first, as on Singapore PIs). */
export const dobDmy = (iso: string) => iso.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3/$2/$1')
