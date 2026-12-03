// Runs the AI helper's model off the main thread (started by aiModel.ts). One model for every reader that uses
// the AI helper (PI comparison, Knowledge Bank documents): a model change in aiConfig.ts applies to all of them. Uses the graphics card through WebGPU
// when the browser has it, else the CPU. The PI text (and any page picture) stays in this browser: only the model and
// engine files are downloaded (Hugging Face and jsDelivr), never uploaded to.
import { AI_MODELS, MAX_NEW_TOKENS } from './aiConfig'
import { generate, loadModel, type ChatMsg, type Loaded } from './aiRun'

type Ask = { id: number; messages: ChatMsg[]; images?: Blob[]; maxTokens?: number; force?: { device?: string; givenUp?: boolean; dtype?: string; model?: string; hangGpu?: boolean; failGpu?: boolean } }

// The processor engine has 4 GB at most (32-bit WebAssembly). Its memory arena grabs ever larger blocks and keeps them,
// which ran a long PI (about 2,000 tokens) out of memory: "std::bad_alloc" (Kumar, 26 Nov 2026). Without the arena
// each piece of memory is given back when done with.
const WASM_SESSION = { enableCpuMemArena: false, enableMemPattern: false }

let gen: Promise<Loaded> | null = null
let device = ''
let label = ''
let RawImage: any = null

let onDevice: (d: string, why?: string) => void = () => {}

async function load(onProgress: (pct: number) => void, force: Ask['force'] = {}, noGpu = false, vision = false): Promise<Loaded> {
  const t = await import('@huggingface/transformers')
  RawImage = t.RawImage
  // ONNX Runtime's engine file (27 MB, over Cloudflare Pages' 25 MB file limit, so this site can't serve it) comes
  // from the jsDelivr CDN, at the exact version transformers.js was built with. It is code only: nothing is sent.
  t.env.allowLocalModels = false
  // On the processor: several cores when the page is cross-origin isolated (public/_headers), up to 4 (most office
  // laptops have 4 real cores); otherwise WebAssembly can only use one.
  ;(t.env.backends.onnx as any).wasm.numThreads = (globalThis as any).crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1
  // Office laptops' built-in graphics (e.g. Intel Iris Xe) have WebGPU with 16-bit maths in Chrome and Edge: fast.
  // Otherwise the processor (see aiConfig.ts).
  const adapter = (navigator as any).gpu ? await (navigator as any).gpu.requestAdapter().catch(() => null) : null
  const f16 = !!adapter?.features?.has?.('shader-f16')
  const gpu = force.device ? force.device === 'webgpu' : !!adapter && f16 && !noGpu
  device = gpu ? 'webgpu' : 'wasm'
  // Why the processor (shown on the screen): aiModel.ts gave up on the chip, a test chose it, or the browser has none.
  onDevice(device, gpu ? undefined : force.givenUp ? 'given-up' : force.device ? 'test' : !adapter ? 'no-webgpu' : !f16 ? 'no-f16' : 'chip-load-failed')
  const m = gpu ? AI_MODELS.gpu : AI_MODELS.small
  label = m.label
  const files = new Map<string, { loaded: number; total: number }>()
  return loadModel(t, force.model ?? m.id, {
    device: gpu ? 'webgpu' : 'wasm', ...(gpu ? {} : { session_options: WASM_SESSION }), dtype: force.dtype ? (force.dtype.startsWith('{') ? JSON.parse(force.dtype) : force.dtype) : m.dtype,
    progress_callback: (e: any) => {
      if (e.status !== 'progress' || !e.total) return
      files.set(e.file, { loaded: e.loaded, total: e.total })
      let a = 0, b = 0
      for (const f of files.values()) { a += f.loaded; b += f.total }
      onProgress(b ? a / b : 0)
    },
  }, vision)
}

self.onmessage = async (e: MessageEvent<Ask>) => {
  const { id, messages, images = [], force, maxTokens } = e.data
  onDevice = (d, why) => self.postMessage({ id, starting: d, why })
  try {
    // Page pictures need the model's picture reader too: the text-only model is swapped for the whole one (one model
    // in memory at a time; the browser keeps the files, so this is quick after the first time).
    const vision = images.length > 0
    if (gen && vision && !(await gen.catch(() => null))?.vision) {
      const old = await gen.catch(() => null)
      gen = null
      await old?.model?.dispose?.()
    }
    // A test's stand-in for a graphics chip that never answers (see aiModel.ts, the watchdog).
    if (force?.hangGpu && force.device !== 'wasm') {
      self.postMessage({ id, starting: 'webgpu' })
      self.postMessage({ id, thinking: true, device: 'webgpu', model: 'test' })
      await new Promise(() => {})
    }
    // A test's stand-in for a graphics chip that gives an error.
    if (force?.failGpu && force.device !== 'wasm') { self.postMessage({ id, starting: 'webgpu' }); throw Object.assign(new Error('test: chip error'), { chip: true }) }
    // The chip could not load or run the model: aiModel.ts decides what next (one more go on the chip, then the
    // processor), so the screen can say which one is used and why. Not a quiet switch here any more (3 Dec 2026).
    const chipFailed = (err: unknown) => {
      const e = err instanceof Error ? err : new Error(String(err))
      if (device === 'webgpu' && !force?.device) (e as { chip?: boolean }).chip = true
      return e
    }
    gen ??= load((pct) => self.postMessage({ id, loading: pct }), force, false, vision)
    let g: Loaded
    try { g = await gen } catch (err) { throw chipFailed(err) }
    self.postMessage({ id, thinking: true, device, model: label })
    const pics = await Promise.all(images.map((b) => RawImage.fromBlob(b)))
    let out: string
    try {
      out = await generate(g, messages, pics, maxTokens ?? MAX_NEW_TOKENS, (n) => self.postMessage({ id, tokens: n }))
    } catch (err) { throw chipFailed(err) }
    self.postMessage({ id, text: out })
  } catch (err) {
    gen = null
    const msg = (err as Error)?.message || String(err)
    self.postMessage((err as { chip?: boolean })?.chip ? { id, gpuFailed: msg } : { id, error: msg })
  }
}
