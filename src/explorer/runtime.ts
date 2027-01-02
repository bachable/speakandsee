import type { TraceMode } from './traceFormat.ts'
import { createTinyAsr } from '../tinyasr.ts'
import { SAMPLE_RATE_HZ } from '../model.ts'
import type { ExplorerLanguage } from './models.ts'
export type { ExplorerLanguage } from './models.ts'
// The session clock is part of the input. Preserve the exact calls made by
// session_new, each push (including a short last packet), and finish.
export const sampleLimit = 60 * SAMPLE_RATE_HZ
export const detailLimit = 32 * 1024 * 1024
export const drainLimit = 8 * 1024 * 1024

// TinyASR supplies the offset after parsing the tensor directory. Both TZF
// versions store the remaining pieces as length-prefixed UTF-8 strings.
function vocabulary(model: Uint8Array, offset: number) {
  const view = new DataView(model.buffer, model.byteOffset, model.byteLength)
  const count = view.getUint32(offset, true)
  if (!count || count > 65536) throw Error('Invalid vocabulary')
  offset += 4
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const pieces = Array.from({ length: count }, () => {
    const size = view.getUint16(offset, true)
    offset += 2
    const piece = decoder.decode(model.subarray(offset, offset + size))
    offset += size
    return piece
  })
  if (offset !== model.length) throw Error('Bad vocabulary bounds')
  return pieces
}

export function runtime(
  wasm: Uint8Array<ArrayBuffer>,
  model: Uint8Array,
  detector: Uint8Array,
  language: ExplorerLanguage = 'en',
) {
  const engine = createTinyAsr(wasm, model, detector, language)
  const { trace, memory } = engine
  function start(clock: () => number, mode: TraceMode, target = 0) {
    trace?.tinyasr_trace_reset(mode, target)
    const session = engine.start(clock)
    return {
      free: session.free,
      push(packet?: Float32Array) {
        const events = session.push(packet)
        const n = trace?.tinyasr_trace_len() ?? 0
        if (n < 0 || n * Float32Array.BYTES_PER_ELEMENT > drainLimit)
          throw Error('Trace buffer overflow')
        const batch =
          n && trace
            ? new Float32Array(memory.buffer, trace.tinyasr_trace_ptr(), n).slice()
            : new Float32Array()
        trace?.tinyasr_trace_clear()
        return { events, batch }
      },
    }
  }
  // The uninstrumented binary is also used as the parity reference in tests.
  const vocab = trace ? vocabulary(model, trace.tinyasr_trace_vocab()) : []
  return Object.assign(start, { vocab })
}

export type Tape = {
  ticks: number[]
  packets: { pcm?: Float32Array; events: string; clockEnd: number }[]
}

export function* replay(
  start: ReturnType<typeof runtime>,
  tape: Tape,
  until: number,
  mode: TraceMode,
  target: number,
) {
  let index = 0
  function clock() {
    if (index >= tape.ticks.length) throw Error('Extra clock call')
    return tape.ticks[index++]
  }
  const session = start(clock, mode, target)
  try {
    for (let i = 0; i <= until; i++) {
      const expected = tape.packets[i]
      const { events, batch } = session.push(expected.pcm)
      if (index !== expected.clockEnd || (!expected.pcm && index !== tape.ticks.length))
        throw Error('Clock mismatch at packet ' + i)
      if (events !== expected.events) throw Error('Event mismatch at packet ' + i)
      yield batch
    }
  } finally {
    session.free()
  }
}

// Byte accounting includes the whole backing store. Cache binary data only,
// so the thousands of typed row views live just as long as their open pane.
export class DetailCache {
  entries = new Map<string, Float32Array>()
  bytes = 0
  get(name: string) {
    const hit = this.entries.get(name)
    if (hit) {
      this.entries.delete(name)
      this.entries.set(name, hit)
    }
    return hit
  }
  put(name: string, data: Float32Array) {
    if (!data.length || data.buffer.byteLength > detailLimit) throw Error('Invalid detail size')
    this.bytes -= this.entries.get(name)?.buffer.byteLength ?? 0
    this.entries.delete(name)
    this.entries.set(name, data)
    this.bytes += data.buffer.byteLength
    while (this.bytes > detailLimit) {
      const first = this.entries.keys().next().value!
      this.bytes -= this.entries.get(first)!.buffer.byteLength
      this.entries.delete(first)
    }
  }
}
