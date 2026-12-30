export type Word = { text: string; start: number; end: number }
export type Recognition =
  | { type: 'partial'; open: Word[]; tail: Word[] }
  | { type: 'commit' | 'replace'; words: Word[] }
  | { type: 'eou'; at: number; p: number }
export type Update = {
  events: Recognition[]
  levels: number[]
  seconds: number
  compute: number
  done: boolean
}
export type Message =
  | ({ type: 'update' } & Update)
  | { type: 'ready' }
  | { type: 'progress'; percent: number }
  | { type: 'error'; message: string }

type Row = {
  at: number
  label: 'Prediction' | 'Revision' | 'Final' | 'Pause'
  before: string
  after: string
}
export const empty = () => ({
  levels: [] as number[],
  final: [] as Word[],
  predicted: [] as Word[],
  rows: [] as Row[],
  seconds: 0,
  compute: 0,
  revisions: 0,
  predictions: 0,
  first: 0,
})
export type Session = ReturnType<typeof empty>
export const phrase = (words: Word[]) => words.map((w) => w.text).join(' ')

// Compare only the changing phrase. An appended word isn't a correction.
// Ignore unchanged words on both sides of the edit, including on finalization.
export function diff(old: Word[], next: Word[]) {
  let left = 0,
    a = old.length,
    b = next.length
  while (left < a && left < b && old[left].text === next[left].text) left++
  while (a > left && b > left && old[a - 1].text === next[b - 1].text) {
    a--
    b--
  }
  return {
    before: phrase(old.slice(left, a)),
    after: phrase(next.slice(left, b)),
    inserted: left < old.length && left === a && b > left,
  }
}

export function update(prev: Session, m: Update): Session {
  const s = { ...prev, seconds: m.seconds, compute: m.compute }
  function log(label: Row['label'], before: string, after: string) {
    s.rows = [{ label, at: m.seconds, before, after }, ...s.rows.slice(0, 199)]
  }
  if (m.levels.length) s.levels = prev.levels.concat(m.levels)
  for (const event of m.events) {
    if (event.type === 'eou') {
      log('Pause', '', Math.round(event.p * 100) + '% end-of-turn probability')
      continue
    }
    const partial = event.type === 'partial'
    const next = partial ? [...event.open, ...event.tail] : event.words
    const old = event.type === 'replace' ? [...s.final, ...s.predicted] : s.predicted
    const { before, after, inserted } = diff(old, next)
    if (!s.first && next.length) s.first = m.seconds
    if (before || inserted) {
      log('Revision', before, after)
      s.revisions++
    }
    if (partial) {
      s.predicted = next
      if (before || after) s.predictions++
      if (!before && !inserted && after) log('Prediction', '', after)
    } else {
      s.final = event.type === 'replace' ? next : [...s.final, ...next]
      s.predicted = []
      if (next.length) log('Final', '', phrase(next))
    }
  }
  return s
}
