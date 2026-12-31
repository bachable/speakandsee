import { BEAM_WIDTH, FFT_SIZE, MEL_BANDS, WINDOW_SAMPLES } from '../model.ts'
import { PREVIEW_CHANNELS } from './models.ts'
import type { Token } from './trace.ts'

// Wire values from scripts/trace/{numerics,live,zapformer}.patch. IDs 6–17
// are reserved for the earlier benchmark probes. Never renumber these.
export const TraceMode = { Stock: 0, Overview: 3, Pass: 4, Chunk: 5 } as const
export type TraceMode = (typeof TraceMode)[keyof typeof TraceMode]

export const Tag = {
  Vad: 1,
  Mel: 2,
  Chunk: 3,
  Pass: 4,
  Emission: 5,
  PassScore: 18,
  WinningToken: 19,
  StreamToken: 20,
  Attention: 21,
  Window: 22,
  Filter: 23,
  Spectrum: 24,
  Projection: 25,
  Activation: 26,
  Keys: 27,
  Query: 28,
  Values: 29,
  Front: 30,
  Stack: 31,
  Layer: 32,
  Output: 33,
  Downsample: 34,
  Parent: 35,
  Merge: 36,
  Prune: 37,
  Vocabulary: 38,
  Greedy: 39,
  Edge: 40,
  Finals: 41,
  Classifier: 42,
  Hidden: 43,
  Context: 44,
  TurnHead: 45,
  TurnCheck: 46,
  TurnDecision: 47,
  Word: 48,
  Commit: 49,
  StreamSkipped: 50,
  Deferred: 51,
  SilenceTimeout: 52,
  ZapQuery: 53,
} as const
export type Tag = (typeof Tag)[keyof typeof Tag]
const known = new Set<number>(Object.values(Tag))

// Fixed-width records, in float32 elements. Tensor widths depend on the pack
// and are checked by the chunk/pass decoders after collecting the rows.
const widths: Partial<Record<Tag, number>> = {
  [Tag.Vad]: 4, // probability, state, enter and leave thresholds
  [Tag.Chunk]: 1,
  [Tag.Emission]: 3, // frame, token, log probability
  [Tag.PassScore]: 2,
  [Tag.StreamToken]: 3, // token, frame, log probability
  [Tag.Window]: WINDOW_SAMPLES,
  [Tag.Spectrum]: 1 + FFT_SIZE / 2, // mean followed by bin powers
  [Tag.Merge]: 5,
  [Tag.Edge]: 8, // parent, frame, round, token, advance, token/advance/total log scores
  [Tag.TurnCheck]: 5,
  [Tag.TurnDecision]: 2,
  [Tag.Commit]: 2,
  [Tag.StreamSkipped]: 1,
  [Tag.Deferred]: 1,
  [Tag.SilenceTimeout]: 2,
}

// One drain or saved shard is a sequence of [tag, length, ...payload].
// Keep row views on the original buffer so decoding never copies tensors.
export function* records(batch: Float32Array) {
  for (let i = 0; i < batch.length;) {
    const tag = batch[i++] as Tag
    const n = batch[i++]
    if (!known.has(tag)) throw Error('Unknown trace tag ' + tag)
    const width = widths[tag]
    if (
      !Number.isInteger(n) ||
      n < 1 ||
      i + n > batch.length ||
      (width !== undefined && n !== width) ||
      (tag === Tag.Mel && (n - 1) % MEL_BANDS !== 0) ||
      (tag === Tag.Pass && n < 2) ||
      (tag === Tag.Word && n < 4)
    )
      throw Error('Invalid trace length for tag ' + tag)
    yield { tag, row: batch.subarray(i, i + n) }
    i += n
  }
}

// Tag 19 carries a four-field header, one (token, advance, score) per
// candidate and the encoder preview. Tag 5 supplies the winning logp later.
export function decodeWinningToken(row: Float32Array): Token {
  const [id, frame, jump, durationLogp] = row
  const header = 4,
    stride = 3
  const channels = header + BEAM_WIDTH * stride
  if (row.length !== channels + PREVIEW_CHANNELS) throw Error('Invalid winning token')
  const choices: Token['choices'] = []
  for (let j = header; j < channels; j += stride) choices.push([row[j], row[j + 1], row[j + 2]])
  return {
    id,
    frame,
    jump,
    durationLogp,
    choices,
    logp: NaN,
    channels: [...row.subarray(channels)],
  }
}

export function decodeTurnHead(row: Float32Array) {
  const [n, logit, denominator, pooled, last, decoder, ...data] = row
  if (!Number.isInteger(n) || n <= 0 || data.length !== 3 * n) throw Error('Invalid turn head')
  return {
    logit,
    denominator,
    pooled,
    last,
    decoder,
    scores: data.slice(0, n),
    exps: data.slice(n, 2 * n),
    values: data.slice(2 * n),
  }
}
