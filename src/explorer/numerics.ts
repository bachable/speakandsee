import type { Recording, Trace } from './trace.ts'

export type Rows = Float32Array[]
export type Slice = {
  spectra: Rows
  activations: Rows
  keys: Float32Array
  queries: Rows
  values: Float32Array
  greedy: Rows
  front: Rows
  stacks: Rows
  layers: Rows
  outputs: Rows
  down: Float32Array
  parents: Rows
  merges: Rows
  prunes: Rows
  edges: Rows
  finals: Float32Array
}

// Tags match scripts/trace/numerics.patch. All rows share one backing buffer.
export function parseSlice(data: Float32Array): Slice {
  const tags: Record<number, Rows> = {}
  for (let i = 0; i < data.length;) {
    const tag = data[i++],
      n = data[i++]
    if (!Number.isInteger(n) || n < 0 || i + n > data.length) throw Error('Invalid trace record')
    ;(tags[tag] ??= []).push(data.subarray(i, i + n))
    i += n
  }
  return {
    spectra: tags[24],
    activations: tags[26],
    keys: tags[27]?.[0],
    queries: tags[28],
    values: tags[29]?.[0],
    greedy: tags[39] ?? [],
    front: tags[30],
    stacks: tags[31],
    layers: tags[32],
    outputs: tags[33],
    down: tags[34]?.[0],
    parents: tags[35] ?? [],
    merges: tags[36] ?? [],
    prunes: tags[37] ?? [],
    edges: tags[40],
    finals: tags[41]?.[0],
  }
}

const cache = new Map<string, Slice>()
export async function fetchSlice(trace: Trace, name: string, signal: AbortSignal) {
  if (trace.mic) {
    const slice = parseSlice(await trace.mic.detail(name, signal))
    if (
      name.startsWith('chunk')
        ? !slice.values || !slice.keys || slice.queries?.length !== 16 || !slice.spectra
        : !slice.finals || !slice.edges || slice.stacks?.length !== 6
    )
      throw Error('Incomplete replay')
    return slice
  }
  const meta = trace.shards[name]
  if (!meta || meta.bytes > 1024 * 1024) throw Error('Missing or oversized trace')
  const cached = cache.get(meta.hash)
  if (cached) return cached
  const res = await fetch('/explorer/details/' + name + '.bin', { signal })
  if (!res.ok || !res.body) throw Error('Missing trace')
  const bytes = new Uint8Array(meta.bytes)
  let offset = 0
  const stream = res.body.pipeThrough(new DecompressionStream('gzip'))
  await stream.pipeTo(
    new WritableStream({
      write(chunk) {
        bytes.set(chunk, offset)
        offset += chunk.byteLength
      },
    }),
    { signal },
  )
  if (offset !== bytes.length) throw Error('Incomplete trace')
  const sha = await crypto.subtle.digest('SHA-256', bytes)
  if (
    Array.from(new Uint8Array(sha), (v) => v.toString(16).padStart(2, '0')).join('') !== meta.hash
  )
    throw Error('Mismatched trace')
  signal.throwIfAborted()
  const slice = parseSlice(new Float32Array(bytes.buffer))
  if (cache.size >= 4) cache.delete(cache.keys().next().value!)
  cache.set(meta.hash, slice)
  return slice
}

export const sum = (x: ArrayLike<number>) => Array.from(x).reduce((a, b) => a + b, 0)
export function dot(a: ArrayLike<number>, b: ArrayLike<number>) {
  let total = 0
  for (let i = 0; i < a.length; i++) total += a[i] * b[i]
  return total
}
export function logSumExp(xs: number[] | Float32Array) {
  const m = Math.max(...xs)
  return m + Math.log(sum(Array.from(xs, (x) => Math.exp(x - m))))
}

export function spectrum(
  trace: Recording & { pcm: Int16Array | Float32Array },
  slice: Slice,
  frame: number,
  band: number,
) {
  const [mean, ...power] = slice.spectra[frame % 32]
  const [first, ...weights] = trace.filters[band]
  const start = frame * 160 - 120
  const samples = trace.window.map((taper, i) => {
    const at = start + i
    const index = at < 0 ? -1 - at : at
    const pcm = (trace.pcm[index] ?? 0) * (trace.pcm instanceof Float32Array ? 32768 : 1)
    return { at, index, pcm, centered: pcm / 32768 - mean, taper }
  })
  const windowed = samples.map((s, i) => {
    const emphasized = s.centered - 0.97 * samples[Math.max(0, i - 1)].centered
    return { ...s, emphasized, value: emphasized * s.taper }
  })
  const energy = dot(weights, power.slice(first))
  return {
    mean,
    first,
    windowed,
    weights,
    power,
    energy,
    log: Math.log(Math.max(energy, 2 ** -23)),
  }
}

export function fourier(values: { value: number }[], bin: number) {
  const phase = (-2 * Math.PI * bin) / 512
  let re = 0,
    im = 0
  values.forEach(({ value }, i) => {
    re += value * Math.cos(phase * i)
    im += value * Math.sin(phase * i)
  })
  return { re, im, power: re * re + im * im }
}

export function projection(trace: Recording, slice: Slice, query: number, channel: number) {
  return {
    ...quantizedDot(trace.projection[channel], slice.activations[query]),
    out: slice.queries[query][channel],
  }
}

export function quantizedDot(weights: number[], a: Float32Array) {
  const [bias, ...w] = weights
  const x = a.subarray(3, 195),
    codes = a.subarray(195),
    shifted = w.slice(3)
  const groups = w.slice(0, 3).map((sw, g) => {
    const start = g * 64,
      sx = a[g]
    const acc = dot(codes.subarray(start, start + 64), shifted.slice(start))
    return { sw, sx, acc, partial: acc * sx * sw }
  })
  return { bias, x, codes, shifted, groups, value: bias + sum(groups.map((g) => g.partial)) }
}

export function attention(
  slice: Slice,
  weights: Float32Array,
  query: number,
  key: number,
  channel: number,
) {
  const row = slice.queries[query],
    all = slice.keys
  const q = row.subarray(0, 32),
    pq = row.subarray(32, 36),
    scores = row.subarray(36)
  const k = all.subarray(144 + 32 * key, 144 + 32 * (key + 1))
  const offset = 144 + 32 * 144 + 4 * (15 - query + key)
  const pos = all.subarray(offset, offset + 4)
  const content = dot(q, k),
    position = dot(pq, pos)
  const masked = !!all[key]
  const v = slice.values,
    d = v[0]
  const values = Array.from(weights, (_, i) => v[1 + i * d + channel])
  return {
    q,
    k,
    pq,
    pos,
    content,
    position,
    masked,
    score: scores[key],
    scores,
    theoretical: Math.exp(scores[key] - logSumExp(scores)),
    values,
    weighted: dot(weights, values),
    out: v[1 + (144 + query) * d + channel],
  }
}

// Expansion IDs are one-based and merges preserve the first representative.
export function lineage(slice: Slice, id: number) {
  const path: number[] = []
  while (id > 0) {
    path.push(id)
    id = slice.edges[id - 1][0]
  }
  return path.reverse()
}
export function history(slice: Slice, id: number) {
  return lineage(slice, id)
    .map((i) => slice.edges[i - 1][3])
    .filter(Boolean)
}
export function joiner(row: Float32Array) {
  const durations = row.subarray(27, 32),
    logits = row.subarray(32)
  return {
    audio: row.subarray(3, 11),
    decoder: row.subarray(11, 19),
    joint: row.subarray(19, 27),
    durations,
    logits,
    tokenZ: logSumExp(logits),
    durationZ: logSumExp(durations),
  }
}
