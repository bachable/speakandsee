import { MEL_BANDS, MEL_FRAMES_PER_SECOND, MEL_HOP_SAMPLES, SAMPLE_RATE_HZ } from '../model.ts'
import { CHUNK_FRAMES, QUERY_ROWS, models } from './models.ts'
import { Tag, decodeTurnHead, decodeWinningToken, records } from './traceFormat.ts'
import type { Recognition } from '../recognition'
import { sampleLimit, type ExplorerLanguage } from './runtime.ts'
import { tokenGroups, type Token, type Trace, type TracedWord } from './trace.ts'

// Append each transferred drain once. The plots read views into fixed storage.
// Pass and word ordinals come from Rust before filtering, never a text search.
export function overview(
  vocab: string[],
  detail: NonNullable<Trace['mic']>['detail'],
  language: ExplorerLanguage = 'en',
) {
  const pcm = new Float32Array(sampleLimit)
  // Stream::finish adds one second of zeros in these packs. Reserve an
  // extra frame for a partial final hop.
  const frames = sampleLimit / MEL_HOP_SAMPLES + MEL_FRAMES_PER_SECOND + 1
  const mel = new Float32Array(frames * MEL_BANDS)
  const maxKeys = models[language].maxKeys
  const attention = new Float32Array(Math.ceil(frames / CHUNK_FRAMES) * QUERY_ROWS * maxKeys)
  const trace: Trace = {
    language,
    passes: [],
    words: [],
    events: [],
    committed: [],
    chunks: [],
    vad: [],
    turns: [],
    checks: [],
    shards: {},
    filters: [],
    window: [],
    projection: [],
    classifier: [],
    ids: [],
    vocab,
    pcm,
    mel,
    attention,
    duration: 0,
    mic: { timeouts: [], ticks: 0, deferred: 0, detail },
  }
  const origins: Map<number, TracedWord>[] = []
  const decoder = new TextDecoder()
  let features = 0,
    weights = 0
  let groups: Token[][] | undefined
  function append(batch: Float32Array, raw: string, samples: number, ticks: number) {
    const at = samples / SAMPLE_RATE_HZ
    const events: Recognition[] = JSON.parse(raw)
    const commits = events.flatMap((e) => (e.type === 'commit' ? e.words : []))
    let commit = 0,
      token = 0
    trace.duration = at
    trace.mic!.ticks = ticks
    for (const e of events) {
      trace.events.push({ ...e, at })
      if (e.type === 'eou') trace.turns.push({ ...e, at })
    }
    let head: ReturnType<typeof decodeTurnHead> | undefined,
      context: number[] = [],
      hidden: number[] = []
    for (const { tag, row } of records(batch)) {
      const pass = trace.passes.at(-1)!
      switch (tag) {
        case Tag.Vad:
          trace.vad.push([row[0], row[1], row[2], row[3]])
          break
        case Tag.Mel:
          if (features !== row[0] * MEL_BANDS) throw Error('Feature gap')
          mel.set(row.subarray(1), features)
          features += row.length - 1
          break
        case Tag.Chunk:
          trace.chunks.push({ at, offset: weights, tokens: [] })
          break
        case Tag.Pass:
          trace.passes.push({
            at,
            final: !!row[1],
            map: [...row.subarray(2)],
            tokens: [],
            rows: 0,
            score: 0,
          })
          trace.words.push([])
          origins.push(new Map())
          groups = undefined
          token = 0
          break
        case Tag.PassScore:
          ;[pass.rows, pass.score] = row
          break
        case Tag.WinningToken:
          pass.tokens.push(decodeWinningToken(row))
          break
        case Tag.Emission: {
          const t = pass.tokens[token++]
          if (t.id !== row[1] || t.frame !== row[0]) throw Error('Winning path mismatch')
          t.logp = row[2]
          break
        }
        case Tag.StreamToken:
          trace.chunks.at(-1)!.tokens.push([row[0], row[1], row[2]])
          break
        case Tag.Attention: {
          const chunk = trace.chunks.at(-1)!
          chunk.keys ??= row.length
          if (!row.length || row.length !== chunk.keys || row.length > maxKeys)
            throw Error('Invalid attention width')
          attention.set(row, weights)
          weights += row.length
          break
        }
        case Tag.Window:
          trace.window = [...row]
          break
        case Tag.Filter:
          trace.filters.push([...row])
          break
        case Tag.Projection:
          trace.projection.push([...row])
          break
        case Tag.Vocabulary:
          if (!trace.ids.length) trace.ids = [...row]
          break
        case Tag.Classifier:
          trace.classifier = [...row]
          break
        case Tag.Hidden:
          hidden = [...row]
          break
        case Tag.Context:
          context = [...row]
          break
        case Tag.TurnHead:
          head = decodeTurnHead(row)
          break
        case Tag.TurnCheck: {
          const [from, , quiet, finish, p] = row
          if (!head || !context.length || !hidden.length) throw Error('Incomplete turn check')
          const previous = trace.checks.at(-1)
          if (previous?.action === 'pending') {
            previous.action = finish ? 'finish' : 'recheck'
            previous.resolved = at
          }
          trace.checks.push({
            from: from / SAMPLE_RATE_HZ,
            at,
            quiet,
            p,
            hidden,
            rows: context[0],
            history: context.slice(1),
            ...head,
            action: finish ? 'finish' : 'pending',
            resolved: at,
          })
          head = undefined
          break
        }
        case Tag.TurnDecision:
          Object.assign(trace.checks.at(-1)!, { action: row[1] ? 'end' : 'resume', resolved: at })
          break
        case Tag.Word: {
          const [source, index, start, end] = row
          const current = source === trace.passes.length
          groups ??= tokenGroups(pass.tokens, vocab)
          const word = {
            pass: trace.passes.length - 1,
            start: Math.min(start, at),
            end: Math.min(end, at),
            text: decoder.decode(Uint8Array.from(row.subarray(4))),
            tokens: current ? groups[index] : [],
          }
          if (!word.tokens) throw Error('Missing token group')
          trace.words.at(-1)!.push(word)
          if (current) origins.at(-1)!.set(index, word)
          break
        }
        case Tag.Commit: {
          const shown = commits[commit++]
          const word = origins[row[0] - 1]?.get(row[1])
          const final = { ...shown, start: Math.min(shown.start, at), end: Math.min(shown.end, at) }
          trace.committed.push(
            word ? Object.assign(word, final) : { ...final, pass: -1, tokens: [] },
          )
          break
        }
        case Tag.StreamSkipped:
          trace.mic!.skippedAt = at
          break
        case Tag.Deferred:
          trace.mic!.deferred++
          break
        case Tag.SilenceTimeout:
          trace.mic!.timeouts.push({ at, quiet: row[1] })
          break
        default:
          throw Error('Unexpected trace tag ' + tag)
      }
    }
    const last = trace.chunks.at(-1)
    if (commit !== commits.length || (last && weights !== last.offset! + QUERY_ROWS * last.keys!))
      throw Error('Incomplete overview')
    return {
      ...trace,
      pcm: pcm.subarray(0, samples),
      mel: mel.subarray(0, features),
      attention: attention.subarray(0, weights),
    }
  }
  return { pcm, append }
}
