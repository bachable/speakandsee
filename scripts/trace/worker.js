// Browser-only benchmark worker, intentionally independent of the app UI.
async function bytes(url) {
  const response = await fetch(url)
  if (!response.ok) throw Error(url)
  const stream = url.endsWith('.gz')
    ? response.body.pipeThrough(new DecompressionStream('gzip'))
    : response.body
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function engine(url, model, detector) {
  let clock
  const module = await WebAssembly.compile(await bytes(url))
  const api = new WebAssembly.Instance(module, { env: { now: () => clock() } }).exports
  const memory = () => new Uint8Array(api.memory.buffer)
  const put = (data) => {
    const p = api.tinyasr_alloc(data.byteLength)
    memory().set(data, p)
    return p
  }
  const read = (p) => new TextDecoder().decode(memory().subarray(p, memory().indexOf(0, p)))
  const err = api.tinyasr_alloc(512)
  const a = put(model),
    v = put(detector)
  const m = api.tinyasr_load(a, model.length, v, detector.length, err, 512)
  if (!m) throw Error(read(err))
  api.tinyasr_dealloc(a, model.length)
  api.tinyasr_dealloc(v, detector.length)
  const lang = put(new TextEncoder().encode('en\0'))
  return async function run(pcm, mode, reference, paced = false, chunk = 1, capture) {
    const ticks = [],
      events = [],
      traces = [],
      calls = []
    let index = 0,
      lag = 0
    clock = reference
      ? () => {
          if (index >= reference.length) throw Error('Extra clock call')
          return reference[index++]
        }
      : () => {
          const t = performance.now() / 1000
          ticks.push(t)
          return t
        }
    api.tinyasr_trace_reset?.(mode, chunk)
    const s = api.tinyasr_session_new(m, lang, api.tinyasr_clock(), 4, 0, err, 512)
    if (!s) throw Error(read(err))
    const start = performance.now()
    for (let i = 0; ; i += 640) {
      const packet = pcm.subarray(i, i + 640)
      const due = start + Math.min(i, pcm.length) / 16
      if (paced && due > performance.now())
        await new Promise((resolve) => setTimeout(resolve, due - performance.now()))
      const t = performance.now()
      if (paced) lag = Math.max(lag, t - due)
      let p
      if (packet.length) {
        const ptr = api.tinyasr_alloc(packet.byteLength)
        new Float32Array(api.memory.buffer, ptr, packet.length).set(packet)
        p = api.tinyasr_session_push(s, ptr, packet.length)
        api.tinyasr_dealloc(ptr, packet.byteLength)
      } else p = api.tinyasr_session_finish(s)
      events.push(read(p))
      if (mode) {
        const n = api.tinyasr_trace_len()
        if (n < 0) throw Error('Trace buffer overflow')
        if (n) {
          const batch = new Float32Array(api.memory.buffer, api.tinyasr_trace_ptr(), n).slice()
          traces.push(batch)
          capture?.(events.length - 1, batch)
        }
        api.tinyasr_trace_clear()
      }
      calls.push(performance.now() - t)
      if (!packet.length) break
    }
    const wall = performance.now() - start
    api.tinyasr_session_free(s)
    if (reference && index !== reference.length) throw Error('Missing clock calls')
    const records = {}
    for (const trace of traces) {
      for (let j = 0; j < trace.length;) {
        const tag = trace[j++],
          length = trace[j++]
        if (!Number.isInteger(length) || length < 0 || j + length > trace.length)
          throw Error('Bad record')
        ;(records[tag] ??= []).push(trace.subarray(j, j + length))
        j += length
      }
    }
    const sizes = traces.map((t) => t.byteLength)
    return {
      events,
      ticks,
      records,
      metrics: {
        wall,
        compute: calls.reduce((a, b) => a + b, 0),
        max: Math.max(...calls),
        over40: calls.filter((x) => x > 40).length,
        lag,
        memory: api.memory.buffer.byteLength,
        bytes: sizes.reduce((a, b) => a + b, 0),
        peak: Math.max(0, ...sizes),
        chunks: records[3]?.length,
        passes: records[4]?.length,
      },
    }
  }
}

function same(run, ref, label) {
  const bad = run.events.findIndex((s, i) => s !== ref.events[i])
  if (bad >= 0 || run.events.length !== ref.events.length)
    throw Error(label + ' diverged at ' + bad + ': ' + run.events[bad] + ' vs ' + ref.events[bad])
}

async function main({ rounds, pace }) {
  const [wav, model, vad] = await Promise.all(['/sample.wav', '/model.gz', '/vad.gz'].map(bytes))
  const pcm = Float32Array.from(new Int16Array(wav.buffer, 78), (x) => x / 32768)
  if (pcm.length !== 256000) throw Error('Unexpected sample fixture')
  const stock = await engine('/stock', model, vad)
  const rebuilt = await engine('/rebuilt', model, vad)
  const traced = await engine('/traced', model, vad)
  const modes = { rebuilt: [rebuilt, 0], off: [traced, 0], live: [traced, 1], detail: [traced, 2] }
  const ref = await stock(pcm, 0)
  const warm = {}
  let details, liveRecords
  for (const [name, [fn, mode]] of Object.entries(modes)) {
    const run = await fn(pcm, mode, ref.ticks)
    same(run, ref, name)
    warm[name] = run.metrics
    if (mode === 1) liveRecords = run.records
    if (mode === 2) {
      for (const [tag, rows] of Object.entries(liveRecords)) {
        const other = run.records[tag]
        if (
          other?.length !== rows.length ||
          rows.some(
            (row, j) =>
              row.length !== other[j].length || row.some((value, k) => value !== other[j][k]),
          )
        )
          throw Error('Summary mismatch at tag ' + tag)
      }
      details = Object.fromEntries(
        Object.entries(run.records)
          .filter(([k]) => +k >= 10)
          .map(([k, rs]) => {
            if (rs.length !== 1) throw Error('Unexpected record count ' + k)
            return [k, Array.from(rs[0])]
          }),
      )
    }
  }
  const summary = {
    clock: ref.ticks.length,
    ticks: ref.ticks,
    summaryCounts: Object.fromEntries(Object.entries(liveRecords).map(([k, r]) => [k, r.length])),
    events: ref.events.flatMap((x) => JSON.parse(x)),
    warm,
    details,
  }
  postMessage({
    progress:
      'Matched sample, ' +
      ref.ticks.length +
      ' clock calls. Captured ' +
      Object.keys(details).join(','),
  })
  const edge = new Float32Array(640 * 101 + 157)
  edge.set(pcm.subarray(0, 32000))
  edge.set(pcm.subarray(0, 8157), edge.length - 8157)
  const edgeRef = await stock(edge, 0)
  for (const [name, [fn, mode]] of Object.entries(modes))
    same(await fn(edge, mode, edgeRef.ticks), edgeRef, name + ' partial packet')
  summary.edgeClock = edgeRef.ticks.length
  summary.edgeEvents = edgeRef.events.flatMap((x) => JSON.parse(x)).length
  summary.rounds = []
  for (let i = 0; i < rounds; i++) {
    const row = {}
    const order = Object.keys(modes)
    for (let j = 0; j < order.length; j++) {
      const name = order[(i + j) % order.length]
      const [fn, mode] = modes[name]
      const run = await fn(pcm, mode, ref.ticks)
      same(run, ref, name)
      row[name] = run.metrics
    }
    summary.rounds.push(row)
    postMessage({
      progress:
        'Round ' +
        (i + 1) +
        ' ' +
        JSON.stringify(
          Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Math.round(v.wall)])),
        ),
    })
  }
  if (pace) {
    summary.paced = {}
    for (const [name, fn, mode] of [
      ['stock', stock, 0],
      ['live', traced, 1],
    ]) {
      const run = await fn(pcm, mode, null, true)
      const ev = run.events.flatMap((x) => JSON.parse(x))
      summary.paced[name] = {
        changes: run.events.filter((x, i) => ref.events[i] !== x).length,
        ...run.metrics,
        clock: run.ticks.length,
        events: ev.length,
        words: ev.filter((e) => e.type === 'commit').flatMap((e) => e.words),
      }
      postMessage({ progress: 'Paced ' + name + ' done' })
    }
  }
  return summary
}
onmessage = ({ data }) =>
  main(data)
    .then((result) => postMessage({ result }))
    .catch((e) => postMessage({ error: e.stack }))
