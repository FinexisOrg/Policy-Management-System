// Wording shared by the AI helper's progress lines (PI comparison, Knowledge Bank).
import { plain } from './num'

/** The live part of a progress line: where the model runs (and why the processor, Kumar 3 Dec 2026) and how far the
 *  answer is. */
export function aiHow(p: { device?: string; why?: string; tokens?: number }): string {
  const where = p.device === 'webgpu' ? `, running on the graphics chip${p.why ? ` (${p.why})` : ''}`
    : p.device === 'wasm' ? `, running on the processor${p.why ? ` (${p.why})` : ''}: this can take several minutes` : ''
  return where + (p.tokens ? `, writing its answer (${plain(p.tokens)} ${p.tokens === 1 ? 'piece' : 'pieces'} so far)` : '')
}
/** "1 min 05 s" for the time a run has taken so far. */
export function aiElapsed(secs: number): string {
  const m = Math.floor(secs / 60), s = secs % 60
  return m ? `${plain(m)} min ${String(s).padStart(2, '0')} s` : `${plain(s)} s`
}
/** The line shown when the graphics chip stops answering or gives an error (aiModel.ts): one more go on the chip with
 *  more time ('retry'), then the processor ('switch'; `remembered`: this browser skips the chip for a few days). */
export function aiChipText(p: { stage: string; why?: string; remembered?: boolean }): string {
  const why = p.why ? p.why[0].toUpperCase() + p.why.slice(1) : 'The graphics chip did not answer'
  if (p.stage === 'retry') return `${why}, so the AI helper is starting again on the graphics chip with more time…`
  return `The graphics chip failed again (${p.why ?? 'no answer'}), so the AI helper is starting again on the processor (slower, but it finishes). ` +
    (p.remembered ? 'It also failed in the run before, so this browser will use the processor for the next 3 days…' : 'The graphics chip will be tried again next time…')
}
