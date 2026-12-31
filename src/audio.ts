import code from './capture.js?raw'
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
    if (player) player.onended = null
    node?.port.close()
    if (ctx.state !== 'closed') void ctx.close().catch(() => {})
  }
  signal.addEventListener('abort', close, { once: true })
  try {
    await ctx.resume()
    await ctx.audioWorklet.addModule(workletURL)
    signal.throwIfAborted()
    node = new AudioWorkletNode(ctx, 'capture', { channelCount: 1, channelCountMode: 'explicit' })
    node.port.onmessage = (e) => send(e.data)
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
