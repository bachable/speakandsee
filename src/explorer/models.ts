// Shape of the first streaming attention head and full-context encoder in
// the pinned English Zipformer and Vietnamese Zapformer packs.
export const models = {
  en: {
    maxKeys: 144,
    queryChannels: 32,
    inputChannels: 192,
    stacks: 6,
    logits: 1056,
    classifierWidth: 196,
  },
  vi: { maxKeys: 148, queryChannels: 48, inputChannels: 256, stacks: 4, logits: 2080 },
} as const
export type ExplorerLanguage = keyof typeof models

export const CHUNK_FRAMES = 32 // 10 ms mel frames
export const QUERY_ROWS = CHUNK_FRAMES / 2
export const HISTORY_ROWS = models.en.maxKeys - QUERY_ROWS
export const POSITION_CHANNELS = 4
export const QUANT_GROUP = 64
export const OMITTED_TOKEN = 12 // TinyASR words() excludes this token in both packs
export const PREVIEW_CHANNELS = 64
export const JOINER_CHANNELS = 8 // first channels recorded from each projected vector
export const DURATION_LOGITS = 5

// The walkthrough is pinned to sample.wav and its saved clock. The WAV
// includes a LIST metadata chunk before the signed 16-bit mono PCM.
export const englishSample = {
  duration: 16,
  pcmOffset: 78,
  correction: { before: 'Stockham', after: 'Stockholm' },
}
