import type { ExplorerLanguage } from './runtime'
import type { Recognition, Word } from '../recognition'

export type Token = {
  id: number
  frame: number
  logp: number
  jump: number
  durationLogp: number
  choices: [number, number, number][]
  channels: number[]
}
export type Pass = {
  at: number
  final: boolean
  map: number[]
  tokens: Token[]
  rows: number
  score: number
}
export type Recording = {
  passes: Pass[]
  events: (Recognition & { at: number })[]
  chunks: { at: number; keys?: number; offset?: number; tokens: [number, number, number][] }[]
  vad: [number, number, number, number][]
  shards: Record<string, { bytes: number; hash: string }>
  filters: number[][]
  window: number[]
  projection: number[][]
  classifier: number[]
  ids: number[]
  checks: {
    from: number
    at: number
    quiet: number
    p: number
    rows: number
    hidden: number[]
    history: number[]
    logit: number
    denominator: number
    pooled: number
    last: number
    decoder: number
    scores: number[]
    exps: number[]
    values: number[]
    action: 'end' | 'resume' | 'recheck' | 'finish' | 'pending'
    resolved: number
  }[]
  vocab: Record<number, string>
}
export type TracedWord = Word & { tokens: Token[]; pass: number }
export function tokenGroups(tokens: Token[], vocab: Recording['vocab']) {
  const groups: Token[][] = []
  for (const t of tokens) {
    if (t.id === 12) continue
    if (!groups.length || vocab[t.id].startsWith('▁')) groups.push([])
    groups.at(-1)!.push(t)
  }
  return groups.filter((group) => group.some((t) => vocab[t.id].replaceAll('▁', '')))
}
export function attentionLayout(trace: Recording, index: number) {
  const chunk = trace.chunks[index]
  return { keys: chunk.keys ?? 144, offset: chunk.offset ?? index * 16 * 144 }
}

export function wordKey(text: string) {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]/gu, '')
}
export const seconds = (t: number) => t.toFixed(2) + ' s'
export const span = (w: Word) => w.start.toFixed(2) + '–' + seconds(w.end)
export const clamp = (x: number, max: number) => Math.min(max, Math.max(0, x))

// The display emits no event when only the timing changes. Use the last
// displayed spans for unchanged text, with the *current* pass's token path.
export function indexTrace(data: Recording) {
  const { events, passes, vocab } = data
  const turns = events.flatMap((e) => (e.type === 'eou' ? [e] : []))
  const words = passes.map((p, pass) => {
    const groups = tokenGroups(p.tokens, vocab)
    const display = events.filter(
      (e) => e.at <= p.at && (e.type === 'partial' || e.type === 'commit'),
    )
    const commit = display.find((e) => e.at === p.at && e.type === 'commit')
    const event = commit ?? display.at(-1)
    const shown =
      event?.type === 'commit' ? event.words : event?.type === 'partial' ? event.open : []
    if (groups.length !== shown.length) throw Error('Display length mismatch')
    return groups.map((tokens, i) => {
      if (wordKey(tokens.map((t) => vocab[t.id]).join('')) !== wordKey(shown[i].text))
        throw Error('Display token mismatch')
      return { ...shown[i], tokens, pass }
    })
  })
  const committed = words.flatMap((list, i) => (passes[i].final ? list : []))
  return { ...data, turns, words, committed, duration: 16, language: 'en' as ExplorerLanguage }
}
export type Trace = ReturnType<typeof indexTrace> & {
  pcm: Int16Array | Float32Array
  mic?: {
    timeouts: { at: number; quiet: number }[]
    ticks: number
    deferred: number
    skippedAt?: number
    detail: (name: string, signal: AbortSignal) => Promise<Float32Array>
  }
  mel: Float32Array
  attention: Float32Array
}

export async function loadTrace(signal: AbortSignal): Promise<Trace> {
  const [json, wav, mel, attention] = await Promise.all(
    ['/explorer/english.json', '/sample.wav', '/explorer/mel.f32', '/explorer/attention.f32'].map(
      async (url) => {
        const response = await fetch(url, { signal })
        if (!response.ok) throw Error(url)
        return response.arrayBuffer()
      },
    ),
  )
  const data = indexTrace(JSON.parse(new TextDecoder().decode(json)))
  if (
    !data.shards ||
    data.classifier?.length !== 196 ||
    data.checks?.length !== data.turns.length ||
    data.projection?.length !== 32 ||
    data.ids?.length !== 1056 ||
    wav.byteLength !== 512078 ||
    mel.byteLength < 1600 * 80 * 4 ||
    attention.byteLength !== data.chunks.length * 144 * 16 * 4
  )
    throw Error('Incomplete recording')
  return {
    ...data,
    pcm: new Int16Array(wav, 78),
    mel: new Float32Array(mel),
    attention: new Float32Array(attention),
  }
}

export function selection(
  trace: Trace,
  passIndex: number,
  wordIndex: number,
  tokenIndex: number,
  time: number,
  followTime = false,
) {
  const pass = trace.passes[passIndex] as Pass | undefined
  const words = trace.words[passIndex] ?? []
  const word = words[wordIndex]
  const token = word?.tokens[tokenIndex]
  const frame = token && pass?.map[token.frame]
  // Streaming instruments track the playhead during free playback. A pinned
  // token uses its original frame instead, independently of pass completion.
  const focus = followTime ? time : frame !== undefined ? frame * 0.04 : (word?.start ?? time)
  const feature = clamp(Math.floor(focus * 100 + 1e-6), Math.ceil(trace.duration * 100) - 1)
  const chunkIndex = Math.floor(feature / 32)
  const chunk = trace.chunks[chunkIndex]
  const vadIndex = clamp(Math.floor(focus / 0.032 + 1e-6), trace.vad.length - 1)
  const turn = trace.turns.filter((t) => t.at <= (followTime ? time : (pass?.at ?? time))).at(-1)
  return {
    trace,
    followTime,
    pass,
    passIndex,
    words,
    word,
    token,
    frame,
    focus,
    chunkIndex,
    chunk,
    vadIndex,
    feature,
    turn,
    time,
  }
}
export type Selection = ReturnType<typeof selection>
