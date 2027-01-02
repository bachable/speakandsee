// Adapted from the Apache-2.0 TinyASR web demo. One model, one active session.
import { loadEngine } from './engineAssets'
import { languages, type Language } from './languages'
import { MEL_HOP_SAMPLES, PACKET_SAMPLES, SAMPLE_RATE_HZ } from './model'
import { createTinyAsr } from './tinyasr'
import type { Message, Recognition } from './recognition'
import assets from './runtimeAssets.json'

type Request =
  { type: 'load'; language: Language; refresh: boolean } | 'start' | 'stop' | Float32Array
type Engine = ReturnType<typeof createTinyAsr>
let engine: Engine
let session: ReturnType<Engine['start']> | undefined
let samples = 0,
  compute = 0
let levels: number[] = []
const send = (message: Message) => self.postMessage(message)
const STATUS_INTERVAL = 5 * PACKET_SAMPLES // update at least every 200 ms

async function load(language: Language, refresh: boolean) {
  const total = assets.wasm.bytes + assets.detector.bytes + languages[language].bytes
  let loaded = 0,
    percent = -1
  function reportProgress(size: number) {
    loaded += size
    const next = Math.min(99, Math.floor((loaded * 100) / total))
    if (next !== percent) {
      percent = next
      send({ type: 'progress', percent })
    }
  }
  engine = await loadEngine(
    language,
    '/engine/' + assets.wasm.file,
    createTinyAsr,
    refresh,
    reportProgress,
  )
  send({ type: 'ready' })
}

function processChunk(current: ReturnType<Engine['start']>, chunk?: Float32Array) {
  if (chunk) {
    // Keep one amplitude per 10 ms for the timeline, never the PCM.
    for (let i = 0; i < chunk.length; i += MEL_HOP_SAMPLES) {
      const end = Math.min(i + MEL_HOP_SAMPLES, chunk.length)
      let power = 0
      for (let j = i; j < end; j++) power += chunk[j] * chunk[j]
      levels.push(Math.sqrt(power / (end - i)))
    }
    samples += chunk.length
  }
  const t = performance.now()
  const result = current.push(chunk)
  compute += performance.now() - t
  const events: Recognition[] = JSON.parse(result)
  if (!chunk) {
    current.free()
    session = undefined
  }
  if (events.length || !chunk || samples % STATUS_INTERVAL === 0) {
    send({
      type: 'update',
      events,
      seconds: samples / SAMPLE_RATE_HZ,
      compute,
      done: !chunk,
      levels,
    })
    levels = []
  }
}

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    if (data === 'start') {
      session = engine.start()
      samples = compute = 0
      levels = []
    } else if (data === 'stop' || data instanceof Float32Array) {
      if (session) processChunk(session, data === 'stop' ? undefined : data)
    } else await load(data.language, data.refresh)
  } catch (e) {
    send({ type: 'error', message: String(e) })
  }
}
