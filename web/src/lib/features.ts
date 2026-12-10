import type { RequestType } from './types'

/**
 * Request types switched on in the app (Kumar, 10 Dec 2026: hide Quotes and Case Preparation everywhere for now).
 *
 * This is the ONE switch. Set a type back to `true` and rebuild to bring it back everywhere: the My Requests hub,
 * the New Request pages, Board, Backlog, Home, notifications and the CSV export. Nothing is deleted while a type is
 * hidden: its code, database tables, functions and existing requests all stay as they are; the app just does not
 * show them or offer them.
 */
export const REQUEST_TYPES_ON: Record<RequestType, boolean> = {
  pi: true,
  quote: false,
  case_prep: false,
}

// Test builds only: VITE_REQUEST_TYPES=pi,quote,case_prep (and VITE_REQUEST_JOURNEY=1) turn everything on, so the
// end-to-end walkthrough can still check the hidden types work. Production builds set neither.
const envTypes = import.meta.env.VITE_REQUEST_TYPES as string | undefined
if (envTypes) for (const t of Object.keys(REQUEST_TYPES_ON) as RequestType[]) REQUEST_TYPES_ON[t] = t === 'pi' || envTypes.split(',').includes(t)

/** True when this request type is shown. Old rows with no type are PI requests. */
export const typeOn = (t: string | null | undefined): boolean => REQUEST_TYPES_ON[(t || 'pi') as RequestType] ?? false

/** The request types shown, in their usual order. */
export const TYPES_ON = (['pi', 'quote', 'case_prep'] as RequestType[]).filter((t) => REQUEST_TYPES_ON[t])

/** Drops requests (or drafts) of hidden types from a list. */
export const visibleTypes = <T extends { request_type?: string | null }>(rows: T[]): T[] => rows.filter((r) => typeOn(r.request_type))

/** Notification kinds that only case preparation requests make; left out of the bell and the list while it is hidden. */
export const HIDDEN_NOTICE_KINDS: string[] = REQUEST_TYPES_ON.case_prep ? [] : ['case_completed', 'appointment_confirmed']

/** The "Request Journey" and "Quick Actions" cards on the introducer's My Requests page (hidden 10 Dec 2026, Kumar). */
export const SHOW_REQUEST_JOURNEY = import.meta.env.VITE_REQUEST_JOURNEY === '1'
