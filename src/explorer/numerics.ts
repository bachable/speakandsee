import type { Recording, Trace } from './trace.ts'

import { MEL_HOP_SAMPLES, WINDOW_LEFT, FFT_SIZE, PCM_SCALE } from '../model.ts'
import {
  CHUNK_FRAMES,
  QUANT_GROUP,
  POSITION_CHANNELS,
  QUERY_ROWS,
  JOINER_CHANNELS,
  models,
} from './models.ts'
import {
  parseSlice,
  JOINER_HEADER,
  DURATION_OFFSET,
  TOKEN_OFFSET,
  type Slice,
  type PassSlice,
  type ChunkSlice,
} from './slices.ts'
export { parseSlice } from './slices.ts'

const PRE_EMPHASIS = 0.97
const ENERGY_FLOOR = 2 ** -23 // f32 epsilon in the pinned filter bank

const cache = new Map<string, Slice>()
export async function fetchSlice(trace: Trace, name: string, signal: AbortSignal) {
  const kind = name.startsWith('chunk') ? 'chunk' : 'pass'
  function decode(data: Float32Array) {
    const slice = parseSlice(data, kind, trace.language)
    if (slice.kind === 'chunk' && !slice.spectra.length) throw Error('Missing chunk spectra')
    return slice
  }
  if (trace.mic) return decode(await trace.mic.detail(name, signal))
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
  const slice = decode(new Float32Array(bytes.buffer))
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
  slice: ChunkSlice,
  frame: number,
  band: number,
) {
  const [mean, ...power] = slice.spectra[frame % CHUNK_FRAMES]
  const [first, ...weights] = trace.filters[band]
  const start = frame * MEL_HOP_SAMPLES - WINDOW_LEFT
  const samples = trace.window.map((taper, i) => {
    const at = start + i
    const index = at < 0 ? -1 - at : at
    const pcm = (trace.pcm[index] ?? 0) * (trace.pcm instanceof Float32Array ? PCM_SCALE : 1)
    return { at, index, pcm, centered: pcm / PCM_SCALE - mean, taper }
  })
  const windowed = samples.map((s, i) => {
    const emphasized = s.centered - PRE_EMPHASIS * samples[Math.max(0, i - 1)].centered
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
    log: Math.log(Math.max(energy, ENERGY_FLOOR)),
  }
}

export function fourier(values: { value: number }[], bin: number) {
  const phase = (-2 * Math.PI * bin) / FFT_SIZE
  let re = 0,
    im = 0
  values.forEach(({ value }, i) => {
    re += value * Math.cos(phase * i)
    im += value * Math.sin(phase * i)
  })
  return { re, im, power: re * re + im * im }
}

export function projection(trace: Recording, slice: ChunkSlice, query: number, channel: number) {
  return {
    ...quantizedDot(trace.projection[channel], slice.activations[query]),
    out: slice.zapQueries?.[query][channel + 2] ?? slice.queries[query][channel],
  }
}

export function quantizedDot(weights: number[], a: Float32Array) {
  const [bias, ...w] = weights
  // One scale per 64 input channels, then the shifted INT4 codes.
  const count = w.length / (QUANT_GROUP + 1)
  const x = a.subarray(count, w.length),
    codes = a.subarray(w.length),
    shifted = w.slice(count)
  const groups = w.slice(0, count).map((sw, g) => {
    const start = g * QUANT_GROUP,
      sx = a[g]
    const acc = dot(codes.subarray(start, start + QUANT_GROUP), shifted.slice(start))
    return { sw, sx, acc, partial: acc * sx * sw }
  })
  return { bias, x, codes, shifted, groups, value: bias + sum(groups.map((g) => g.partial)) }
}

// In the pinned WASM build, gemm_attn_qk and gemm_attn_wv switch to
// grouped INT8 products once both matrix dimensions reach 128 rows.
function int8Dot(a: ArrayLike<number>, b: ArrayLike<number>, size: number) {
  const f = Math.fround
  function group(x: ArrayLike<number>, start: number, end: number) {
    let max = 0
    for (let i = start; i < end; i++) max = Math.max(max, Math.abs(x[i]))
    const inv = max ? f(127 / max) : 0
    return {
      scale: f(max / 127),
      code(i: number) {
        const v = f(x[i] * inv)
        return Math.trunc(f(v + (v >= 0 ? 0.5 : -0.5)))
      },
    }
  }
  let result = 0
  for (let i = 0; i < a.length; i += size) {
    const end = Math.min(i + size, a.length)
    const x = group(a, i, end),
      y = group(b, i, end)
    let acc = 0
    for (let j = i; j < end; j++) acc += x.code(j) * y.code(j)
    result = f(result + f(acc * f(x.scale * y.scale)))
  }
  return result
}

export function attention(
  slice: ChunkSlice,
  weights: Float32Array,
  query: number,
  key: number,
  channel: number,
) {
  const row = slice.queries[query],
    all = slice.keys
  const bounds = slice.zapQueries?.[query]
  const width = weights.length
  const qd = models[bounds ? 'vi' : 'en'].queryChannels
  const q = row.subarray(0, qd),
    pq = row.subarray(qd, qd + POSITION_CHANNELS),
    scores = row.subarray(qd + POSITION_CHANNELS)
  // Zipformer stores a common history mask before K. Zapformer masks
  // different window positions for each query, including future keys.
  const base = bounds ? 0 : width
  const k = all.subarray(base + qd * key, base + qd * (key + 1))
  const offset = base + qd * width + POSITION_CHANNELS * (QUERY_ROWS - 1 - query + key)
  const pos = all.subarray(offset, offset + POSITION_CHANNELS)
  const int8 = !!bounds && width >= 128
  const content = int8 ? int8Dot(q, k, 16) : dot(q, k),
    position = dot(pq, pos)
  const mask = Array.from(weights, (_, i) => (bounds ? i < bounds[0] || i >= bounds[1] : !!all[i]))
  const masked = mask[key]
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
    mask,
    masked,
    score: scores[key],
    scores,
    theoretical: Math.exp(scores[key] - logSumExp(scores)),
    values,
    int8,
    weighted: int8 ? int8Dot(weights, values, 64) : dot(weights, values),
    out: v[1 + (width + query) * d + channel],
    mean: v[1 + (width + QUERY_ROWS + query) * d + channel],
    gate: v[1 + (width + 2 * QUERY_ROWS + query) * d + channel],
  }
}

// Expansion IDs are one-based and merges preserve the first representative.
export function lineage(slice: PassSlice, id: number) {
  const path: number[] = []
  while (id > 0) {
    path.push(id)
    id = slice.edges[id - 1][0]
  }
  return path.reverse()
}
export function history(slice: PassSlice, id: number) {
  return lineage(slice, id)
    .map((i) => slice.edges[i - 1][3])
    .filter(Boolean)
}
export function joiner(row: Float32Array) {
  const audio = JOINER_HEADER,
    decoder = audio + JOINER_CHANNELS,
    joint = decoder + JOINER_CHANNELS
  const durations = row.subarray(DURATION_OFFSET, TOKEN_OFFSET),
    logits = row.subarray(TOKEN_OFFSET)
  return {
    audio: row.subarray(audio, decoder),
    decoder: row.subarray(decoder, joint),
    joint: row.subarray(joint, DURATION_OFFSET),
    durations,
    logits,
    tokenZ: logSumExp(logits),
    durationZ: logSumExp(durations),
  }
}
