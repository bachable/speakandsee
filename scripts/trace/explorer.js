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
  // Keep the large arrays out of the initial replay. A shard is a sequence
  // of [tag, length, ...float32 values], retaining the engine record order.
  const shards = {},
    filters = [],
    projection = [],
    checks = []
  let window, ids, head, context, classifier, hidden
  function add(name, tag, row) {
    const data = (shards[name] ??= [])
    data.push(tag, row.length, ...row)
  }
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
        case 22:
          window = [...row]
          break
        case 23:
          filters.push([...row])
          break
        case 24:
          if (row[0] < 1600) add('chunk' + Math.floor(row[0] / 32), tag, row.subarray(1))
          break
        case 25:
          if (chunks.length === 1) projection.push([...row])
          break
        case 26:
        case 27:
        case 28:
        case 29:
        case 39:
          add('chunk' + (chunks.length - 1), tag, row)
          break
        case 30:
        case 31:
        case 32:
        case 33:
        case 34:
        case 35:
        case 36:
        case 37:
        case 40:
        case 41:
          add('pass' + (passes.length - 1), tag, row)
          break
        case 38:
          ids ??= [...row]
          if (row.some((v, j) => ids[j] !== v)) throw Error('Vocabulary changed')
          break
        case 42:
          classifier = [...row]
          break
        case 43:
          hidden = [...row]
          break
        case 44:
          context = [...row]
          break
        case 45:
          head = [...row]
          break
        case 46: {
          const [from, to, quiet, finish, p] = row
          const [n, logit, denominator, pooled, last, decoder, ...data] = head
          if (!finish && quiet === 12) {
            Object.assign(checks.at(-1), { action: 'recheck', resolved: to / 16000 })
          }
          checks.push({
            from: from / 16000,
            at: to / 16000,
            quiet,
            finish: !!finish,
            p,
            hidden,
            rows: context[0],
            history: context.slice(1),
            logit,
            denominator,
            pooled,
            last,
            decoder,
            scores: data.slice(0, n),
            exps: data.slice(n, 2 * n),
            values: data.slice(2 * n),
          })
          head = context = hidden = undefined
          break
        }
        case 47:
          Object.assign(checks.at(-1), {
            action: row[1] ? 'end' : 'resume',
            resolved: row[0] / 16000,
          })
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
  const vocab = Object.fromEntries(ids.map((id) => [id, pieces[id]]))
  const turns = events.filter((e) => e.type === 'eou')
  if (
    checks.length !== turns.length ||
    checks.some(
      (c, i) =>
        c.at !== turns[i].at ||
        Math.abs(c.p - turns[i].p) > 0.00051 ||
        !c.action ||
        c.hidden?.length !== 387,
    ) ||
    classifier?.length !== 196 ||
    projection.length !== 32 ||
    filters.length !== 80 ||
    ids.length !== 1056 ||
    passes.some((p) =>
      p.tokens.some(
        (t) =>
          t.logp === undefined || !t.choices.some(([id, jump]) => id === t.id && jump === t.jump),
      ),
    )
  )
    throw Error('Incomplete numerical trace')
  for (const [name, data] of Object.entries(shards)) {
    if (!data.every(Number.isFinite)) throw Error('Nonfinite ' + name)
    shards[name] = new Uint8Array(new Float32Array(data).buffer).toBase64()
  }
  return {
    events,
    passes,
    chunks,
    vad,
    vocab,
    mel,
    attention,
    checks,
    window,
    filters,
    projection,
    classifier,
    ids,
    shards,
  }
}

onmessage = () =>
  sample()
    .then((result) => postMessage({ result }))
    .catch((e) => postMessage({ error: e.stack }))
