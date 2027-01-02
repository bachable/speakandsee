import { SAMPLE_RATE_HZ, PACKET_SAMPLES, PCM_SCALE } from '../model'
import { languages } from '../languages'
import { connect } from '../audio'
import { overview } from './overview'
import { DetailCache, sampleLimit, type ExplorerLanguage } from './runtime'
import type { Trace } from './trace'

import type { LiveRequest, LiveResponse } from './live.worker'

const DISPLAY_INTERVAL = 3 * PACKET_SAMPLES // throttle plot updates to 120 ms unless words change
export type MicState = {
  status: 'loading' | 'ready' | 'permission' | 'live' | 'finishing' | 'replay' | 'failed'
  error?: string
  reloadAssets?: boolean
  trace?: Trace
  lag?: number
}

export function microphone(
  language: ExplorerLanguage,
  update: (state: MicState) => void,
  refresh = false,
) {
  const worker = new Worker(new URL('./live.worker.ts', import.meta.url), { type: 'module' })
  const send = (message: LiveRequest, transfer: Transferable[] = []) =>
    worker.postMessage(message, transfer)
  const input = new AbortController()
  const cache = new DetailCache()
  let data: ReturnType<typeof overview>
  let captured = 0,
    id = 0,
    lastDisplay = 0
  let flush: (() => void) | undefined
  let disposed = false,
    finishing = false
  let pending: { id: number; complete: (result?: Float32Array, error?: string) => void } | undefined
  function dispose() {
    disposed = true
    input.abort()
    worker.onmessage = worker.onerror = null
    worker.terminate()
    pending?.complete()
    cache.entries.clear()
  }
  function fail(error: string) {
    if (disposed) return
    dispose()
    update({ status: 'failed', error, reloadAssets: !data })
  }
  function detail(name: string, signal: AbortSignal): Promise<Float32Array> {
    return new Promise((resolve, reject) => {
      signal.throwIfAborted()
      const hit = cache.get(name)
      if (hit) return resolve(hit)
      if (disposed) return reject(Error('Recording closed'))
      pending?.complete()
      const abort = () => {
        send('cancel')
        complete()
      }
      function complete(result?: Float32Array, error?: string) {
        signal.removeEventListener('abort', abort)
        pending = undefined
        if (!result) return reject(Error(error ?? 'Replay cancelled'))
        cache.put(name, result)
        resolve(result)
      }
      signal.addEventListener('abort', abort, { once: true })
      pending = { id: ++id, complete }
      send({ type: 'detail', name, id })
    })
  }
  worker.onerror = () => fail('The trace worker stopped. Try opening the microphone again.')
  worker.onmessage = ({ data: m }: MessageEvent<LiveResponse>) => {
    if (disposed) return
    try {
      if (m.type === 'ready') {
        data = overview(m.vocab, detail, language)
        update({ status: 'ready' })
      } else if (m.type === 'update') {
        const trace = data.append(m.batch, m.events, m.samples, m.ticks)
        if (m.done) {
          const last = trace.checks.at(-1)
          if (last?.action === 'pending')
            Object.assign(last, { action: 'finish', resolved: trace.duration })
          update({ status: 'replay', trace })
        } else if (
          !finishing &&
          (m.samples - lastDisplay >= DISPLAY_INTERVAL || m.events !== '[]')
        ) {
          lastDisplay = m.samples
          update({
            status: 'live',
            trace,
            lag: Math.round(((captured - m.samples) * 1000) / SAMPLE_RATE_HZ),
          })
        }
      } else if (m.type === 'detail') {
        if (pending?.id === m.id) pending.complete(m.data, m.error)
      } else {
        fail(
          m.error?.includes('limit') || m.error?.includes('overflow')
            ? 'Trace memory limit reached. Try a shorter recording.'
            : 'Couldn’t load or run the ' +
                languages[language].name +
                ' model. Check your connection and try again.',
        )
      }
    } catch {
      fail('Incomplete model trace. Try recording again.')
    }
  }
  send({ type: 'load', language, refresh })

  function finish() {
    if (input.signal.aborted) return
    input.abort()
    flush = undefined
    if (!captured)
      return fail('No microphone audio received. Check your input device and try again.')
    finishing = true
    update({ status: 'finishing' })
    send('finish')
  }
  function stop() {
    if (finishing || input.signal.aborted) return
    finishing = true
    update({ status: 'finishing' })
    // Stop hardware immediately, then give the worklet a chance to flush
    // the partial packet even if the device ended or the context suspended.
    flush?.()
  }
  async function begin() {
    update({ status: 'permission' })
    try {
      flush = await connect(
        'mic',
        '',
        input.signal,
        (chunk) => {
          if (input.signal.aborted) return
          if (chunk === 'end') return finish()
          const packet = chunk.subarray(0, sampleLimit - captured)
          data.pcm.set(packet, captured)
          captured += packet.length
          send(packet, [packet.buffer])
          if (captured === sampleLimit) finish()
        },
        stop,
      )
      if (!input.signal.aborted) update({ status: 'live' })
    } catch (e) {
      if (!input.signal.aborted)
        fail(
          e instanceof DOMException && e.name === 'NotAllowedError'
            ? 'Microphone access is blocked. Allow it in your browser’s site settings or use the English sample.'
            : 'Microphone unavailable. Check your input device and browser permissions.',
        )
    }
  }
  return { begin, stop, dispose }
}

// The audio element plays a local 16-bit copy. Numerical views and model
// replay use the original float32 samples, including the final short packet.
export function audioURL(pcm: Float32Array | Int16Array) {
  const buffer = new ArrayBuffer(44 + pcm.length * 2)
  const header = new DataView(buffer)
  const label = (at: number, s: string) =>
    new Uint8Array(buffer).set(new TextEncoder().encode(s), at)
  label(0, 'RIFF')
  header.setUint32(4, buffer.byteLength - 8, true)
  label(8, 'WAVEfmt ')
  header.setUint32(16, 16, true)
  header.setUint16(20, 1, true)
  header.setUint16(22, 1, true)
  header.setUint32(24, SAMPLE_RATE_HZ, true)
  header.setUint32(28, SAMPLE_RATE_HZ * Int16Array.BYTES_PER_ELEMENT, true)
  header.setUint16(32, 2, true)
  header.setUint16(34, 16, true)
  label(36, 'data')
  header.setUint32(40, pcm.length * 2, true)
  const samples = new Int16Array(buffer, 44)
  for (let i = 0; i < pcm.length; i++)
    samples[i] = Math.max(-32768, Math.min(32767, Math.round(pcm[i] * PCM_SCALE)))
  return URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }))
}
