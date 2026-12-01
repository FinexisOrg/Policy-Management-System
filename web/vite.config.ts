import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

// The AI helper's ONNX Runtime (inside @huggingface/transformers) is fetched from the jsDelivr CDN at run time
// (see src/lib/aiWorker.ts): its 27 MB engine file is over Cloudflare Pages' 25 MB file limit, so the copy Vite
// would emit is left out of the build. The OCR's own (smaller) engine file stays.
const dropOversizedAiEngine = (): Plugin => ({
  name: 'drop-oversized-ai-engine',
  generateBundle(_, bundle) {
    for (const [name, file] of Object.entries(bundle)) {
      if (file.type === 'asset' && /ort-wasm-simd-threaded\.asyncify.*\.wasm$/.test(name)) delete bundle[name]
    }
  },
})

// The same cross-origin isolation headers as the live site (public/_headers), so local runs and tests see the
// several-core AI helper and OCR too.
const isolation = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless' }

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), dropOversizedAiEngine()],
  server: { headers: isolation },
  preview: { headers: isolation },
  worker: { format: 'es', plugins: () => [dropOversizedAiEngine()] },
})
