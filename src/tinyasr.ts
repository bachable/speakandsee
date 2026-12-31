import { BEAM_WIDTH, PACKET_SAMPLES } from './model.ts'
import type { Language } from './languages'

// The pinned TinyASR src/ffi.rs and web/wasm/src/lib.rs expose wasm32
// pointers. Sizes are bytes except for session_push's float32 sample count.
interface TinyAsrExports {
  memory: WebAssembly.Memory
  tinyasr_alloc(bytes: number): number
  tinyasr_dealloc(ptr: number, bytes: number): void
  tinyasr_clock(): number
  tinyasr_load(
    model: number,
    modelBytes: number,
    vad: number,
    vadBytes: number,
    error: number,
    capacity: number,
  ): number
  tinyasr_session_new(
    model: number,
    language: number,
    clock: number,
    beam: number,
    lowCpu: number,
    error: number,
    capacity: number,
  ): number
  tinyasr_session_push(session: number, pcm: number, samples: number): number
  tinyasr_session_finish(session: number): number
  tinyasr_session_free(session: number): void
}

interface TraceExports {
  tinyasr_trace_vocab(): number
  tinyasr_trace_reset(mode: number, target: number): void
  tinyasr_trace_len(): number
  tinyasr_trace_ptr(): number
  tinyasr_trace_clear(): void
}

const ERROR_BYTES = 512
const LOW_CPU = 0 // use full beam search on intermediate passes as well as finish
const wallClock = () => performance.now() / 1000

// Each worker owns a single model and one reusable PCM allocation until
// termination. Only one session may use the clock and PCM buffer at a time.
export function createTinyAsr(
  wasm: Uint8Array<ArrayBuffer>,
  model: Uint8Array,
  detector: Uint8Array,
  language: Language,
) {
  let now = wallClock
  const exports = new WebAssembly.Instance(new WebAssembly.Module(wasm), {
    env: { now: () => now() },
  }).exports
  const api = exports as unknown as TinyAsrExports
  const decoder = new TextDecoder()
  function readCString(ptr: number) {
    // Allocations and engine calls can grow memory and invalidate old views.
    const bytes = new Uint8Array(api.memory.buffer)
    const end = bytes.indexOf(0, ptr)
    if (!ptr || end < 0) throw Error('Invalid TinyASR string')
    return decoder.decode(bytes.subarray(ptr, end))
  }
  function allocate(bytes: Uint8Array) {
    const ptr = api.tinyasr_alloc(bytes.length)
    new Uint8Array(api.memory.buffer).set(bytes, ptr)
    return ptr
  }
  const error = api.tinyasr_alloc(ERROR_BYTES)
  const weights = allocate(model)
  const vad = allocate(detector)
  const handle = api.tinyasr_load(weights, model.length, vad, detector.length, error, ERROR_BYTES)
  api.tinyasr_dealloc(weights, model.length)
  api.tinyasr_dealloc(vad, detector.length)
  if (!handle) throw Error(readCString(error) || 'Model initialization failed')

  const lang = allocate(new TextEncoder().encode(language + '\0'))
  const pcm = api.tinyasr_alloc(PACKET_SAMPLES * Float32Array.BYTES_PER_ELEMENT)
  let active = false
  function start(clock = wallClock) {
    if (active) throw Error('TinyASR session already active')
    now = clock
    const session = api.tinyasr_session_new(
      handle,
      lang,
      api.tinyasr_clock(),
      BEAM_WIDTH,
      LOW_CPU,
      error,
      ERROR_BYTES,
    )
    if (!session) throw Error(readCString(error) || 'Session initialization failed')
    active = true
    let freed = false
    return {
      push(packet?: Float32Array) {
        if (freed) throw Error('TinyASR session closed')
        if (!packet) return readCString(api.tinyasr_session_finish(session))
        if (packet.length > PACKET_SAMPLES) throw Error('Oversized audio packet')
        new Float32Array(api.memory.buffer, pcm, packet.length).set(packet)
        return readCString(api.tinyasr_session_push(session, pcm, packet.length))
      },
      free() {
        if (freed) return
        api.tinyasr_session_free(session)
        freed = true
        active = false
      },
    }
  }
  const trace = exports.tinyasr_trace_vocab ? (exports as unknown as TraceExports) : undefined
  return { start, trace, memory: api.memory }
}
