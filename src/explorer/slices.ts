import {
  DURATION_LOGITS,
  JOINER_CHANNELS,
  POSITION_CHANNELS,
  QUANT_GROUP,
  QUERY_ROWS,
  models,
  type ExplorerLanguage,
} from './models.ts'
import { Tag, records } from './traceFormat.ts'

type Rows = Float32Array[]
export type ChunkSlice = {
  kind: 'chunk'
  spectra: Rows
  activations: Rows
  keys: Float32Array
  queries: Rows
  zapQueries?: Rows
  values: Float32Array
  greedy: Rows
}
export type PassSlice = {
  kind: 'pass'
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
export type Slice = ChunkSlice | PassSlice

// Both joiners start with three metadata fields, followed by previews of
// the audio, decoder and joint vectors, duration logits and token logits.
export const JOINER_HEADER = 3
export const DURATION_OFFSET = JOINER_HEADER + 3 * JOINER_CHANNELS
export const TOKEN_OFFSET = DURATION_OFFSET + DURATION_LOGITS

export function parseSlice(
  data: Float32Array,
  expected?: Slice['kind'],
  language?: ExplorerLanguage,
): Slice {
  const tags = new Map<Tag, Rows>()
  for (const { tag, row } of records(data)) {
    const rows = tags.get(tag)
    if (rows) rows.push(row)
    else tags.set(tag, [row])
  }
  function required(tag: Tag, count?: number, width?: number) {
    const rows = tags.get(tag)
    if (
      !rows ||
      (count !== undefined && rows.length !== count) ||
      (width !== undefined && rows.some((r) => r.length !== width))
    )
      throw Error('Missing or invalid trace rows for tag ' + tag)
    return rows
  }
  const kind = tags.has(Tag.Query) ? 'chunk' : 'pass'
  if (expected && kind !== expected) throw Error('Unexpected trace kind')
  const zap = kind === 'chunk' ? tags.has(Tag.ZapQuery) : tags.get(Tag.Stack)?.[0].length === 6
  const pack = zap ? 'vi' : 'en'
  if (language && language !== pack) throw Error('Unexpected trace model')
  const model = models[pack]
  function joiners(tag: Tag) {
    const rows = tags.get(tag) ?? []
    if (rows.some((row) => row.length !== TOKEN_OFFSET + model.logits))
      throw Error('Invalid joiner width')
    return rows
  }
  if (kind === 'chunk') {
    const { queryChannels, inputChannels } = model
    const queries = required(Tag.Query, QUERY_ROWS)
    const width = queries[0].length - queryChannels - POSITION_CHANNELS
    if (
      width < QUERY_ROWS ||
      width > model.maxKeys ||
      (!zap && width !== model.maxKeys) ||
      queries.some((q) => q.length !== queries[0].length)
    )
      throw Error('Invalid attention width')
    // Zipformer prepends the shared mask. Both store one key per row
    // and a relative-position vector for every possible query/key lag.
    const keySize =
      (zap ? 0 : width) + width * queryChannels + (width + QUERY_ROWS - 1) * POSITION_CHANNELS
    const values = required(Tag.Values, 1)[0]
    const channels = values[0]
    if (
      !Number.isInteger(channels) ||
      channels < 1 ||
      values.length !== 1 + channels * (width + QUERY_ROWS * (zap ? 3 : 1))
    )
      throw Error('Invalid attention values')
    return {
      kind,
      // The offline exporter omits spectra for its two padding-only chunks.
      spectra: tags.get(Tag.Spectrum) ?? [],
      activations: required(
        Tag.Activation,
        QUERY_ROWS,
        inputChannels * 2 + inputChannels / QUANT_GROUP,
      ),
      keys: required(Tag.Keys, 1, keySize)[0],
      queries,
      zapQueries: zap ? required(Tag.ZapQuery, QUERY_ROWS, 2 + queryChannels) : undefined,
      values,
      greedy: joiners(Tag.Greedy),
    }
  }
  const edges = required(Tag.Edge)
  const finals = required(Tag.Finals, 1)[0]
  // Expansion IDs start at 1. Each parent must precede its children so
  // lineage() always terminates, even with a malformed replay.
  if (
    !Number.isInteger(finals[0]) ||
    finals[0] < 1 ||
    finals[0] > edges.length ||
    edges.some(([parent], i) => !Number.isInteger(parent) || parent < 0 || parent > i)
  )
    throw Error('Invalid beam ancestry')
  return {
    kind,
    front: required(Tag.Front, 5),
    stacks: required(Tag.Stack, model.stacks, zap ? 6 : 5),
    layers: required(Tag.Layer),
    outputs: required(Tag.Output, model.stacks),
    down: required(Tag.Downsample, 1)[0],
    parents: joiners(Tag.Parent),
    merges: tags.get(Tag.Merge) ?? [],
    prunes: tags.get(Tag.Prune) ?? [],
    edges,
    finals,
  }
}
