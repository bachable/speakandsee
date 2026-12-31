import { fastLogSumExp, simdSoftmax } from '../src/explorer/kernels.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import {
  quantizedDot,
  attention,
  fourier,
  history,
  joiner,
  lineage,
  logSumExp,
  parseSlice,
  projection,
  spectrum,
  sum,
} from '../src/explorer/numerics.ts'
import type { Recording } from '../src/explorer/trace.ts'

const file = (name: string) => readFileSync('public/explorer/' + name)
const trace: Recording = JSON.parse(file('english.json').toString())
const wav = readFileSync('public/sample.wav')
const audio = { ...trace, pcm: new Int16Array(wav.buffer, wav.byteOffset + 78, 256000) }
const floats = (b: Buffer) => new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4)
const mel = floats(file('mel.f32')),
  weights = floats(file('attention.f32'))
function slice(name: string) {
  const b = gunzipSync(file('details/' + name + '.bin'))
  assert(b.length <= 1024 * 1024)
  assert.equal(b.length, trace.shards[name].bytes)
  assert.equal(createHash('sha256').update(b).digest('hex'), trace.shards[name].hash)
  return parseSlice(floats(b))
}
function close(a: number, b: number, tolerance = 1e-5) {
  assert.ok(Math.abs(a - b) <= tolerance, a + ' vs ' + b)
}

test('PCM, mirror, finish padding, DFT and filter bank agree with streaming values', () => {
  for (const frame of [0, 48, 240, 1599]) {
    const data = slice('chunk' + Math.floor(frame / 32))
    assert.equal(data.kind, 'chunk')
    for (let band = 0; band < 80; band++) {
      const cell = spectrum(audio, data, frame, band)
      close(cell.log, mel[frame * 80 + band], 2e-6)
      for (let j = cell.first; j < cell.first + cell.weights.length; j++) {
        const power = fourier(cell.windowed, j).power
        close(power, cell.power[j], 1e-5 * Math.max(1, power))
      }
      if (!frame) assert.equal(cell.windowed[0].index, 119)
      if (frame === 1599) assert(cell.windowed.slice(-120).every((w) => !w.pcm))
    }
  }
})

test('every projected query, masked score, attention weight and weighted value', () => {
  for (let chunk = 0; chunk < trace.chunks.length; chunk++) {
    const data = slice('chunk' + chunk)
    assert.equal(data.kind, 'chunk')
    for (let query = 0; query < 16; query++) {
      for (let c = 0; c < 32; c++) {
        const p = projection(trace, data, query, c)
        close(p.value, p.out)
        if (!c)
          for (let g = 0; g < 3; g++) {
            const max = Math.max(...p.x.subarray(64 * g, 64 * g + 64).map(Math.abs))
            assert.equal(p.groups[g].sx, Math.fround(max / 127))
            for (let i = 64 * g; i < 64 * g + 64; i++) {
              const scaled = Math.fround(p.x[i] * Math.fround(127 / max))
              assert.equal(
                Math.trunc(Math.fround(scaled + Math.sign(scaled) * 0.5)) || 0,
                p.codes[i],
              )
            }
          }
      }
      const offset = (chunk * 16 + query) * 144
      const w = weights.subarray(offset, offset + 144)
      assert.deepEqual(simdSoftmax([...data.queries[query].slice(36)]), [...w])
      for (let key = 0; key < 144; key++) {
        const a = attention(data, w, query, key, key % data.values[0])
        assert.equal(a.masked, key < 128 - 16 * chunk)
        close(a.score, a.masked ? -1000 : a.content + a.position, 2e-5)
        close(a.theoretical, w[key], 5e-5)
        if (key < data.values[0]) close(a.weighted, a.out)
      }
    }
  }
})

test('all greedy decisions match two joiner outputs and streaming emissions', () => {
  const actual: number[][] = []
  let next = 0
  for (const [chunk, c] of trace.chunks.entries()) {
    const data = slice('chunk' + chunk)
    assert.equal(data.kind, 'chunk')
    const emitted: number[][] = []
    for (const row of data.greedy) {
      const [frame, id, jump] = row
      assert.equal(frame, next)
      const { logits, durations, tokenZ } = joiner(row)
      const top = logits.indexOf(Math.max(...logits))
      assert.equal(trace.ids[top], id)
      assert.equal(jump, durations.indexOf(Math.max(...durations.slice(id ? 0 : 1)), id ? 0 : 1))
      next = frame + jump
      actual.push([frame, id, jump])
      if (id) emitted.push([id, frame, logits[top] - tokenZ])
    }
    assert.equal(emitted.length, c.tokens.length)
    c.tokens.forEach(([id, frame, logp], i) => {
      assert.deepEqual(emitted[i].slice(0, 2), [id, frame])
      close(emitted[i][2], logp, 0.0001)
    })
  }
  assert.deepEqual(
    actual.find((r) => r[1]),
    [12, 60, 4],
  )
})

test('all encoder stacks, beam parents, scores, merge IDs, prunes and winning paths', () => {
  for (const [index, pass] of trace.passes.entries()) {
    const data = slice('pass' + index)
    assert.equal(data.kind, 'pass')
    assert.equal(data.stacks.length, 6)
    assert.equal(data.front.length, 5)
    let layer = 0
    for (const [rows, , ds, count] of data.stacks) {
      for (let i = 0; i < 11 * count; i++)
        assert.equal(data.layers[layer++].length, Math.ceil(rows / ds))
    }
    const last = data.outputs[5]
    const winner = data.finals[0]
    assert.deepEqual(
      history(data, winner),
      pass.tokens.map((t) => t.id),
    )
    const ids = lineage(data, winner).filter((i) => data.edges[i - 1][3])
    assert.equal(data.parents.length, ids.length)
    pass.tokens.forEach((t, i) => {
      const row = data.parents[i],
        j = joiner(row),
        e = data.edges[ids[i] - 1]
      close(
        t.channels[0],
        last[2 * t.frame] * data.down[0] +
          last[Math.min(last.length - 1, 2 * t.frame + 1)] * data.down[1],
      )
      assert.deepEqual(
        [e[1], e[3], e[4], e[5], e[6]],
        [t.frame, t.id, t.jump, t.logp, t.durationLogp],
      )
      close(e[7], row[0] + t.logp + t.durationLogp)
      for (let c = 0; c < 8; c++) close(j.joint[c], Math.tanh(j.audio[c] + j.decoder[c]), 5e-5)
      // Rank the 5,279 legal pairs without using the engine's top-token shortcut.
      // Compare scores because multiple pairs can tie at float32 precision.
      const f = Math.fround
      const tokenZ = fastLogSumExp([...j.logits])
      const durationZ = fastLogSumExp([...j.durations])
      const top: number[] = []
      for (let k = 0; k < j.logits.length; k++) {
        const partial = f(row[0] + f(j.logits[k] - tokenZ))
        for (let d = trace.ids[k] === 0 ? 1 : 0; d < j.durations.length; d++) {
          const score = f(partial + f(j.durations[d] - durationZ))
          if (top.length === 4 && score <= top[3]) continue
          top.push(score)
          top.sort((a, b) => b - a)
          if (top.length > 4) top.pop()
        }
      }
      t.choices.forEach((choice, k) => close(choice[2], top[k], 1e-5))
      for (const [token, d, score] of t.choices)
        close(
          score,
          row[0] + j.logits[trace.ids.indexOf(token)] - j.tokenZ + j.durations[d] - j.durationZ,
          0.0001,
        )
    })
    const destination = (edge: number) => {
      const [, frame, round, , jump] = data.edges[edge - 1]
      return Math.min(pass.rows, frame + (jump === 0 && round === 5 ? 1 : jump))
    }
    const scores = [0, ...data.edges.map((r) => r[7])]
    for (const [a, b, x, y, result] of data.merges) {
      assert.equal(destination(a), destination(b))
      assert.deepEqual(history(data, a), history(data, b))
      assert.equal(scores[a], x)
      assert.equal(scores[b], y)
      close(result, logSumExp([x, y]), 0.0001)
      scores[a] = result
    }
    for (const [i, [parent, , , id, jump, lt, ld, score]] of data.edges.entries()) {
      assert(id || jump)
      if (parent) assert.equal(destination(parent), data.edges[i][1])
      assert.equal(Math.fround(Math.fround(scores[parent] + lt) + ld), score)
      assert.equal(parent, data.edges[i - (i % 4)][0])
    }
    for (const row of data.prunes) {
      const [, , keep, ...pairs] = row
      const values = pairs.filter((_, i) => i % 2)
      assert.deepEqual(values.slice(0, keep), [...values].sort((a, b) => b - a).slice(0, keep))
      values.forEach((value, i) => assert.equal(value, scores[pairs[2 * i]]))
    }
    assert.equal(scores[winner], pass.score)
    assert.equal(Math.max(...data.finals.filter((_, i) => i > 0 && i % 2 === 0)), pass.score)
  }
})

test('speech hysteresis, turn pooling, sigmoid, public rounding and pause outcomes', () => {
  trace.vad.forEach(([p, on, enter, leave], i) =>
    assert.equal(!!on, p > (trace.vad[i - 1]?.[1] ? leave : enter)),
  )
  assert.equal(trace.checks.length, 8)
  const events = trace.events.filter((e) => e.type === 'eou')
  trace.checks.forEach((c, i) => {
    close(quantizedDot(trace.classifier, new Float32Array(c.hidden)).value, c.logit)
    close(sum(c.exps), c.denominator, 1e-5)
    close(sum(c.exps.map((v, k) => (v / c.denominator) * c.values[k])), c.pooled)
    close(1 / (1 + Math.exp(-c.logit)), c.p, 0.00005)
    assert.equal(events[i].at, c.at)
    close(events[i].p, c.p, 0.00051)
    assert.equal(c.p > 0.5, c.action === 'end')
    if (c.action === 'end')
      assert(trace.events.some((e) => e.type === 'commit' && e.at === c.resolved))
    if (c.action === 'recheck') assert.equal(c.resolved, trace.checks[i + 1].at)
  })
})
