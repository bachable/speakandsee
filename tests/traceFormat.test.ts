import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gunzipSync } from 'node:zlib'
import { readFileSync } from 'node:fs'
import { decodeTurnHead, decodeWinningToken, records, Tag } from '../src/explorer/traceFormat.ts'
import { parseSlice } from '../src/explorer/slices.ts'

test('trace reader rejects unknown, truncated and incorrectly sized records', () => {
  for (const data of [
    [99, 1, 1],
    [Tag.Mel],
    [Tag.Mel, 81, 0],
    [Tag.Vad, 2, 0, 1],
    [Tag.Word, -1],
    [Tag.Word, 1.5, 0, 0],
  ]) {
    assert.throws(() => [...records(Float32Array.from(data))], /trace/)
  }
  assert.throws(() => decodeWinningToken(new Float32Array(79)), /winning token/)
  assert.throws(() => decodeTurnHead(new Float32Array([2, 0, 0, 0, 0, 0, 1])), /turn head/)
})

test('winning token separates the four beam choices from the encoder preview', () => {
  const row = Float32Array.from({ length: 80 }, (_, i) => i)
  const token = decodeWinningToken(row)
  assert.deepEqual(token.choices, [
    [4, 5, 6],
    [7, 8, 9],
    [10, 11, 12],
    [13, 14, 15],
  ])
  assert.equal(token.channels.length, 64)
  assert.equal(token.channels[0], 16)
})

test('detail decoding checks the expected model, record kind and beam ancestry', () => {
  const bytes = gunzipSync(readFileSync('public/explorer/details/pass7.bin'))
  const data = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4)
  assert.throws(() => parseSlice(data, 'chunk'), /kind/)
  assert.throws(() => parseSlice(data, 'pass', 'vi'), /model/)
  const pass = parseSlice(data, 'pass', 'en')
  assert.equal(pass.kind, 'pass')
  pass.edges[0][0] = 1
  assert.throws(() => parseSlice(data), /ancestry/)
})
