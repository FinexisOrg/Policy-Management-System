import { useCallback, useEffect, useState } from 'react'
import { supabase } from './supabase'
import type { PiRequest } from './types'
import { visibleTypes } from './features'

/** Supabase answers at most 1,000 rows per call (its "max rows" setting), and says nothing when it stops there.
 *  So any list that can grow past that is read in pages until a page comes back short (2 Dec 2026 benchmark: with
 *  3,000 requests, 400 open ones were silently missing from the board). PAGE must not exceed the project's max rows. */
export const PAGE = 1000

type PageQuery<T> = (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>

/** Reads every row of a query, PAGE rows at a time. The query must have a stable order (for example by date and id),
 *  or rows can be skipped or repeated between pages. */
export async function fetchAll<T>(page: PageQuery<T>): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1)
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
    if (!data || data.length < PAGE) return out
  }
}

/** The board shows completed requests for this many days; older ones are in the Backlog (status Completed or All). */
export const BOARD_COMPLETED_DAYS = 30

/** All requests the signed-in user may see, newest first (request types switched off in lib/features.ts are left out). With `recentCompletedDays`, only open requests and those
 *  completed in that many days are read (removed ones are not on the board either). */
export function useRequests(opts: { recentCompletedDays?: number } = {}) {
  const days = opts.recentCompletedDays
  const [rows, setRows] = useState<PiRequest[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const reload = useCallback(async () => {
    try {
      const since = days === undefined ? '' : new Date(Date.now() - days * 86_400_000).toISOString()
      const data = await fetchAll<PiRequest>((a, b) => {
        let q = supabase.from('request_list').select('*')
        if (since) q = q.or(`status.not.in.(completed,removed),completed_at.gte."${since}"`)
        return q.order('submitted_at', { ascending: false }).order('id').range(a, b)
      })
      setRows(visibleTypes(data))
      setError('')
    } catch (e) {
      setError((e as Error).message)
    }
    setLoading(false)
  }, [days])
  useEffect(() => { reload() }, [reload])
  return { rows, loading, error, reload }
}
