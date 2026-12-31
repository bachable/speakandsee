import { Tag, TraceMode, records } from './traceFormat'
import { loadEngine } from '../engineAssets'
import { PACKET_SAMPLES } from '../model'
import {
  drainLimit,
  replay,
  runtime,
  sampleLimit,
  type ExplorerLanguage,
  type Tape,
} from './runtime'

export type LiveRequest =
  | { type: 'load'; language: ExplorerLanguage; refresh: boolean }
  | { type: 'detail'; id: number; name: string }
  | 'cancel'
  | 'finish'
  | Float32Array
export type LiveResponse =
  | { type: 'ready'; vocab: string[] }
  | {
      type: 'update'
      events: string
      batch: Float32Array
      samples: number
      done: boolean
      ticks: number
    }
  | { type: 'detail'; id: number; data?: Float32Array; error?: string }
  | { type: 'error'; error: string }

const send = (message: LiveResponse, options?: StructuredSerializeOptions) =>
  self.postMessage(message, options)
const OVERVIEW_BYTES = 24 * 1024 * 1024
let start: ReturnType<typeof runtime>
let live: ReturnType<typeof start>
let samples = 0,
  passes = 0,
  summaryBytes = 0
const tape: Tape = { ticks: [], packets: [] }
const through = new Map<string, number>()

async function load(language: ExplorerLanguage, refresh: boolean) {
  start = await loadEngine(
    language,
    '/explorer/live.wasm',
    (wasm, model, detector) => {
      const engine = runtime(wasm, model, detector, language)
      if (!engine.vocab.length) throw Error('Missing Explorer instrumentation')
      return engine
    },
    refresh,
  )
  live = start(() => {
    const t = performance.now() / 1000
    tape.ticks.push(t)
    return t
  }, TraceMode.Overview)
  send({ type: 'ready', vocab: start.vocab })
}

function push(pcm?: Float32Array) {
  samples += pcm?.length ?? 0
  if (samples > sampleLimit || tape.packets.length > sampleLimit / PACKET_SAMPLES)
    throw Error('Recording limit')
  const { events, batch } = live.push(pcm)
  summaryBytes += batch.byteLength + events.length * 2
  if (summaryBytes > OVERVIEW_BYTES) throw Error('Overview limit')
  for (const { tag, row } of records(batch)) {
    if (tag === Tag.Pass) through.set('pass' + passes++, tape.packets.length)
    if (tag === Tag.Chunk) through.set('chunk' + row[0], tape.packets.length)
  }
  tape.packets.push({ pcm, events, clockEnd: tape.ticks.length })
  if (!pcm) live.free()
  send(
    { type: 'update', events, batch, samples, done: !pcm, ticks: tape.ticks.length },
    { transfer: [batch.buffer] },
  )
}

// Serialize replays on the same WASM instance. Yield between pushes so a
// scrub, a new pane or cancellation can release a stale session promptly.
let active: Generator<Float32Array> | undefined
let timer: ReturnType<typeof setTimeout>
function cancel() {
  clearTimeout(timer)
  active?.return(undefined)
  active = undefined
}
function detail(id: number, name: string) {
  cancel()
  const until = through.get(name)
  const match = /^(pass|chunk)(\d+)$/.exec(name)
  if (!match || until === undefined) throw Error('Missing trace')
  active = replay(
    start,
    tape,
    until,
    match[1] === 'pass' ? TraceMode.Pass : TraceMode.Chunk,
    +match[2],
  )
  const parts: Float32Array[] = []
  let length = 0
  function advance() {
    const deadline = performance.now() + 16
    try {
      while (active) {
        const { done, value } = active.next()
        if (done) {
          active = undefined
          if (!length) throw Error('Empty replay')
          const data = new Float32Array(length)
          let offset = 0
          for (const part of parts) {
            data.set(part, offset)
            offset += part.length
          }
          send({ type: 'detail', id, data }, { transfer: [data.buffer] })
          return
        }
        if (value.length) {
          length += value.length
          if (length * Float32Array.BYTES_PER_ELEMENT > drainLimit) throw Error('Detail limit')
          parts.push(value)
        }
        if (performance.now() >= deadline) {
          timer = setTimeout(advance, 0)
          return
        }
      }
    } catch (e) {
      cancel()
      send({ type: 'detail', id, error: String(e) })
    }
  }
  advance()
}
self.onmessage = async ({ data }: MessageEvent<LiveRequest>) => {
  try {
    if (data === 'cancel') cancel()
    else if (data === 'finish') push()
    else if (data instanceof Float32Array) push(data)
    else if (data.type === 'load') await load(data.language, data.refresh)
    else detail(data.id, data.name)
  } catch (e) {
    send({ type: 'error', error: String(e) })
  }
}
