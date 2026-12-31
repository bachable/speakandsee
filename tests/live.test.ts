import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { runtime, replay, DetailCache, detailLimit, type Tape } from '../src/explorer/runtime.ts'
import { overview } from '../src/explorer/overview.ts'
import { parseSlice } from '../src/explorer/numerics.ts'

test('detail cache evicts by bytes and recency', () => {
  const cache = new DetailCache()
  for (let i = 0; i < 4; i++) cache.put(String(i), new Float32Array(detailLimit / 16))
  cache.get('0')
  cache.put('4', new Float32Array(2))
  assert.equal(cache.get('1'), undefined)
  assert.ok(cache.get('0'))
  assert.ok(cache.bytes <= detailLimit)
})

const read = (file: string) => readFileSync('public/' + file)
const json = JSON.parse(read('explorer/english.json').toString())
const model = gunzipSync(read('engine/en-ru-uk.tzf.gz'))
const vad = gunzipSync(read('engine/silero_vad.onnx.gz'))
const start = runtime(read('explorer/live.wasm'), model, vad)
const stock = runtime(read('engine/tinyasr.wasm'), model, vad)
const pcm = Float32Array.from(
  new Int16Array(read('sample.wav').buffer, 78, 256000),
  (n) => n / 32768,
)

function record(audio: Float32Array, clock: () => number) {
  const tape: Tape = { ticks: [], packets: [] }
  const engine = start(() => {
    const t = clock()
    tape.ticks.push(t)
    return t
  }, 3)
  const data = overview(json.vocab, async () => {
    throw Error()
  })
  data.pcm.set(audio)
  try {
    for (let i = 0; ; i += 640) {
      const packet = i < audio.length ? audio.subarray(i, i + 640) : undefined
      const { batch, events } = engine.push(packet)
      tape.packets.push({ pcm: packet, events, clockEnd: tape.ticks.length })
      const trace = data.append(batch, events, Math.min(i + 640, audio.length), tape.ticks.length)
      if (!packet) return { tape, trace }
    }
  } finally {
    engine.free()
  }
}

test('live overview and targeted replay match stock responses and Phase 3 data', () => {
  const ticks = JSON.parse(readFileSync('scripts/trace/english-clock.json', 'utf8'))
  let index = 0
  const { tape, trace } = record(pcm, () => ticks[index++])
  assert.equal(index, ticks.length)
  assert.deepEqual(trace.events, json.events)
  assert.deepEqual(trace.passes, json.passes)
  assert.deepEqual(
    trace.committed.map((w) => w.text),
    json.events.flatMap((e) => (e.type === 'commit' ? e.words.map((w) => w.text) : [])),
  )
  assert.equal(trace.words[7][6].text, 'Stockholm')
  assert.deepEqual(
    trace.words[7][6].tokens.map((t) => t.id),
    [551, 683, 1000, 252, 1008],
  )
  assert.equal([...replay(stock, tape, 400, 0, 0)].length, 401)
  for (const [name, mode, target, until] of [
    ['chunk1', 5, 1, 20],
    ['pass7', 4, 7, 67],
    ['pass45', 4, 45, 400],
  ] as const) {
    const bytes = Buffer.concat(
      [...replay(start, tape, until, mode, target)].map((a) => Buffer.from(a.buffer)),
    )
    const expected = gunzipSync(read('explorer/details/' + name + '.bin'))
    assert.ok(bytes.equals(expected), name + ' ' + bytes.length + ' vs ' + expected.length)
    assert.ok(parseSlice(new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4)))
  }
  const interrupted = replay(start, tape, 400, 4, 45)
  interrupted.next()
  interrupted.return(undefined)
  tape.packets[1].clockEnd++
  assert.throws(() => [...replay(start, tape, 400, 4, 7)], /Clock mismatch/)
  tape.packets[1].clockEnd--
  tape.packets[0].events = 'bad'
  assert.throws(() => [...replay(start, tape, 400, 5, 0)], /Event mismatch/)
})
test('silence, partial packet and forced streaming fallback', () => {
  const { trace, tape } = record(new Float32Array(797), () => 0)
  assert.equal(trace.duration, 797 / 16000)
  assert.equal(trace.committed.length, 0)
  assert.equal(trace.passes.length, 0)
  assert.ok([...replay(start, tape, 2, 5, 0)].at(-1)!.length)
  let t = 0
  const slow = record(pcm.slice(0, 64157), () => (t += 1))
  assert.ok(slow.trace.mic!.skippedAt)
  assert.ok(slow.trace.mic!.deferred)
  assert.equal([...replay(stock, slow.tape, slow.tape.packets.length - 1, 0, 0)].length, 102)
})
