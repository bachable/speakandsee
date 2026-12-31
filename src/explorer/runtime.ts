// The session clock is part of the input. Preserve the exact calls made by
// session_new, each push (including a short last packet), and finish.
export const sampleLimit = 60 * 16000
export const detailLimit = 32 * 1024 * 1024
export const drainLimit = 8 * 1024 * 1024

type API = { memory: WebAssembly.Memory } & Record<
  `tinyasr_${string}`,
  (...args: number[]) => number
>

export type ExplorerLanguage = 'en' | 'vi'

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
  let now = () => performance.now() / 1000
  const api = new WebAssembly.Instance(new WebAssembly.Module(wasm), {
    env: { now: () => now() },
  }).exports as API
  const memory = () => new Uint8Array(api.memory.buffer)
  const put = (bytes: Uint8Array) => {
    const ptr = api.tinyasr_alloc(bytes.length)
    memory().set(bytes, ptr)
    return ptr
  }
  const decoder = new TextDecoder()
  const read = (p: number) => decoder.decode(memory().subarray(p, memory().indexOf(0, p)))
  const err = api.tinyasr_alloc(512)
  const a = put(model),
    v = put(detector)
  const m = api.tinyasr_load(a, model.length, v, detector.length, err, 512)
  if (!m) throw Error(read(err))
  api.tinyasr_dealloc(a, model.length)
  api.tinyasr_dealloc(v, detector.length)
  const lang = put(new TextEncoder().encode(language + '\0'))
  const ptr = api.tinyasr_alloc(640 * 4)
  function start(clock: () => number, mode: number, target = 0) {
    now = clock
    api.tinyasr_trace_reset?.(mode, target)
    const session = api.tinyasr_session_new(m, lang, api.tinyasr_clock(), 4, 0, err, 512)
    if (!session) throw Error(read(err))
    return {
      free: () => api.tinyasr_session_free(session),
      push(packet?: Float32Array) {
        if (packet) new Float32Array(api.memory.buffer, ptr, 640).set(packet)
        const events = read(
          packet
            ? api.tinyasr_session_push(session, ptr, packet.length)
            : api.tinyasr_session_finish(session),
        )
        const n = api.tinyasr_trace_len?.() ?? 0
        if (n < 0 || n * 4 > drainLimit) throw Error('Trace buffer overflow')
        const batch = n
          ? new Float32Array(api.memory.buffer, api.tinyasr_trace_ptr(), n).slice()
          : new Float32Array()
        api.tinyasr_trace_clear?.()
        return { events, batch }
      },
    }
  }
  // The uninstrumented binary is also used as the parity reference in tests.
  const vocab = api.tinyasr_trace_vocab ? vocabulary(model, api.tinyasr_trace_vocab()) : []
  return Object.assign(start, { vocab })
}

export function* records(batch: Float32Array) {
  for (let i = 0; i < batch.length;) {
    const tag = batch[i++],
      n = batch[i++]
    if (!Number.isInteger(n) || n < 0 || n + i > batch.length) throw Error('Bad trace record')
    yield { tag, row: batch.subarray(i, i + n) }
    i += n
  }
}

export type Tape = {
  ticks: number[]
  packets: { pcm?: Float32Array; events: string; clockEnd: number }[]
}

export function* replay(
  start: ReturnType<typeof runtime>,
  tape: Tape,
  until: number,
  mode: number,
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
