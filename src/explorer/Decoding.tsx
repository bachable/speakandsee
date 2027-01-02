import { BEAM_WIDTH, PACKET_MS } from '../model'
import { OMITTED_TOKEN, DURATION_LOGITS, JOINER_CHANNELS } from './models'
import type { ChunkSlice, PassSlice } from './slices'
import { useState, useRef } from 'react'
import { Range, Readout, Table, fmt } from './Instruments'
import { quantizedDot, history, joiner, lineage, logSumExp, sum } from './numerics'
import { clamp, seconds, type Selection, type Trace } from './trace'

export const piece = (trace: Trace, id: number) =>
  id === 0 ? 'Blank' : id === OMITTED_TOKEN && trace.language === 'en' ? 'EOU' : trace.vocab[id]
const text = (trace: Trace, ids: number[]) =>
  ids
    .map((id) => piece(trace, id))
    .join('')
    .replaceAll('▁', ' ')
    .trim() || 'Empty history'

function Joiner({
  trace,
  row,
  id,
  jump,
  greedy = false,
}: {
  trace: Trace
  row: Float32Array
  id: number
  jump: number
  greedy?: boolean
}) {
  const [index, set] = useState(0),
    [rank, choose] = useState<number>()
  const j = joiner(row)
  const order = j.logits.map((_, i) => i).sort((a, b) => j.logits[b] - j.logits[a])
  const selected = trace.ids.indexOf(id)
  const i = rank === undefined ? selected : order[rank]
  const p = j.logits[i] - j.tokenZ
  return (
    <details>
      <summary>Joiner and both logit vectors</summary>
      <Range label="Joint channel" value={index} max={JOINER_CHANNELS - 1} set={set} />
      <Readout
        rows={[
          ['Projected audio', fmt(j.audio[index])],
          ['Projected history', fmt(j.decoder[index])],
          ['tanh(audio + history)', fmt(Math.tanh(j.audio[index] + j.decoder[index]))],
          ['Captured joint', fmt(j.joint[index])],
        ]}
      />
      <p>
        First eight joint channels. The model scores {trace.ids.length.toLocaleString('en-US')}{' '}
        tokens and five frame advances separately.
      </p>
      <Table
        labels={['Token', 'Logit', 'Derived log p']}
        active={order.indexOf(selected)}
        rows={Array.from(order.slice(0, 5), (k) => [
          piece(trace, trace.ids[k]),
          fmt(j.logits[k]),
          fmt(j.logits[k] - j.tokenZ),
        ])}
      />
      <Range label="Rank index" max={order.length - 1} value={order.indexOf(i)} set={choose} />
      <Readout
        rows={[
          ['Token ' + trace.ids[i], piece(trace, trace.ids[i])],
          ['Captured logit', fmt(j.logits[i])],
          ['ln Σ exp(logit)', fmt(j.tokenZ)],
          ['Difference · log p', fmt(p)],
          ['Derived probability', fmt(Math.exp(p))],
        ]}
      />
      <Table
        labels={['Advance', 'Logit', 'Derived log p']}
        active={jump}
        rows={Array.from(j.durations, (v, d) => ['+' + d, fmt(v), fmt(v - j.durationZ)])}
      />
      <p>
        Duration log normalizer {fmt(j.durationZ)}.{' '}
        {greedy
          ? 'Greedy picks the largest allowed logit in each vector.'
          : 'The beam ranks token and advance pairs together.'}{' '}
        A blank must advance.
      </p>
    </details>
  )
}

type Props = { s: Selection; slice: PassSlice }
export function Greedy({ s, slice }: { s: Selection; slice: ChunkSlice }) {
  const [step, choose] = useState<number>()
  const { trace, chunkIndex } = s
  const rows = slice.greedy
  if (!rows.length) return <p>No decisions in this chunk.</p>
  const i =
    step === undefined
      ? Math.max(
          0,
          rows.findIndex((r) => r[1] !== 0),
        )
      : clamp(step, rows.length - 1)
  const row = rows[i],
    [frame, id, jump] = row
  const prior = trace.chunks
    .slice(0, chunkIndex)
    .flatMap((c) => c.tokens.map((t) => t[0]))
    .concat(
      rows
        .slice(0, i)
        .map((r) => r[1])
        .filter(Boolean),
    )
  return (
    <>
      <b>
        Chunk {chunkIndex + 1} · emitted at {seconds(s.chunk.at)}
      </b>
      <Table
        labels={['Frame', 'Piece', 'Advance', 'Next']}
        active={i}
        rows={rows.map(([f, t, d], n) => [
          f,
          <button onClick={() => choose(n)} aria-pressed={i === n}>
            {piece(trace, t)}
          </button>,
          '+' + d,
          f + d,
        ])}
      />
      <Range label="Decision" value={i} set={choose} max={rows.length - 1} />
      <p>
        {id ? 'Emit ' + piece(trace, id) + '.' : 'Blank keeps the history unchanged.'}{' '}
        {jump
          ? 'Move to frame ' + (frame + jump) + '.'
          : 'Stay on this frame for another decision.'}
      </p>
      {id !== 0 && (
        <p>
          Captured token log p {fmt(s.chunk.tokens[rows.slice(0, i).filter((r) => r[1]).length][2])}
        </p>
      )}
      <details>
        <summary>Streaming history</summary>
        {text(trace, prior)}
      </details>
      <Joiner key={i} {...{ trace, row, id, jump }} greedy />
    </>
  )
}

function Search({ s, slice }: Props) {
  const { trace, token, pass } = s
  const path = lineage(slice, slice.finals[0])
  const [picked, select] = useState<number>()
  const pathPanel = useRef<HTMLDetailsElement>(null)
  const current = useRef<HTMLElement>(null)
  const emission = path.filter((i) => slice.edges[i - 1][3])[pass!.tokens.indexOf(token)]
  const selected = picked ?? emission ?? path[0]
  const [parent, frame, round, id, jump, lt, ld, raw] = slice.edges[selected - 1]
  const siblings = BEAM_WIDTH * Math.floor((selected - 1) / BEAM_WIDTH)
  const pruned = slice.prunes.find((r) => r.some((v, i) => i >= 3 && i % 2 === 1 && v === selected))
  const incoming = slice.merges.filter(([i]) => i === selected)
  const joined = slice.merges.find(([, i]) => i === selected)
  const parentScore = parent
    ? (slice.merges.filter(([i]) => i === parent).at(-1)?.[4] ?? slice.edges[parent - 1][7])
    : 0
  const dropped = pruned?.some((v, i) => i >= 3 + 2 * pruned[2] && i % 2 === 1 && v === selected)
  const cut = joined
    ? 'Merged into #' + joined[0]
    : dropped
      ? 'Pruned'
      : path.includes(selected)
        ? 'Winning path'
        : 'Alternative'
  const [merge, pickMerge] = useState<number>()
  const [prune, pickPrune] = useState<number>()
  const nearest = (rows: Float32Array[], by: (r: Float32Array) => number) =>
    rows.reduce(
      (best, r, i) => (Math.abs(by(r) - frame) < Math.abs(by(rows[best]) - frame) ? i : best),
      0,
    )
  const mi =
    merge ??
    (incoming.length
      ? slice.merges.indexOf(incoming[0])
      : joined
        ? slice.merges.indexOf(joined)
        : nearest(slice.merges, (r) => slice.edges[r[1] - 1][1]))
  const pi = prune ?? (pruned ? slice.prunes.indexOf(pruned) : nearest(slice.prunes, (r) => r[0]))
  const m = slice.merges[mi],
    p = slice.prunes[pi]
  function choose(i: number) {
    select(i)
    pickMerge(undefined)
    pickPrune(undefined)
  }
  function inspect(i: number) {
    choose(i)
    pathPanel.current!.open = true
    current.current!.focus()
    current.current!.scrollIntoView({ block: 'center' })
  }
  const link = (i: number) => (
    <button className="trace-link" aria-pressed={i === selected} onClick={() => inspect(i)}>
      #{i}
    </button>
  )
  const destination = (i: number) => {
    const [, f, r, , d] = slice.edges[i - 1]
    const to = f + (r === 5 && d === 0 ? 1 : d)
    return to >= pass!.rows ? 'the finished list' : 'frame ' + to
  }
  const branch = (i: number) => {
    const [, f, , t, d] = slice.edges[i - 1]
    return (
      <span>
        {link(i)} {piece(trace, t)} · {f} + {d}
      </span>
    )
  }
  const pathIndex = path.indexOf(selected)
  return (
    <>
      <details ref={pathPanel}>
        <summary>Follow the search path</summary>
        <p>
          {path.length} winning steps, including blanks. Choose a step or follow a branch by its ID.
        </p>
        <div className="token-list purple">
          {path.map((i) => (
            <button key={i} aria-pressed={selected === i} onClick={() => choose(i)}>
              {piece(trace, slice.edges[i - 1][3])} +{slice.edges[i - 1][4]}
            </button>
          ))}
        </div>
        <Range label="Branch ID" min={1} value={selected} max={slice.edges.length} set={choose} />
        <b ref={current} tabIndex={-1}>
          #{selected} · {piece(trace, id)} · {cut}
        </b>
        <p>
          Frame {frame}, round {round}.{' '}
          {jump
            ? 'Jump to ' + (frame + jump) + '.'
            : round === 5
              ? 'Zero duration at the round limit forces a one-frame advance.'
              : 'Stay for another round.'}{' '}
          {pathIndex >= 0 ? 'Step ' + (pathIndex + 1) + ' on the winning path.' : ''}
        </p>
        <p>{text(trace, history(slice, selected))}</p>
        <Readout
          rows={[
            ['Parent', parent ? link(parent) : 'Root'],
            ['Parent log score', fmt(parentScore)],
            ['Token log p', fmt(lt)],
            ['Advance log p', fmt(ld)],
            ['Recomputed sum', fmt(parentScore + lt + ld)],
            ['Captured score', fmt(raw)],
            ['After ' + incoming.length + ' merges', fmt(incoming.at(-1)?.[4] ?? raw)],
          ]}
        />
        <Table
          labels={['Sibling', 'Piece', 'Jump', 'Score']}
          active={selected - siblings - 1}
          rows={slice.edges
            .slice(siblings, siblings + BEAM_WIDTH)
            .map((e, i) => [link(siblings + i + 1), piece(trace, e[3]), e[4], fmt(e[7])])}
        />
        <details>
          <summary>Completed paths</summary>
          <p>
            Final winner #{slice.finals[0]} · log score {fmt(pass!.score)}.{' '}
            {trace.language === 'vi'
              ? 'Token 12 is omitted from the display.'
              : 'EOU is token 12, separate from the pause classifier.'}
          </p>
          <Table
            labels={['Last branch', 'Log score']}
            rows={Array.from({ length: (slice.finals.length - 1) / 2 }, (_, i) => [
              link(slice.finals[2 * i + 1]),
              fmt(slice.finals[2 * i + 2]),
            ])}
          />
        </details>
      </details>
      <details>
        <summary>Beam merges ({slice.merges.length})</summary>
        {m ? (
          <>
            <Range label="Merge index" max={slice.merges.length - 1} value={mi} set={pickMerge} />
            {m[0] !== selected && m[1] !== selected && (
              <p>This merge involves other branches in the same pass.</p>
            )}
            <p>Both branches reach {destination(m[1])} with identical token IDs.</p>
            <div className="merge-pair">
              <div>
                {branch(m[0])}
                <b>{fmt(m[2])}</b>
              </div>
              <div>
                {branch(m[1])}
                <b>{fmt(m[3])}</b>
              </div>
            </div>
            <div className="merge-total">
              ↓ &nbsp; #{m[0]} combined score <b>{fmt(m[4])}</b>
            </div>
            <p>{text(trace, history(slice, m[0]))}</p>
            <details>
              <summary>Compare histories and log addition</summary>
              <p>
                #{m[0]} · {history(slice, m[0]).join(' ') || '∅'}
                <br />#{m[1]} · {history(slice, m[1]).join(' ') || '∅'}
              </p>
              <Readout
                rows={[
                  ['a = larger score', fmt(Math.max(m[2], m[3]))],
                  ['b = smaller score', fmt(Math.min(m[2], m[3]))],
                  ['a + ln(1 + exp(b − a))', fmt(logSumExp([m[2], m[3]]))],
                  ['Captured merge', fmt(m[4])],
                ]}
              />
              <p>
                The existing branch keeps its token times. Its accumulated score includes the
                incoming probability.
              </p>
            </details>
          </>
        ) : (
          <p>No merges in this pass.</p>
        )}
      </details>
      <details>
        <summary>Pruning ({slice.prunes.length})</summary>
        {p ? (
          <>
            <Range label="Prune index" value={pi} max={slice.prunes.length - 1} set={pickPrune} />
            <p>
              Frame {p[0]}, round {p[1]}. Keep the {p[2]} highest scores. The remaining rows are in
              engine order.
            </p>
            <Table
              labels={['Branch', 'Score', 'Decision']}
              rows={Array.from({ length: (p.length - 3) / 2 }, (_, i) => [
                link(p[3 + 2 * i]),
                fmt(p[4 + 2 * i]),
                i < p[2] ? 'Keep' : 'Drop',
              ])}
            />
          </>
        ) : (
          <p>No pruning in this pass.</p>
        )}
      </details>
    </>
  )
}

export function Beam({ s, slice }: Props) {
  const { trace, token, pass } = s
  const index = pass!.tokens.indexOf(token)
  const key = s.passIndex + '-' + index
  const row = slice.parents[index]
  return (
    <>
      {token && row && (
        <>
          <details>
            <summary>Calculate the winning choice</summary>
            <p>
              Parent {row[2]} · round {row[1]} ·{' '}
              {text(
                trace,
                pass!.tokens.slice(0, index).map((t) => t.id),
              )}
            </p>
            <Readout
              rows={[
                ['Parent log score', fmt(row[0])],
                ['Token log p', fmt(token.logp)],
                ['Advance log p', fmt(token.durationLogp)],
                ['Recomputed sum', fmt(row[0] + token.logp + token.durationLogp)],
                [
                  'Captured choice',
                  fmt(token.choices.find(([id, d]) => id === token.id && d === token.jump)![2]),
                ],
              ]}
            />
            <p>
              Only four of {(trace.ids.length * DURATION_LOGITS - 1).toLocaleString('en-US')} legal
              pairs from this parent survive. The full sequence finishes at {fmt(pass!.score)} after
              later steps and merges.
            </p>
          </details>
          <Joiner key={key} trace={trace} row={row} id={token.id} jump={token.jump} />
        </>
      )}
      <Search key={'path' + key} {...{ s, slice }} />
    </>
  )
}

export function Turns({
  s,
  seek,
  choosePass,
}: {
  s: Selection
  seek: (t: number) => void
  choosePass: (i: number) => void
}) {
  const { checks } = s.trace
  const [slot, pick] = useState<number>()
  const i = Math.max(
    0,
    s.trace.turns.findIndex((t) => t === s.turn),
  )
  const c = checks[i],
    n = c.scores.length
  const j = slot === undefined ? c.scores.indexOf(Math.max(...c.scores)) : clamp(slot, n - 1)
  const weights = c.exps.map((v) => v / c.denominator)
  const classifier = quantizedDot(s.trace.classifier, new Float32Array(c.hidden))
  const commit = s.trace.passes.findIndex((p) => p.final && p.at === c.resolved)
  return (
    <>
      <b>
        {s.turn ? 'Last check' : 'First upcoming check'} · {seconds(c.at)}
      </b>
      <p>
        {c.quiet * PACKET_MS} ms of quiet. The score was <b>{(c.p * 100).toFixed(3)}%</b>,{' '}
        {c.p > 0.5 ? 'above' : 'below'} the 50% threshold.{' '}
        {c.action === 'finish'
          ? 'Recording ended at '
          : c.action === 'end'
            ? 'Silence continued and TinyASR committed at '
            : c.action === 'recheck'
              ? 'TinyASR checked again at '
              : 'Speech resumed at '}
        {seconds(c.resolved)}.
      </p>
      <details>
        <summary>End-of-turn calculation</summary>
        <p>
          A separate pass over {seconds(c.from)} to {seconds(c.at)} used the last {n} of {c.rows}{' '}
          encoder frames and a greedy history without token 12.
        </p>
        <p>{text(s.trace, c.history)}</p>
        <Range label="Pool index" value={j} set={pick} max={n - 1} />
        <Readout
          rows={[
            ['Attention score', fmt(c.scores[j])],
            ['exp(score − max)', fmt(c.exps[j])],
            ['Sum of exponentials', fmt(c.denominator)],
            ['Derived weight', fmt(weights[j])],
            ['Hidden channel 0', fmt(c.values[j])],
            ['Weighted sum', fmt(sum(weights.map((w, k) => w * c.values[k])))],
            ['Captured pool', fmt(c.pooled)],
            ['Last row · channel 0', fmt(c.last)],
            ['Decoder · channel 0', fmt(c.decoder)],
          ]}
        />
        <p>
          The classifier combines pooled sound, the last row and the decoder state. Its final logit
          feeds a sigmoid.
        </p>
        <details>
          <summary>Final classifier projection</summary>
          <p>
            The last linear layer takes 192 hidden activations. Each row below sums 64 INT8 ×
            shifted INT4 products and scales the result.
          </p>
          <Table
            labels={['Dot', 'Input scale', 'Weight scale', 'Partial']}
            rows={classifier.groups.map((g) => [g.acc, fmt(g.sx), fmt(g.sw), fmt(g.partial)])}
          />
          <Readout
            rows={[
              ['Bias', fmt(classifier.bias)],
              ['Recomputed logit', fmt(classifier.value)],
            ]}
          />
        </details>
        <Readout
          rows={[
            ['Captured logit', fmt(c.logit)],
            ['1 / (1 + exp(−logit))', fmt(1 / (1 + Math.exp(-c.logit)))],
            ['Captured probability', fmt(c.p)],
            ['Public event', s.trace.turns[i].p.toFixed(3)],
            ['p > 0.5', c.p > 0.5 ? 'Yes' : 'No'],
          ]}
        />
      </details>
      {checks.map((t, k) => (
        <button
          className="turn-row"
          key={k}
          onClick={() => {
            pick(undefined)
            seek(t.at)
          }}
          aria-pressed={i === k}
        >
          <span>{seconds(t.at)}</span>
          <meter min={0} max={1} value={t.p} />
          <span>{(t.p * 100).toFixed(1)}%</span>
          <span>
            {
              {
                end: 'Commit',
                resume: 'Resume',
                recheck: 'Recheck',
                finish: 'Finish',
                pending: 'Pending',
              }[t.action]
            }
          </span>
        </button>
      ))}
      {commit >= 0 && (
        <button className="listen" onClick={() => choosePass(commit)}>
          View commit at {seconds(c.resolved)}
        </button>
      )}
    </>
  )
}
