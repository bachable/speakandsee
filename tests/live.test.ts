import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { runtime, replay, DetailCache, detailLimit, type Tape } from '../src/explorer/runtime.ts'
import { overview } from '../src/explorer/overview.ts'
import { TraceMode } from '../src/explorer/traceFormat.ts'
import { attentionLayout, wordKey, type Recording } from '../src/explorer/trace.ts'
import { simdSoftmax } from '../src/explorer/kernels.ts'
import { attention, projection, sum, joiner, parseSlice } from '../src/explorer/numerics.ts'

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
const json: Recording = JSON.parse(read('explorer/english.json').toString())
const model = gunzipSync(read('engine/en-ru-uk.tzf.gz'))
const vad = gunzipSync(read('engine/silero_vad.onnx.gz'))
const start = runtime(read('explorer/live.wasm'), model, vad)
const stock = runtime(read('engine/tinyasr.wasm'), model, vad)
const pcm = Float32Array.from(
  new Int16Array(read('sample.wav').buffer, 78, 256000),
  (n) => n / 32768,
)

function record(
  audio: Float32Array,
  clock: () => number,
  engineStart = start,
  language: 'en' | 'vi' = 'en',
) {
  const tape: Tape = { ticks: [], packets: [] }
  const engine = engineStart(() => {
    const t = clock()
    tape.ticks.push(t)
    return t
  }, TraceMode.Overview)
  const data = overview(
    engineStart.vocab,
    async () => {
      throw Error()
    },
    language,
  )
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

test('Vietnamese microphone replay matches TinyASR and traces Zapformer windows and full passes', () => {
  const viModel = gunzipSync(read('engine/vi.tzf.gz'))
  const vi = runtime(read('explorer/live.wasm'), viModel, vad, 'vi')
  const reference = runtime(read('engine/tinyasr.wasm'), viModel, vad, 'vi')
  const samples = new Int16Array(read('sample-vi.wav').buffer, 78, 175680)
  const audio = new Float32Array(samples.length + 2 * 16000)
  audio.set(Float32Array.from(samples, (x) => x / 32768))
  const { trace, tape } = record(audio, () => 0, vi, 'vi')
  const { packets } = tape
  assert.equal([...replay(reference, tape, packets.length - 1, 0, 0)].length, packets.length)
  assert.equal(trace.language, 'vi')
  assert.match(trace.committed.map((w) => w.text).join(' '), /Nếu đến thăm vùng Bắc Cực/)
  assert.equal(wordKey('ĐẾN!'.normalize('NFD')), wordKey('đến'))
  assert.notEqual(wordKey('má'), wordKey('ma'))
  assert.equal(trace.checks.length, 0)
  assert.equal(trace.mic!.timeouts[0]?.quiet, 40)
  assert.equal(trace.ids.length, 2080)
  assert.equal(trace.projection.length, 48)
  const detail = (mode: TraceMode, target: number, at: number) => {
    const until = Math.round((at * 16000) / 640) - 1
    return parseSlice(
      Float32Array.from([...replay(vi, tape, until, mode, target)].flatMap((b) => [...b])),
    )
  }
  const close = (x: number, y: number) => assert.ok(Math.abs(x - y) < 0.0001, x + ' vs ' + y)
  for (const [chunk, width] of [
    [0, 20],
    [9, 148],
  ]) {
    const { keys, offset } = attentionLayout(trace, chunk)
    assert.equal(keys, width)
    const slice = detail(TraceMode.Chunk, chunk, trace.chunks[chunk].at)
    assert.equal(slice.kind, 'chunk')
    for (const q of [0, 8, 15]) {
      const weights = trace.attention.subarray(offset + q * keys, offset + (q + 1) * keys)
      const p = projection(trace, slice, q, 47)
      assert.equal(p.x.length, 256)
      close(p.value, p.out)
      close(sum(weights), 1)
      const a = attention(slice, weights, q, keys - 1, 63)
      assert.equal(a.int8, width >= 128)
      assert.equal(a.masked, q < 12)
      assert.equal(a.masked, a.score === -1000)
      close(a.weighted, a.out)
      const peak = attention(slice, weights, q, weights.indexOf(Math.max(...weights)), 0)
      assert.equal(peak.masked, false)
      close(peak.content + peak.position, peak.score)
      const softmax = simdSoftmax([...a.scores])
      weights.forEach((v, i) => assert.equal(v, softmax[i]))
    }
  }
  const pass = trace.passes[5]
  const slice = detail(TraceMode.Pass, 5, pass.at)
  assert.equal(slice.kind, 'pass')
  assert.deepEqual(
    slice.stacks.map((r) => r[3]),
    [3, 4, 12, 4],
  )
  assert.equal(slice.layers.length, 137)
  assert.equal(joiner(slice.parents[0]).logits.length, 2080)
  for (const { frame, channels } of pass.tokens) {
    const scale = slice.down[0] / Math.sqrt(slice.down[2 + frame] / 512 + slice.down[1])
    close(slice.outputs[3][2 * frame] * scale, channels[0])
  }
})
