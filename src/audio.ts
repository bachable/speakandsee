import code from './capture.js?raw'
import { PACKET_SAMPLES, SAMPLE_RATE_HZ } from './model'

// Stop hardware immediately. A disconnected worklet may never acknowledge
// flush, so finish once with the packets received before the deadline.
const FLUSH_TIMEOUT_MS = 1000
const workletURL = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
export type Source = 'mic' | 'sample'

export async function connect(
  source: Source,
  sampleUrl: string,
  signal: AbortSignal,
  send: (data: Float32Array | 'end') => void,
  ended: () => void,
) {
  signal.throwIfAborted()
  const ctx = new AudioContext()
  let stream: MediaStream | undefined, player: AudioBufferSourceNode | undefined
  let node: AudioWorkletNode | undefined
  let closed = false
  let flushTimer: ReturnType<typeof setTimeout> | undefined
  let finished = false
  function finish() {
    if (closed || finished) return
    finished = true
    clearTimeout(flushTimer)
    node?.port.close()
    send('end')
  }
  function stopTracks() {
    stream?.getTracks().forEach((track) => {
      track.onended = null
      track.stop()
    })
    stream = undefined
  }
  function close() {
    // Permission may resolve with a new stream after the context was closed.
    stopTracks()
    if (closed) return
    closed = true
    clearTimeout(flushTimer)
    if (player) player.onended = null
    node?.port.close()
    if (ctx.state !== 'closed') void ctx.close().catch(() => {})
  }
  signal.addEventListener('abort', close, { once: true })
  try {
    await ctx.resume()
    await ctx.audioWorklet.addModule(workletURL)
    signal.throwIfAborted()
    node = new AudioWorkletNode(ctx, 'capture', {
      channelCount: 1,
      channelCountMode: 'explicit',
      processorOptions: { rate: SAMPLE_RATE_HZ, packetSamples: PACKET_SAMPLES },
    })
    node.port.onmessage = ({ data }) => {
      if (closed || finished) return
      if (data === 'end') finish()
      else send(data)
    }
    node.connect(ctx.destination) // processor emits silence, including for the microphone
    let input: AudioNode
    if (source === 'mic') {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } })
      signal.throwIfAborted()
      stream.getAudioTracks()[0].onended = ended
      input = ctx.createMediaStreamSource(stream)
    } else {
      const file = await fetch(sampleUrl, { signal })
      if (!file.ok) throw Error('Could not load sample')
      player = ctx.createBufferSource()
      player.buffer = await ctx.decodeAudioData(await file.arrayBuffer())
      signal.throwIfAborted()
      player.onended = ended
      player.connect(ctx.destination)
      input = player
    }
    input.connect(node)
    player?.start()
    return () => {
      if (closed || finished || flushTimer !== undefined) return
      flushTimer = setTimeout(finish, FLUSH_TIMEOUT_MS)
      input.disconnect()
      if (player) {
        player.onended = null
        player.stop()
      }
      stopTracks()
      node?.port.postMessage('flush')
    }
  } catch (e) {
    close()
    throw e
  }
}
