import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

// Exercise host misuse without a browser. The demo sends one packet per push.
test('trace drains, overflow signaling, reset and missing selection', () => {
  const wasm = new WebAssembly.Module(readFileSync('.tinyasr/traced.wasm'))
  const api = new WebAssembly.Instance(wasm, { env: { now: () => 0 } }).exports
  const put = (bytes) => {
    const ptr = api.tinyasr_alloc(bytes.length)
    new Uint8Array(api.memory.buffer, ptr, bytes.length).set(bytes)
    return ptr
  }
  const weights = gunzipSync(readFileSync('public/engine/en-ru-uk.tzf.gz'))
  const vad = gunzipSync(readFileSync('public/engine/silero_vad.onnx.gz'))
  const err = api.tinyasr_alloc(512)
  const model = api.tinyasr_load(put(weights), weights.length, put(vad), vad.length, err, 512)
  assert.ok(model)
  const lang = put(Buffer.from('en\0'))
  const silence = put(Buffer.alloc(640 * Float32Array.BYTES_PER_ELEMENT))
  function session(mode, packets, drain = false) {
    // The chosen chunk is beyond the end of every test input.
    api.tinyasr_trace_reset(mode, 999)
    const s = api.tinyasr_session_new(model, lang, api.tinyasr_clock(), 4, 0, err, 512)
    assert.ok(s)
    for (let i = 0; i <= packets; i++) {
      if (i === packets) api.tinyasr_session_finish(s)
      else api.tinyasr_session_push(s, silence, 640)
      if (!drain) continue
      const length = api.tinyasr_trace_len()
      assert.ok(length >= 0)
      const buffer = new Float32Array(api.memory.buffer, api.tinyasr_trace_ptr(), length)
      for (let j = 0; j < length; j += 2 + buffer[j + 1])
        assert.ok(![10, 11, 12, 13].includes(buffer[j]))
      api.tinyasr_trace_clear()
      assert.equal(api.tinyasr_trace_len(), 0)
    }
    api.tinyasr_session_free(s)
  }
  session(1, 220)
  assert.equal(api.tinyasr_trace_len(), -1)
  session(0, 1)
  assert.equal(api.tinyasr_trace_len(), 0)
  session(2, 20, true)
  api.tinyasr_free(model)
})
