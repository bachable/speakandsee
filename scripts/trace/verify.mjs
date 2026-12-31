// Independent scalar checks plus a reference for the upstream SIMD exponential.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

const quick = process.argv.includes('--quick')
const name = quick ? 'quick' : 'benchmark'
const report = JSON.parse(readFileSync('.tinyasr/' + name + '.json'))
const { details, rounds } = report
const errors = {}
function near(key, actual, reference, limit) {
  const err = Math.abs(actual - reference)
  assert.ok(
    err <= limit,
    key + ' error ' + err + ' exceeds ' + limit + ' (' + actual + ' vs ' + reference + ')',
  )
  errors[key] = Math.max(err, errors[key] ?? 0)
}
const sum = (xs) => xs.reduce((a, b) => a + b, 0)
const dot = (x, y) => sum(x.map((v, j) => v * y[j]))
const argmax = (x) => x.indexOf(Math.max(...x))
function logSumExp(xs) {
  const max = Math.max(...xs)
  return max + Math.log(sum(xs.map((x) => Math.exp(x - max))))
}

function melCell([frame, band, first, value, ...data]) {
  assert.equal(frame, 48)
  assert.equal(band, 40)
  const power = data.slice(0, 256),
    weights = data.slice(256)
  assert.ok(weights.length && first + weights.length <= power.length)
  const log = (x) => Math.log(Math.max(x, 2 ** -23))
  near('mel', value, log(dot(weights, power.slice(first))), 1e-6)

  // Reconstruct the selected frequency bins with a direct DFT from the original PCM.
  const wav = readFileSync('public/sample.wav')
  const x = Array.from(
    { length: 400 },
    (_, i) => wav.readInt16LE(78 + 2 * (frame * 160 - 120 + i)) / 32768,
  )
  const mean = sum(x) / 400
  const w = x.map(
    (v, i) =>
      (v - mean - 0.97 * (x[Math.max(0, i - 1)] - mean)) *
      (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 399)) ** 0.85,
  )
  const spectrum = weights.map((_, j) => {
    const phase = (2 * Math.PI * (first + j)) / 512
    const re = sum(w.map((v, i) => v * Math.cos(phase * i)))
    const im = sum(w.map((v, i) => v * Math.sin(phase * i)))
    return re * re + im * im
  })
  near('pcmToMel', value, log(dot(weights, spectrum)), 1e-5)
  return { frame, band, value }
}

function projection(row) {
  assert.equal(row.length, 584)
  const [bias, out] = row
  const x = row.slice(2, 194),
    w = row.slice(194, 386),
    sw = row.slice(386, 389)
  const q = row.slice(389, 581),
    sx = row.slice(581)
  const f = Math.fround
  let value = bias
  for (let g = 0; g < 3; g++) {
    const start = g * 64
    const group = x.slice(start, start + 64)
    const max = Math.max(...group.map(Math.abs))
    assert.equal(sx[g], f(max / 127))
    let acc = 0
    for (let i = 0; i < 64; i++) {
      const j = start + i
      const scaled = f(group[i] * (max ? f(127 / max) : 0))
      assert.equal(q[j], Math.trunc(f(scaled + (scaled < 0 ? -0.5 : 0.5))) || 0)
      assert.ok(Number.isInteger(w[j] / 16) && w[j] >= -128 && w[j] <= 112)
      acc += q[j] * w[j]
    }
    value += acc * sx[g] * sw[g]
  }
  near('projection', out, value, 1e-6)
  return out
}

// Mirror the pinned kernels.rs exp4 polynomial and eight SIMD accumulation lanes.
// This explains differences from the separate double-precision Math.exp comparison.
function fastExp(s) {
  const f = Math.fround
  const x = Math.min(126, Math.max(-126, f(s * f(Math.LOG2E))))
  const n = Math.floor(x)
  const frac = f(x - n)
  let poly = f(0.001333355)
  for (const c of [0.009618129, 0.05550411, 0.2402265, 0.6931472, 1])
    poly = f(f(c) + f(poly * frac))
  return f(2 ** n * poly)
}
function fastLogSumExp(xs) {
  const f = Math.fround
  const max = Math.max(...xs)
  let total = 0
  for (const x of xs) total = f(total + fastExp(f(x - max)))
  return f(max + f(Math.log(total)))
}
function simdSoftmax(scores) {
  const f = Math.fround
  const max = Math.max(...scores)
  const lanes = Array(8).fill(0)
  const exps = scores.map((s, i) => {
    const y = fastExp(f(s - max))
    lanes[i % 8] = f(lanes[i % 8] + y)
    return y
  })
  const a = lanes.slice(0, 4).map((v, i) => f(v + lanes[i + 4]))
  const inv = f(1 / f(f(a[0] + a[2]) + f(a[1] + a[3])))
  return exps.map((x) => f(x * inv))
}

function attention(raw, prob, out) {
  assert.equal(raw.length, 5508)
  assert.equal(prob.length, 144)
  const q = raw.slice(0, 32),
    pq = raw.slice(4640, 4644)
  assert.equal(q[0], out)
  const mask = raw.slice(5220, 5364)
  const logits = mask.map((m, i) => {
    assert.equal(m, i < 112 ? 1 : 0)
    const score = m
      ? -1000
      : dot(q, raw.slice(32 + 32 * i, 64 + 32 * i)) + dot(pq, raw.slice(4644 + 4 * i, 4648 + 4 * i))
    near('attentionScore', raw[5364 + i], score, 1e-5)
    return score
  })
  const denom = logSumExp(logits)
  assert.deepEqual(simdSoftmax(raw.slice(5364)), prob)
  prob.forEach((v, i) => {
    near('attentionWeight', v, Math.exp(logits[i] - denom), 1e-5)
    if (mask[i]) assert.ok(v >= 0 && v < 1e-35)
  })
  near('rowSum', sum(prob), 1, 1e-6)
  return { masked: sum(mask), peakKey: argmax(prob), peak: Math.max(...prob) }
}

function unpack(row) {
  const n = row[4]
  assert.equal(n, 1056)
  const ids = row.slice(5, 5 + n)
  assert.equal(ids[0], 0)
  assert.equal(new Set(ids).size, n)
  return {
    ids,
    tokens: row.slice(5 + n, 5 + 2 * n),
    durations: row.slice(5 + 2 * n, 10 + 2 * n),
    kept: row.slice(10 + 2 * n),
  }
}
function greedy(row) {
  const { ids, tokens, durations } = unpack(row)
  const [frame, id, d, logp] = row
  const winner = argmax(tokens)
  assert.notEqual(id, 0)
  assert.equal(id, ids[winner])
  assert.equal(d, argmax(durations))
  near('greedyKernel', logp, Math.fround(tokens[winner] - fastLogSumExp(tokens)), 2e-6)
  near('greedyLogP', logp, tokens[winner] - logSumExp(tokens), 1e-5)
  return { frame, id, d, logp }
}
function beam(row) {
  const { ids, tokens, durations, kept } = unpack(row)
  const t = logSumExp(tokens),
    d = logSumExp(durations)
  // Rank every legal pair independently of the engine's top-token shortcut.
  const pairs = tokens
    .flatMap((v, i) =>
      durations.map((w, j) => ({
        id: ids[i],
        duration: j,
        score: row[3] + (v - t) + (w - d),
      })),
    )
    .filter((p) => p.id || p.duration)
    .sort((a, b) => b.score - a.score)
  const f = Math.fround
  const kernelT = fastLogSumExp(tokens),
    kernelD = fastLogSumExp(durations)
  assert.equal(kept.length, 12)
  for (let j = 0; j < 4; j++) {
    assert.equal(kept[3 * j], pairs[j].id)
    assert.equal(kept[3 * j + 1], pairs[j].duration)
    const lt = f(tokens[ids.indexOf(pairs[j].id)] - kernelT)
    const ld = f(durations[pairs[j].duration] - kernelD)
    near('beamKernel', kept[3 * j + 2], f(f(row[3] + lt) + ld), 3e-6)
    near('beamScore', kept[3 * j + 2], pairs[j].score, 1e-4)
  }
  return { frame: row[0], round: row[1], parent: row[2], kept }
}
function search([a, b, merged, ...history], [keep, ...scores]) {
  assert.equal(history.length % 2, 0)
  assert.ok(history.length > 0)
  assert.deepEqual(history.slice(0, history.length / 2), history.slice(history.length / 2))
  const f = Math.fround
  near('mergeKernel', merged, f(a + f(Math.log(f(1 + fastExp(f(b - a)))))), 1e-6)
  near('merge', merged, logSumExp([a, b]), 1e-4)
  assert.equal(keep, 4)
  assert.ok(scores.length > keep)
  assert.deepEqual(scores.slice(0, keep), [...scores].sort((a, b) => b - a).slice(0, keep))
  return { merged, history: history.slice(0, history.length / 2), before: scores.length, keep }
}
const cell = projection(details[11])
const checks = {
  mel: melCell(details[10]),
  projection: cell,
  attention: attention(details[12], details[13], cell),
  greedy: greedy(details[14]),
  beam: beam(details[15]),
  search: search(details[16], details[17]),
  errors,
}
console.log(checks)

function median(xs) {
  const values = [...xs].sort((a, b) => a - b)
  return (values[Math.floor(values.length / 2)] + values[Math.floor((values.length - 1) / 2)]) / 2
}
const timings = {}
if (!quick) {
  assert.equal(rounds.length, 8)
  for (const mode of ['rebuilt', 'off', 'live', 'detail']) {
    const ms = rounds.map((row) => row[mode].wall)
    const delta = rounds.map((row) => 100 * (row[mode].wall / row.rebuilt.wall - 1))
    timings[mode] = {
      ms,
      medianMs: median(ms),
      medianPairedPercent: median(delta),
      minPairedPercent: Math.min(...delta),
      maxPairedPercent: Math.max(...delta),
      realtime: 16000 / median(ms),
      bytes: report.warm[mode].bytes,
      peak: report.warm[mode].peak,
      maxMemory: Math.max(...rounds.map((row) => row[mode].memory)),
    }
  }
  console.table(timings)
}
for (const [url, path] of [
  ['/stock', 'public/engine/tinyasr.wasm'],
  ['/model.gz', 'public/engine/en-ru-uk.tzf.gz'],
  ['/vad.gz', 'public/engine/silero_vad.onnx.gz'],
  ['/traced', '.tinyasr/traced.wasm'],
  ['/rebuilt', '.tinyasr/rebuilt.wasm'],
  ['/worker.js', 'scripts/trace/worker.js'],
  ['/sample.wav', 'public/sample.wav'],
]) {
  assert.equal(
    report.hashes[url],
    createHash('sha256').update(readFileSync(path)).digest('hex'),
    'Stale report for ' + url,
  )
}
const { browser, cpu, hashes, clock, edgeClock, edgeEvents, events, summaryCounts, paced } = report
const words = events.filter((e) => e.type === 'commit').flatMap((e) => e.words)
assert.ok(words.some((w) => w.text === 'Stockholm'))
const pacedSummary = {}
for (const [key, run] of Object.entries(paced ?? {})) {
  const { words: committed, ...metrics } = run
  pacedSummary[key] = {
    ...metrics,
    identicalCommits: JSON.stringify(committed) === JSON.stringify(words),
  }
}
const summary = {
  browser,
  cpu,
  hashes,
  clock,
  edgeClock,
  edgeEvents,
  events: events.length,
  words: words.length,
  summaryCounts,
  checks,
  timings,
  paced: pacedSummary,
}
writeFileSync('.tinyasr/' + name + '-summary.json', JSON.stringify(summary, null, 2) + '\n')
console.log('Verified', summary.events, 'events and', summary.words, 'committed words')
