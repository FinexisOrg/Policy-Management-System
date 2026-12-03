// The browser side of the AI helper, shared by every file reader that uses it: the PI comparison (piAi.ts) and the
// Knowledge Bank's Product Summary reader (kbAi.ts). One worker and one model (aiConfig.ts) for all of them, so a
// model change applies everywhere. Each reader writes its own prompt and checks its own answers against the
// document's text; only answers that pass are used.
import { MAX_CHARS, MAX_CHARS_CPU, READ_OUT_TOKENS, aiGroups, buildMessages, checkAnswer, parseAnswer, readOutMessages, readOutPage, type AiFill } from './piAi'
import type { ChatMsg } from './aiRun'
import { AI_NO_MEMORY, AI_STOPPED } from './aiConfig'
import type { Page } from './piExtract'

type Reply = { id: number; loading?: number; starting?: string; why?: string; gpuFailed?: string; thinking?: boolean; tokens?: number; device?: string; model?: string; text?: string; error?: string }
/** `tokens`: pieces of the answer written so far. `device`: 'webgpu' (graphics chip) or 'wasm' (processor), with `why`
 *  the processor is used. 'retry': the graphics chip was slow or gave an error, so it is given one more go with more
 *  time. 'switch': it failed again, the processor takes over (`remembered`: and this browser skips the chip for a while). */
export type AiProgress = (p: { stage: 'download' | 'read' | 'retry' | 'switch'; pct?: number; device?: string; why?: string; model?: string; tokens?: number; remembered?: boolean }) => void
type Force = { device?: string; givenUp?: boolean; dtype?: string; model?: string; hangGpu?: boolean; failGpu?: boolean; stallMs?: number; pictures?: boolean; picturePages?: number; cpuChars?: number[] }
/** Tests (check-ai-browser.cjs, the e2e) can pick the device and model file through globalThis.__AI_FORCE. */
const testForce = (): Force => (globalThis as { __AI_FORCE?: Force }).__AI_FORCE ?? {}

// A graphics chip that never answers (Kumar's laptops, 26 Nov 2026: "AI helper working…" for 10 minutes with nothing).
// The browser offers the chip, the model loads on it, and then no piece of the answer ever comes. So a run on a
// graphics chip is watched: when it gives no sign of life for a while (or gives an error), it is started afresh on the
// chip ONCE with three times the time, and only if that fails too does the same question go to the processor (slower,
// but it finishes).
// Kumar, 3 Dec 2026: "it was working for a while but then now its back to the processor". Before, ONE slow step on his
// Intel Iris Xe (built-in graphics share the computer's memory and slow down when it is busy, and a laptop that sleeps
// mid-run looked like a chip that stopped) put this browser on the processor for 30 days. Now a single bad run never
// does: the chip is skipped for a while only after it failed in two separate runs in a row, for 3 days, and any good run
// on the chip clears the count.
/** No sign of life for this long while the graphics chip starts the model or writes the first piece of the answer
 *  (twice as long with page pictures, which take longer to start)... */
const GPU_START_MS = 120_000
/** ...or between two pieces of the answer. */
const GPU_PIECE_MS = 45_000
/** On the second go on the chip, this many times longer. */
const RETRY_PATIENCE = 3
/** Failed runs on the chip in a row (each after its second go) before this browser skips it, and for how long. */
const STRIKES_TO_SKIP = 2
const SKIP_DAYS = 3
const GPU_KEY = 'pws-ai-gpu'
/** The old 30-day flag (until 3 Dec 2026): dropped, so a chip given up on by one slow step is tried again. */
const OLD_KEY = 'pws-ai-no-gpu'
type GpuLog = { strikes: number; at: number; why: string }
function readLog(): GpuLog {
  try {
    localStorage.removeItem(OLD_KEY)
    const v = JSON.parse(localStorage.getItem(GPU_KEY) ?? 'null')
    if (v && typeof v.strikes === 'number') return { strikes: v.strikes, at: Number(v.at) || 0, why: String(v.why ?? '') }
  } catch { /* private window or bad value */ }
  return { strikes: 0, at: 0, why: '' }
}
function writeLog(l: GpuLog | null) {
  try { if (l) localStorage.setItem(GPU_KEY, JSON.stringify(l)); else localStorage.removeItem(GPU_KEY) } catch { /* remembered for this page only */ }
}
/** Why this page uses the processor after the chip failed twice in it (null: the chip is still tried). */
let pageNoGpu: string | null = null
/** Second goes on the chip used in this page since its last good answer (one at most). */
let gpuRetries = 0
let patience = 1
/** While the chip has its second go, the progress lines say so (the 'retry' line itself is replaced at once). */
let retryNote = ''
/** Until when this browser skips the graphics chip (0: it doesn't). */
function skipUntil(): number {
  const l = readLog()
  if (l.strikes < STRIKES_TO_SKIP) return 0
  const until = l.at + SKIP_DAYS * 86_400_000
  return until > Date.now() ? until : 0
}
function gpuGivenUp(): boolean { return !!pageNoGpu || skipUntil() > 0 }
/** Why the processor is used though the chip may be there; '' when nothing was given up on. */
function givenUpWhy(): string {
  if (pageNoGpu) return pageNoGpu
  const until = skipUntil()
  if (!until) return ''
  const day = new Date(until).toLocaleDateString('en-SG', { day: 'numeric', month: 'short' })
  return `the graphics chip failed in two runs in a row (${readLog().why}), so it is skipped until ${day}`
}
/** Where the AI helper runs now, for the screen: a chip given up on (and until when), so a button can try it again. */
export function gpuStatus(): { givenUp: boolean; why: string } { return { givenUp: gpuGivenUp(), why: givenUpWhy() } }
/** Forgets that the graphics chip failed: the next run tries it again. */
export function tryGpuAgain() {
  pageNoGpu = null; gpuRetries = 0; patience = 1; retryNote = ''
  writeLog(null)
  worker?.terminate(); worker = null
}
/** What the worker is told: the tests' choices, and the processor once the graphics chip was given up on. */
const forceNow = (): Force => { const f = testForce(); return gpuGivenUp() && !f.device ? { ...f, device: 'wasm', givenUp: true } : f }
/** Why the processor is used, as the worker said it ('no-webgpu', 'no-f16', 'chip-load-failed', 'test'), in words. */
const cpuWhy = (why?: string) => why === 'no-webgpu' ? 'this browser offers no graphics chip to web pages'
  : why === 'no-f16' ? 'the graphics chip lacks the 16-bit maths the model needs'
    : why === 'test' ? 'chosen by a test'
      : why === 'given-up' ? givenUpWhy() || 'the graphics chip failed'
        : why ?? ''

interface Waiting {
  progress?: AiProgress; done: (r: Reply) => void
  /** What was asked, to ask again on the chip or on the processor. */
  ask: { messages: ChatMsg[]; images: Blob[]; maxTokens?: number }
  device?: string; why?: string; beat: number; tokens: number; watched: boolean
}
let worker: Worker | null = null
let nextId = 0
const waiting = new Map<number, Waiting>()
let watchdog: ReturnType<typeof setInterval> | undefined
let lastTick = Date.now()

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./aiWorker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<Reply>) => {
      const w = waiting.get(e.data.id)
      if (!w) return
      w.beat = Date.now()
      if (e.data.starting) { w.device = e.data.starting; w.why = e.data.starting === 'webgpu' ? retryNote : cpuWhy(e.data.why); w.watched = false; return }
      // The chip could not load or run the model: the same as a chip that stopped answering.
      if (e.data.gpuFailed !== undefined) { gpuTrouble(`the graphics chip gave an error: ${e.data.gpuFailed.slice(0, 120)}`); return }
      // While files download, a slow network is not the chip's fault: watched once they are all here.
      if (e.data.loading !== undefined) { w.watched = e.data.loading >= 0.999; w.progress?.({ stage: 'download', pct: e.data.loading }); return }
      if (e.data.thinking) { w.device = e.data.device; w.watched = true; w.progress?.({ stage: 'read', device: e.data.device, why: w.why, model: e.data.model }); return }
      if (e.data.tokens !== undefined) { w.tokens = e.data.tokens; w.progress?.({ stage: 'read', device: w.device, why: w.why, tokens: e.data.tokens }); return }
      waiting.delete(e.data.id)
      // A good answer from the chip: its earlier failures are forgotten.
      if (!e.data.error && w.device === 'webgpu' && !testForce().device) { gpuRetries = 0; retryNote = ''; if (readLog().strikes) writeLog(null) }
      w.done(e.data)
    }
    worker.onerror = (e) => {
      for (const w of waiting.values()) w.done({ id: -1, error: e.message || 'the AI helper stopped' })
      waiting.clear()
      worker?.terminate(); worker = null
    }
    watchdog ??= setInterval(watch, 1000)
  }
  return worker
}

/** Watches graphics chip runs for signs of life. */
function watch() {
  const now = Date.now()
  // This page was paused (the laptop slept, or the browser held back a tab in the background): the time it was away is
  // not the chip's fault, so the clocks move on by it.
  const away = now - lastTick - 1000
  lastTick = now
  if (away > 4000) { for (const w of waiting.values()) w.beat += away; return }
  if (!waiting.size) return
  const f = testForce()
  if (f.device) return   // a test chose the device: no switching
  const stuck = [...waiting.values()].some((w) => {
    if (w.device !== 'webgpu' || !w.watched) return false
    const limit = f.stallMs ?? (w.tokens ? GPU_PIECE_MS : GPU_START_MS * (w.ask.images.length ? 2 : 1)) * patience
    return now - w.beat > limit
  })
  if (stuck) gpuTrouble(w0Tokens() ? 'the graphics chip stopped answering part-way' : 'the graphics chip did not start answering')
}
const w0Tokens = () => [...waiting.values()].some((w) => w.tokens > 0)

/** The graphics chip stopped answering or gave an error: one more go on it with more time, then the processor. */
function gpuTrouble(why: string) {
  worker?.terminate(); worker = null
  const now = Date.now()
  let stage: 'retry' | 'switch' = 'retry'
  let remembered = false
  if (gpuRetries < 1) { gpuRetries++; patience = RETRY_PATIENCE; retryNote = `second go with more time, after ${why}` } else {
    stage = 'switch'
    retryNote = ''
    pageNoGpu = why
    const l = readLog()
    const strikes = l.strikes + 1
    writeLog({ strikes, at: now, why })
    remembered = strikes >= STRIKES_TO_SKIP
  }
  for (const [id, w] of waiting) {
    w.device = stage === 'retry' ? 'webgpu' : 'wasm'; w.beat = now; w.tokens = 0; w.watched = false
    w.progress?.({ stage, why, remembered })
    getWorker().postMessage({ id, ...w.ask, force: forceNow() })
  }
}

/** Sends chat messages to the shared model and resolves with its raw answer text (check it before use!). */
export function runAi(messages: ChatMsg[], progress?: AiProgress, maxTokens?: number, images: Blob[] = []): Promise<string> {
  const id = ++nextId
  return new Promise((resolve, reject) => {
    waiting.set(id, { progress, done: (r) => (r.error ? reject(new Error(r.error)) : resolve(r.text ?? '')), ask: { messages, images, maxTokens }, beat: Date.now(), tokens: 0, watched: false })
    getWorker().postMessage({ id, messages, images, maxTokens, force: forceNow() })
  })
}

/** Which of MAX_CHARS_CPU's sizes the PI text is cut to; -1 = not decided (the full size on a graphics chip). */
let cpuStep = -1
export const isOutOfMemory = (e: unknown) => /bad_alloc|out of memory|memory access out of bounds|Array buffer allocation failed/i.test((e as Error)?.message ?? '')

/** Asks the AI about `keys` (blank cells) of one PI; `known` holds the cells already filled, for cross-checks. Resolves with the values that passed the checks. */
export async function askAi(pages: Page[], keys: string[], known: Record<string, string>, progress?: AiProgress): Promise<AiFill> {
  const out: AiFill = { found: {}, dropped: [] }
  // One question per group (the plan's numbers, then the rest), each checked with what is known so far.
  for (const group of aiGroups(keys)) {
    let text = ''
    for (;;) {
      // Less of the PI's text on the processor: its engine has little memory (piAi.ts MAX_CHARS_CPU).
      const sizes = testForce().cpuChars ?? MAX_CHARS_CPU
      const full = cpuStep < 0 && await aiOnGraphics()
      if (!full && cpuStep < 0) cpuStep = 0
      try { text = await runAi(buildMessages(pages, group, full ? MAX_CHARS : sizes[cpuStep]), progress); break } catch (e) {
        // Out of memory: the engine is started afresh and asked again with less text, down to the least.
        if (!isOutOfMemory(e)) throw e
        if (cpuStep + 1 >= sizes.length) throw new Error(AI_NO_MEMORY)
        cpuStep++
        worker?.terminate(); worker = null
      }
    }
    const res = checkAnswer(parseAnswer(text), pages, group,
      { ...known, ...Object.fromEntries(Object.entries(out.found).map(([k, v]) => [k, v.value])) })
    Object.assign(out.found, res.found)
    out.dropped.push(...res.dropped)
  }
  return out
}

/** The model's read-out of one page from its pictures (its top and bottom halves), as PI text (see piAi.ts
 *  readOutPage). Lines read twice where the halves overlap are kept once. */
export async function readOutPicture(images: Blob[], page: number, progress?: AiProgress): Promise<Page> {
  const lines: string[] = []
  for (const image of images) {
    const part = readOutPage(await runAi(readOutMessages(), progress, READ_OUT_TOKENS, [image]), page).lines.map((l) => l.text)
    // The overlap: the first lines of this half that repeat the last lines of the one before.
    let skip = 0
    while (skip < part.length && skip < 6 && lines.slice(-8).includes(part[skip])) skip++
    lines.push(...part.slice(skip))
  }
  return { page, items: [], lines: lines.map((text) => ({ page, text })) }
}

/** True when the AI will run on the graphics chip (WebGPU with 16-bit maths, as the worker checks). Page pictures
 *  are read only then: on a processor one page takes over 10 minutes (measured 26 Nov 2026), which nobody would wait
 *  for. Tests can allow the processor through globalThis.__AI_FORCE.pictures. */
export async function aiOnGraphics(): Promise<boolean> {
  if (testForce().pictures) return true
  if (gpuGivenUp()) return false
  const gpu = (navigator as any).gpu
  const adapter = gpu ? await gpu.requestAdapter().catch(() => null) : null
  return !!adapter?.features?.has?.('shader-f16')
}


/** Frees the model's memory (it is large) when the comparison is left, or stops a run (the Stop button). */
export function releaseAi() {
  worker?.terminate(); worker = null
  // Anything still waiting gets an answer (an error), so no button stays "busy" for ever.
  for (const w of waiting.values()) w.done({ id: -1, error: AI_STOPPED })
  waiting.clear()
}
