// Adapted from the Apache-2.0 TinyASR web demo. One model, one active session.
import { assetCache, languages, type Language } from './languages'
import type { Message, Recognition } from './recognition'
type API = { memory: WebAssembly.Memory } & Record<
  `tinyasr_${string}`,
  (...args: number[]) => number
>
let api: API,
  model = 0,
  session = 0,
  samples = 0,
  compute = 0
const send = (message: Message) => self.postMessage(message)
const memory = () => new Uint8Array(api.memory.buffer)
const decoder = new TextDecoder()
function read(p: number) {
  const bytes = memory()
  return decoder.decode(bytes.subarray(p, bytes.indexOf(0, p)))
}
function allocate(data: Uint8Array) {
  const ptr = api.tinyasr_alloc(data.length)
  memory().set(data, ptr)
  return ptr
}

let levels: number[] = []
let language: Language
const runtimeBytes = 885977 + 1936861 // WASM and compressed Silero detector
let loaded = 0,
  percent = -1
async function get(name: string, refresh = false) {
  const url = '/engine/' + name
  const cache = await assetCache
  const hit = refresh ? undefined : await cache?.match(url).catch(() => undefined)
  const response = hit ?? (await fetch(url))
  if (!response.ok || !response.body) throw Error('Cannot load ' + name)
  const reader = response.body.getReader()
  const parts: Uint8Array<ArrayBuffer>[] = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(value)
    loaded += value.length
    const next = Math.min(
      99,
      Math.floor((loaded * 100) / (runtimeBytes + languages[language].bytes)),
    )
    if (next !== percent) {
      percent = next
      send({ type: 'progress', percent })
    }
  }
  const blob = new Blob(parts)
  const bytes = new Uint8Array(await blob.arrayBuffer())
  // Some static hosts already decompress files with a .gz extension.
  const result =
    bytes[0] === 31 && bytes[1] === 139
      ? new Uint8Array(
          await new Response(
            blob.stream().pipeThrough(new DecompressionStream('gzip')),
          ).arrayBuffer(),
        )
      : bytes
  if (!hit && cache) await cache.put(url, new Response(blob)).catch(() => {})
  return result
}
async function load(refresh: boolean) {
  const assets = ['tinyasr.wasm', languages[language].file, 'silero_vad.onnx.gz']
  const [wasm, asr, vad] = await Promise.all(assets.map((name) => get(name, refresh)))
  const module = new WebAssembly.Module(wasm)
  api = new WebAssembly.Instance(module, { env: { now: () => performance.now() / 1000 } })
    .exports as API
  const a = allocate(asr),
    v = allocate(vad),
    err = api.tinyasr_alloc(512)
  model = api.tinyasr_load(a, asr.length, v, vad.length, err, 512)
  if (!model) throw Error(read(err) || 'Model initialization failed')
  api.tinyasr_dealloc(a, asr.length)
  api.tinyasr_dealloc(v, vad.length)
  api.tinyasr_dealloc(err, 512)
  send({ type: 'ready' })
}
function start() {
  const code = new TextEncoder().encode(language + '\0')
  const lang = allocate(code),
    err = api.tinyasr_alloc(512)
  session = api.tinyasr_session_new(model, lang, api.tinyasr_clock(), 4, 0, err, 512)
  if (!session) throw Error(read(err) || 'Could not start dictation')
  api.tinyasr_dealloc(lang, code.byteLength)
  api.tinyasr_dealloc(err, 512)
  samples = compute = 0
}
function processChunk(chunk?: Float32Array) {
  if (chunk) {
    // Keep one amplitude per 10 ms for the timeline, never the PCM.
    for (let i = 0; i < chunk.length; i += 160) {
      const end = Math.min(i + 160, chunk.length)
      let power = 0
      for (let j = i; j < end; j++) power += chunk[j] * chunk[j]
      levels.push(Math.sqrt(power / (end - i)))
    }
  }
  const t = performance.now()
  let result: number
  if (chunk) {
    const ptr = api.tinyasr_alloc(chunk.byteLength)
    new Float32Array(api.memory.buffer, ptr, chunk.length).set(chunk)
    result = api.tinyasr_session_push(session, ptr, chunk.length)
    api.tinyasr_dealloc(ptr, chunk.byteLength)
    samples += chunk.length
  } else result = api.tinyasr_session_finish(session)
  compute += performance.now() - t
  const events: Recognition[] = JSON.parse(read(result))
  if (!chunk) {
    api.tinyasr_session_free(session)
    session = 0
  }
  if (events.length || !chunk || samples % 3200 === 0) {
    send({ type: 'update', events, seconds: samples / 16000, compute, done: !chunk, levels })
    levels = []
  }
}
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'load') {
      language = data.language
      await load(data.refresh)
    } else if (data === 'start') start()
    else if (session) processChunk(data === 'stop' ? undefined : data)
  } catch (e) {
    send({ type: 'error', message: String(e) })
  }
}
