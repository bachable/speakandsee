import { test } from 'node:test'
import assert from 'node:assert/strict'
import { empty, update, phrase, type Recognition } from '../src/recognition.ts'
const words = (s: string) => s.split(' ').map((text) => ({ text, start: 0, end: 1 }))
const partial = (s: string): Recognition => ({ type: 'partial', open: [], tail: words(s) })
const run = (...events: Recognition[]) =>
  update(empty(), { seconds: 1, compute: 3, events, levels: [], done: false })

test('appending, duplicate predictions and unchanged commits are not revisions', () => {
  const s = run(partial('The'), partial('The station'), partial('The station'), {
    type: 'commit',
    words: words('The station'),
  })
  assert.equal(s.revisions, 0)
  assert.equal(s.predictions, 2)
  assert.equal(s.predicted.length, 0)
  assert.equal(phrase(s.final), 'The station')
})
test('a change at commit is kept with the common prefix and suffix removed', () => {
  const s = run(
    partial('The early plane arrived'),
    { type: 'commit', words: words('The early train arrived') },
    partial('in Stockholm'),
  )
  assert.equal(s.revisions, 1)
  assert.deepEqual(s.rows[2], { label: 'Revision', at: 1, before: 'plane', after: 'train' })
  assert.equal(phrase(s.predicted), 'in Stockholm')
})
test('deletions, insertions and punctuation changes are visible', () => {
  const s = run(partial('We go'), partial('We can go'), partial('We go'), partial('We go.'))
  assert.equal(s.revisions, 3)
  assert.equal(s.rows[1].before, 'can')
  assert.equal(s.rows[1].after, '')
  assert.equal(s.rows[2].after, 'can')
})
test('event log stays bounded without dropping totals', () => {
  const s = run(...Array.from({ length: 400 }, (_, i) => partial(String(i))))
  assert.equal(s.rows.length, 200)
  assert.equal(s.predictions, 400)
  assert.equal(s.revisions, 399)
})

test('audio levels remain in capture order across predictions and finalization', () => {
  const first = update(empty(), {
    seconds: 0.02,
    compute: 1,
    levels: [0.1, 0.2],
    events: [],
    done: false,
  })
  const next = update(first, {
    seconds: 0.04,
    compute: 2,
    levels: [0.3, 0.4],
    events: [partial('Hi')],
    done: false,
  })
  const final = update(next, {
    seconds: 0.04,
    compute: 3,
    levels: [],
    events: [{ type: 'commit', words: words('Hi.') }],
    done: true,
  })
  assert.deepEqual(first.levels, [0.1, 0.2])
  assert.deepEqual(final.levels, [0.1, 0.2, 0.3, 0.4])
  assert.deepEqual(empty().levels, [])
})
