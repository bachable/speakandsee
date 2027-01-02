import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { indexTrace, selection } from '../src/explorer/trace.ts'
import type { Trace } from '../src/explorer/trace.ts'

function array(file: string) {
  const bytes = readFileSync('public/explorer/' + file + '.f32')
  return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4)
}
const trace: Trace = {
  ...indexTrace(JSON.parse(readFileSync('public/explorer/english.json', 'utf8'))),
  pcm: new Int16Array(0),
  mel: array('mel'),
  attention: array('attention'),
}

test('replay ties the revision and the later commit to their own passes', () => {
  const old = selection(trace, 6, 6, 2, 2.4)
  const revised = selection(trace, 7, 6, 2, 2.72)
  const final = selection(trace, 10, 6, 2, 3.48)
  assert.equal(old.word.text, 'Stockham')
  assert.equal(revised.word.text, 'Stockholm')
  assert.deepEqual(
    revised.word.tokens.map((t) => trace.vocab[t.id]),
    ['▁St', 'ock', 'h', 'ol', 'm'],
  )
  assert.equal(revised.frame, 60)
  assert.equal(revised.token.jump, 2)
  assert.equal(revised.token.choices[2][0], revised.token.id)
  assert.equal(revised.word.start, 1.8)
  assert.equal(final.word.start, 1.84)
  assert.equal(final.turn?.p, 0.909)
  assert.equal(trace.committed.length, 39)
  assert.equal(trace.committed[6], final.word)
  assert.equal(selection(trace, 7, 8, 1, 2.72).frame, undefined, 'padding has no original frame')
  assert.equal(selection(trace, -1, -1, 0, 0).pass, undefined)
})

test('all paths reference retained frames or padding and recorded beam choices', () => {
  assert.equal(trace.passes.length, 46)
  assert.equal(trace.passes.flatMap((p) => p.tokens).length, 726)
  for (const [i, p] of trace.passes.entries()) {
    assert.ok(p.map.every((f, k) => f >= 0 && f < p.at * 25 && (!k || p.map[k - 1] < f)))
    assert.deepEqual(
      trace.words[i].flatMap((w) => w.tokens),
      p.tokens.filter((t) => t.id !== 12),
    )
    for (const t of p.tokens) {
      assert.ok(t.frame < p.rows)
      assert.equal(t.channels.length, 64)
      assert.equal(t.choices.length, 4)
      assert.ok(t.choices.some(([id, jump]) => id === t.id && jump === t.jump))
      assert.ok(t.choices.every(([id]) => trace.vocab[id]))
    }
  }
})

test('streaming arrays match Phase 1 probe coordinates and normalized attention rows', () => {
  assert.equal(trace.vad.length, 500)
  assert.equal(trace.mel[48 * 80 + 40], -6.307107925415039)
  assert.equal(trace.attention.length, 52 * 16 * 144)
  assert.ok(Math.abs(trace.attention[(16 + 8) * 144 + 134] - 0.07819126) < 1e-8)
  for (let i = 0; i < trace.attention.length; i += 144) {
    const row = trace.attention.subarray(i, i + 144)
    assert.ok(Math.abs(row.reduce((a, b) => a + b, 0) - 1) < 1e-6)
  }
})

test('seeking to the end selects the last audible frame, including a partial hop', () => {
  for (const samples of [1, 4480, 17920, 35840, 35841, 71680]) {
    const duration = samples / 16000
    const recording = { ...trace, duration, pcm: new Float32Array(samples) }
    const last = selection(recording, -1, -1, 0, duration, true)
    const expected = Math.floor((samples - 1) / 160)
    assert.equal(last.feature, expected, duration + ' seconds')
    assert.equal(last.chunkIndex, Math.floor(expected / 32))
  }
})
