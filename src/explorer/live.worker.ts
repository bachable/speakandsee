import { assetCache, languages } from '../languages'
import { drainLimit, records, replay, runtime, sampleLimit, type Tape } from './runtime'

async function bytes(url: string) {
  const cache = await assetCache
  const response = (await cache?.match(url).catch(() => undefined)) ?? (await fetch(url))
  if (!response.ok) throw Error('Cannot load ' + url)
  const blob = await response.blob()
  const data = new Uint8Array(await blob.arrayBuffer())
  if (data[0] !== 31 || data[1] !== 139) return data
  return new Uint8Array(
    await new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer(),
  )
}

// The pinned English TZF3 pack ends with length-prefixed UTF-8 token pieces.
function vocabulary(model: Uint8Array) {
  const view = new DataView(model.buffer)
  let offset = 38231256
  if (view.getUint32(offset, true) !== 3104) throw Error('Unknown vocabulary')
  offset += 4
  const decoder = new TextDecoder()
  const vocab = Array.from({ length: 3104 }, () => {
    const size = view.getUint16(offset, true)
    offset += 2
    const piece = decoder.decode(model.subarray(offset, offset + size))
    offset += size
    return piece
  })
  if (offset !== model.length) throw Error('Bad vocabulary bounds')
  return vocab
}

let start: ReturnType<typeof runtime>
let live: ReturnType<typeof start>
let samples = 0,
  passes = 0,
  summaryBytes = 0
const tape: Tape = { ticks: [], packets: [] }
const through = new Map<string, number>()

async function load() {
  const [wasm, model, detector] = await Promise.all([
    bytes('/explorer/live.wasm'),
    bytes('/engine/' + languages.en.file),
    bytes('/engine/silero_vad.onnx.gz'),
  ])
  start = runtime(wasm, model, detector)
  live = start(() => {
    const t = performance.now() / 1000
    tape.ticks.push(t)
    return t
  }, 3)
  self.postMessage({ type: 'ready', vocab: vocabulary(model) })
}

function push(pcm?: Float32Array) {
  samples += pcm?.length ?? 0
  if (samples > sampleLimit || tape.packets.length > sampleLimit / 640)
    throw Error('Recording limit')
  const { events, batch } = live.push(pcm)
  summaryBytes += batch.byteLength + events.length * 2
  if (summaryBytes > 24 * 1024 * 1024) throw Error('Overview limit')
  for (const { tag, row } of records(batch)) {
    if (tag === 4) through.set('pass' + passes++, tape.packets.length)
    if (tag === 3) through.set('chunk' + row[0], tape.packets.length)
  }
  tape.packets.push({ pcm, events, clockEnd: tape.ticks.length })
  if (!pcm) live.free()
  self.postMessage(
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
  active = replay(start, tape, until, match[1] === 'pass' ? 4 : 5, +match[2])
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
          self.postMessage({ type: 'detail', id, data }, { transfer: [data.buffer] })
          return
        }
        if (value.length) {
          length += value.length
          if (length * 4 > drainLimit) throw Error('Detail limit')
          parts.push(value)
        }
        if (performance.now() >= deadline) {
          timer = setTimeout(advance, 0)
          return
        }
      }
    } catch (e) {
      cancel()
      self.postMessage({ type: 'detail', id, error: String(e) })
    }
  }
  advance()
}
self.onmessage = async ({ data }) => {
  try {
    if (data === 'load') await load()
    else if (data === 'cancel') cancel()
    else if (data.type === 'detail') detail(data.id, data.name)
    else push(data === 'finish' ? undefined : data)
  } catch (e) {
    self.postMessage({ type: 'error', error: String(e) })
  }
}
