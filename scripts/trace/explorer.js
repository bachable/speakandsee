// Fixed-clock fixture for the English walkthrough. Keep the traced module out of production.
importScripts('/worker.js')

async function sample({
  pieces,
  Tag,
  CHUNK_FRAMES,
  englishSample,
  SAMPLE_RATE_HZ,
  PACKET_SAMPLES,
  MEL_BANDS,
  MEL_FRAMES_PER_SECOND,
}) {
  const packetTime = (index) =>
    Math.min(englishSample.duration, ((index + 1) * PACKET_SAMPLES) / SAMPLE_RATE_HZ)
  const [wav, model, detector, clock] = await Promise.all([
    ...['/sample.wav', '/model.gz', '/vad.gz'].map(bytes),
    fetch('/clock.json').then((r) => r.json()),
  ])
  const pcm = Float32Array.from(
    new Int16Array(wav.buffer, englishSample.pcmOffset),
    (x) => x / 32768,
  )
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
    const at = packetTime(packet)
    for (let i = 0; i < batch.length;) {
      const tag = batch[i++],
        n = batch[i++]
      const row = batch.subarray(i, i + n)
      i += n
      const pass = passes.at(-1)
      switch (tag) {
        case Tag.Vad:
          vad.push([...row])
          break
        case Tag.Mel:
          if (row[0] * MEL_BANDS !== mel.length) throw Error('Missing feature rows')
          mel.push(...row.subarray(1))
          break
        case Tag.Chunk:
          chunks.push({ at, tokens: [] })
          break
        case Tag.Pass:
          passes.push({
            at: row[0] / SAMPLE_RATE_HZ,
            final: !!row[1],
            map: [...row.subarray(2)],
            tokens: [],
          })
          break
        case Tag.PassScore:
          ;[pass.rows, pass.score] = row
          break
        case Tag.WinningToken: {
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
        case Tag.Emission: {
          const token = pass.tokens.find((t) => t.logp === undefined)
          if (token?.id !== row[1] || token.frame !== row[0]) throw Error('Winning path mismatch')
          token.logp = row[2]
          break
        }
        case Tag.StreamToken:
          chunks.at(-1).tokens.push([...row])
          break
        case Tag.Attention:
          attention.push(...row)
          break
        case Tag.Window:
          window = [...row]
          break
        case Tag.Filter:
          filters.push([...row])
          break
        case Tag.Spectrum:
          if (row[0] < englishSample.duration * MEL_FRAMES_PER_SECOND)
            add('chunk' + Math.floor(row[0] / CHUNK_FRAMES), tag, row.subarray(1))
          break
        case Tag.Projection:
          if (chunks.length === 1) projection.push([...row])
          break
        case Tag.Activation:
        case Tag.Keys:
        case Tag.Query:
        case Tag.Values:
        case Tag.Greedy:
          add('chunk' + (chunks.length - 1), tag, row)
          break
        case Tag.Front:
        case Tag.Stack:
        case Tag.Layer:
        case Tag.Output:
        case Tag.Downsample:
        case Tag.Parent:
        case Tag.Merge:
        case Tag.Prune:
        case Tag.Edge:
        case Tag.Finals:
          add('pass' + (passes.length - 1), tag, row)
          break
        case Tag.Vocabulary:
          ids ??= [...row]
          if (row.some((v, j) => ids[j] !== v)) throw Error('Vocabulary changed')
          break
        case Tag.Classifier:
          classifier = [...row]
          break
        case Tag.Hidden:
          hidden = [...row]
          break
        case Tag.Context:
          context = [...row]
          break
        case Tag.TurnHead:
          head = [...row]
          break
        case Tag.TurnCheck: {
          const [from, to, quiet, finish, p] = row
          const [n, logit, denominator, pooled, last, decoder, ...data] = head
          if (!finish && quiet === 12) {
            Object.assign(checks.at(-1), { action: 'recheck', resolved: to / SAMPLE_RATE_HZ })
          }
          checks.push({
            from: from / SAMPLE_RATE_HZ,
            at: to / SAMPLE_RATE_HZ,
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
        case Tag.TurnDecision:
          Object.assign(checks.at(-1), {
            action: row[1] ? 'end' : 'resume',
            resolved: row[0] / SAMPLE_RATE_HZ,
          })
          break
        default:
          throw Error('Unexpected record ' + tag)
      }
    }
  })
  same(run, reference, 'Explorer')
  const events = run.events.flatMap((s, i) =>
    JSON.parse(s).map((e) => ({ ...e, at: packetTime(i) })),
  )
  if (
    events.length !== 52 ||
    passes.length !== 46 ||
    vad.length !== 500 ||
    attention.length !== 52 * 16 * 144 ||
    passes.flatMap((p) => p.tokens).length !== 726
  )
    throw Error('Incomplete recording')
  if (ids.some((id) => pieces[id] === undefined)) throw Error('Unknown vocabulary')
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

onmessage = ({ data }) =>
  sample(data.fixture)
    .then((result) => postMessage({ result }))
    .catch((e) => postMessage({ error: e.stack }))
