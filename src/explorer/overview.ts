import type { Recognition } from '../recognition'
import { records, sampleLimit, type ExplorerLanguage } from './runtime.ts'
import { tokenGroups, type Token, type Trace, type TracedWord } from './trace.ts'

// Append each transferred drain once. The plots read views into fixed storage.
// Pass and word ordinals come from Rust before filtering, never a text search.
export function overview(
  vocab: string[],
  detail: NonNullable<Trace['mic']>['detail'],
  language: ExplorerLanguage = 'en',
) {
  const pcm = new Float32Array(sampleLimit)
  const mel = new Float32Array((sampleLimit / 160 + 101) * 80)
  // Zapformer slides over at most 304 mel frames (148 padded encoder rows).
  const maxKeys = language === 'vi' ? 148 : 144
  const attention = new Float32Array(Math.ceil(mel.length / 80 / 32) * 16 * maxKeys)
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
    const at = samples / 16000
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
    let head: number[] = [],
      context: number[] = [],
      hidden: number[] = []
    for (const { tag, row } of records(batch)) {
      const pass = trace.passes.at(-1)!
      switch (tag) {
        case 1:
          trace.vad.push([row[0], row[1], row[2], row[3]])
          break
        case 2:
          if (features !== row[0] * 80) throw Error('Feature gap')
          mel.set(row.subarray(1), features)
          features += row.length - 1
          break
        case 3:
          trace.chunks.push({ at, offset: weights, tokens: [] })
          break
        case 4:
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
        case 18:
          ;[pass.rows, pass.score] = row
          break
        case 19: {
          const [id, frame, jump, durationLogp] = row
          const choices: Token['choices'] = []
          for (let j = 4; j < 16; j += 3) choices.push([row[j], row[j + 1], row[j + 2]])
          pass.tokens.push({
            id,
            frame,
            jump,
            durationLogp,
            choices,
            logp: NaN,
            channels: [...row.subarray(16)],
          })
          break
        }
        case 5: {
          const t = pass.tokens[token++]
          if (t.id !== row[1] || t.frame !== row[0]) throw Error('Winning path mismatch')
          t.logp = row[2]
          break
        }
        case 20:
          trace.chunks.at(-1)!.tokens.push([row[0], row[1], row[2]])
          break
        case 21: {
          const chunk = trace.chunks.at(-1)!
          chunk.keys ??= row.length
          if (!row.length || row.length !== chunk.keys || row.length > maxKeys)
            throw Error('Invalid attention width')
          attention.set(row, weights)
          weights += row.length
          break
        }
        case 22:
          trace.window = [...row]
          break
        case 23:
          trace.filters.push([...row])
          break
        case 25:
          trace.projection.push([...row])
          break
        case 38:
          if (!trace.ids.length) trace.ids = [...row]
          break
        case 42:
          trace.classifier = [...row]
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
          const [from, , quiet, finish, p] = row
          const [n, logit, denominator, pooled, last, decoder, ...data] = head
          const previous = trace.checks.at(-1)
          if (previous?.action === 'pending') {
            previous.action = finish ? 'finish' : 'recheck'
            previous.resolved = at
          }
          trace.checks.push({
            from: from / 16000,
            at,
            quiet,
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
            action: finish ? 'finish' : 'pending',
            resolved: at,
          })
          break
        }
        case 47:
          Object.assign(trace.checks.at(-1)!, { action: row[1] ? 'end' : 'resume', resolved: at })
          break
        case 48: {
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
        case 49: {
          const shown = commits[commit++]
          const word = origins[row[0] - 1]?.get(row[1])
          const final = { ...shown, start: Math.min(shown.start, at), end: Math.min(shown.end, at) }
          trace.committed.push(
            word ? Object.assign(word, final) : { ...final, pass: -1, tokens: [] },
          )
          break
        }
        case 50:
          trace.mic!.skippedAt = at
          break
        case 51:
          trace.mic!.deferred++
          break
        case 52:
          trace.mic!.timeouts.push({ at, quiet: row[1] })
          break
        default:
          throw Error('Unexpected trace tag ' + tag)
      }
    }
    const last = trace.chunks.at(-1)
    if (commit !== commits.length || (last && weights !== last.offset! + 16 * last.keys!))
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
