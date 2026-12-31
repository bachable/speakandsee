// Fixed-clock fixture for the English walkthrough. Keep the traced module out of production.
importScripts('/worker.js')

async function sample() {
  const [wav, model, detector, clock] = await Promise.all([
    ...['/sample.wav', '/model.gz', '/vad.gz'].map(bytes),
    fetch('/clock.json').then((r) => r.json()),
  ])
  const pcm = Float32Array.from(new Int16Array(wav.buffer, 78), (x) => x / 32768)
  const stock = await engine('/stock', model, detector)
  const traced = await engine('/explorer', model, detector)
  const reference = await stock(pcm, 0, clock)
  const passes = [],
    chunks = [],
    vad = [],
    mel = [],
    attention = []
  const run = await traced(pcm, 1, clock, false, 1, (packet, batch) => {
    const at = Math.min(16, (packet + 1) / 25)
    for (let i = 0; i < batch.length;) {
      const tag = batch[i++],
        n = batch[i++]
      const row = batch.subarray(i, i + n)
      i += n
      const pass = passes.at(-1)
      switch (tag) {
        case 1:
          vad.push([...row])
          break
        case 2:
          if (row[0] * 80 !== mel.length) throw Error('Missing feature rows')
          mel.push(...row.subarray(1))
          break
        case 3:
          chunks.push({ at, tokens: [] })
          break
        case 4:
          passes.push({
            at: row[0] / 16000,
            final: !!row[1],
            map: [...row.subarray(2)],
            tokens: [],
          })
          break
        case 18:
          ;[pass.rows, pass.score] = row
          break
        case 19: {
          const [id, frame, jump, durationLogp] = row
          const choices = []
          for (let j = 4; j < 16; j += 3) choices.push([...row.subarray(j, j + 3)])
          pass.tokens.push({
            id,
            frame,
            jump,
            durationLogp,
            choices,
            channels: [...row.subarray(16)],
          })
          break
        }
        case 5: {
          const token = pass.tokens.find((t) => t.logp === undefined)
          if (token?.id !== row[1] || token.frame !== row[0]) throw Error('Winning path mismatch')
          token.logp = row[2]
          break
        }
        case 20:
          chunks.at(-1).tokens.push([...row])
          break
        case 21:
          attention.push(...row)
          break
        default:
          throw Error('Unexpected record ' + tag)
      }
    }
  })
  same(run, reference, 'Explorer')
  const events = run.events.flatMap((s, i) =>
    JSON.parse(s).map((e) => ({ ...e, at: Math.min(16, (i + 1) / 25) })),
  )
  if (
    events.length !== 52 ||
    passes.length !== 46 ||
    vad.length !== 500 ||
    attention.length !== 52 * 16 * 144 ||
    passes.flatMap((p) => p.tokens).length !== 726
  )
    throw Error('Incomplete recording')
  // This pinned TZF3 pack ends with 3,104 length-prefixed UTF-8 pieces.
  const view = new DataView(model.buffer)
  let offset = 38231256
  if (view.getUint32(offset, true) !== 3104) throw Error('Unknown vocabulary')
  offset += 4
  const decoder = new TextDecoder()
  const pieces = Array.from({ length: 3104 }, () => {
    const size = view.getUint16(offset, true)
    offset += 2
    const piece = decoder.decode(model.subarray(offset, offset + size))
    offset += size
    return piece
  })
  if (offset !== model.length) throw Error('Bad vocabulary bounds')
  const vocab = {}
  for (const p of passes)
    for (const t of p.tokens) {
      if (t.logp === undefined || !t.choices.some(([id, jump]) => id === t.id && jump === t.jump))
        throw Error('Missing token')
      for (const [id] of t.choices) vocab[id] = pieces[id]
    }
  for (const chunk of chunks) for (const [id] of chunk.tokens) vocab[id] = pieces[id]
  return { events, passes, chunks, vad, vocab, mel, attention }
}

onmessage = () =>
  sample()
    .then((result) => postMessage({ result }))
    .catch((e) => postMessage({ error: e.stack }))
