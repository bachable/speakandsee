import { BEAM_WIDTH } from '../model'
import { models, QUERY_ROWS } from './models'
import { useState, useRef, useEffect } from 'react'
import {
  AudioLines,
  Activity,
  ScanLine,
  Layers3,
  Waypoints,
  Split,
  AlignEndHorizontal,
  Text,
  Timer,
  Minus,
  Plus,
  Scan,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Check,
} from 'lucide-react'
import { Plot } from './Plots'
import { seconds, type Selection } from './trace'

export const nodes = {
  audio: ['Audio input', AudioLines, 0, 1, 'blue'],
  mel: ['Log-mel', ScanLine, 1, 0, 'mint'],
  attention: ['Attention', Layers3, 2, 0, 'mint'],
  greedy: ['Greedy decode', Split, 3, 0, 'mint'],
  context: ['Frame map', AlignEndHorizontal, 1, 1, 'purple'],
  encoder: ['Encoder', Layers3, 2, 1, 'purple'],
  beam: ['Beam search', Waypoints, 3, 1, 'purple'],
  vad: ['Speech activity', Activity, 1, 2, 'orange'],
  turn: ['End of turn', Timer, 3, 2, 'orange'],
  text: ['Transcript', Text, 4, 1, 'blue'],
} as const
export type Stage = keyof typeof nodes
const stages = Object.keys(nodes) as Stage[]
const paths: Stage[][] = [
  ['audio', 'mel', 'attention', 'greedy', 'text'],
  ['audio', 'context', 'encoder', 'beam', 'text'],
  ['audio', 'vad', 'turn', 'text'],
  ['vad', 'context'],
]
export function Preview({ s, id }: { s: Selection; id: Stage }) {
  const { trace, chunkIndex, chunk, token, pass, word, turn, focus } = s
  const range = {
    trace,
    start: Math.max(0, focus - 0.42),
    end: Math.min(trace.duration, focus + 0.42),
  }
  if (!chunk && (id === 'attention' || id === 'greedy')) return <>No chunk</>
  switch (id) {
    case 'audio':
      return <Plot {...range} kind="wave" />
    case 'mel':
      return <Plot {...range} kind="mel" />
    case 'vad':
      return <Plot {...range} kind="vad" />
    case 'attention':
      return <Plot {...range} kind="attention" chunk={chunkIndex} />
    case 'greedy':
      return (
        <div className="pieces">
          {chunk.tokens.length
            ? chunk.tokens.slice(-4).map(([id], i) => <b key={i}>{trace.vocab[id]}</b>)
            : 'No emission'}
        </div>
      )
    case 'context':
      return pass ? (
        <div className="map-bars">
          {pass.map.map((f) => (
            <i
              key={f}
              style={{
                opacity: f === s.frame ? 1 : 0.55,
                marginRight: pass.map.length > 100 ? 0 : 1,
              }}
            />
          ))}
          <i className="padding" style={{ flex: 20 }} />
        </div>
      ) : (
        <>Waiting</>
      )
    case 'encoder':
      return token ? (
        <div className="channels">
          {token.channels.map((v, i) => (
            <i
              key={i}
              style={{
                opacity: Math.min(1, 0.12 + Math.abs(v) * 2.6),
                backgroundColor: v < 0 ? '#9762fa' : '#4556d8',
              }}
            />
          ))}
        </div>
      ) : (
        <>No emission</>
      )
    case 'beam':
      return token ? (
        <svg viewBox="0 0 124 36" className="tree">
          {token.choices.map(([id, d, score], i) => {
            const y = 4 + i * 9,
              active = id === token.id && d === token.jump
            const x = 59 + d * 14
            return (
              <g key={i} opacity={active ? 1 : 0.32}>
                <title>
                  {trace.vocab[id]} +{d} · {score.toFixed(3)}
                </title>
                <path
                  d={`M7 18 C31 18 30 ${y} 52 ${y} H${x}`}
                  stroke="currentColor"
                  fill="none"
                  strokeWidth={active ? 2.5 : 1.6}
                />
                <circle cx={x} cy={y} r={active ? 4 : 3} />
              </g>
            )
          })}
          <circle cx="7" cy="18" r="4" />
        </svg>
      ) : (
        <>No candidates</>
      )
    case 'turn':
      if (trace.language === 'vi') return <>1.6 s timeout</>
      return (
        <div className="turns">
          {trace.turns.map((t, i) => (
            <i
              key={i}
              style={{
                height: Math.max(6, t.p * 100) + '%',
                opacity: t === turn ? 1 : t.at > s.time ? 0.25 : 0.6,
              }}
            />
          ))}
        </div>
      )
    case 'text':
      return <strong lang={trace.language}>{word?.text ?? '…'}</strong>
  }
}
function caption(id: Stage, s: Selection) {
  const { pass, chunk, chunkIndex, trace, turn, word, vadIndex } = s
  return {
    audio: '16 kHz · mono',
    mel: '80 bands · 10 ms',
    attention: chunk ? QUERY_ROWS + ' × ' + (chunk.keys ?? models.en.maxKeys) : 'Unavailable',
    greedy: !chunk
      ? 'Unavailable'
      : 'Chunk ' +
        (chunkIndex + 1) +
        ' · ' +
        chunk.tokens.length +
        (chunk.tokens.length === 1 ? ' token' : ' tokens'),
    context: pass ? pass.map.length + ' frames + pad' : 'No pass yet',
    encoder: pass ? pass.rows + ' × 512' : models[trace.language].stacks + ' stacks',
    beam: 'Beam width ' + BEAM_WIDTH,
    vad: (trace.vad[vadIndex][0] * 100).toFixed(1) + '% speech',
    turn:
      trace.language === 'vi'
        ? trace.mic!.timeouts.length + ' timeouts'
        : turn
          ? seconds(turn.at) + ' · ' + (turn.p * 100).toFixed(1) + '%'
          : trace.turns.length + (trace.turns.length === 1 ? ' check' : ' checks'),
    text: word ? (trace.committed.includes(word) ? 'Committed' : 'Predicted') : 'No word yet',
  }[id]
}
type GraphProps = {
  s: Selection
  stage: Stage
  select: (id: Stage) => void
  running?: Stage[]
  choosePass?: (i: number) => void
  chooseWord?: (i: number) => void
}
export function Graph({ s, stage, select, choosePass, chooseWord, running }: GraphProps) {
  const [zoom, setZoom] = useState(1)
  const drag = useRef<number[]>([])
  const view = useRef<HTMLDivElement>(null)
  const { trace, pass, passIndex, words, word } = s
  const tail = trace.events
    .filter((e) => e.at <= (s.followTime ? s.time : (pass?.at ?? s.time)) && e.type !== 'eou')
    .at(-1)
  useEffect(() => {
    const el = view.current!,
      node = el.querySelector<HTMLElement>('[aria-pressed=true]')!
    if (el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight)
      el.scrollTo(node.offsetLeft - el.clientWidth / 2, node.offsetTop - el.clientHeight / 2)
  }, [stage, zoom])
  const strip = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = strip.current!,
      btn = el?.querySelector<HTMLElement>('[aria-pressed=true]')
    if (btn) el.scrollLeft = btn.offsetLeft + (btn.offsetWidth - el.clientWidth) / 2
  }, [word])
  return (
    <section className="network" aria-label="Computational graph">
      <div className="graph-tools">
        <h2>Computation graph</h2>
        <div className="zoom-tools">
          <button
            aria-label="Zoom out graph"
            disabled={zoom <= 0.8}
            onClick={() => setZoom((z) => Math.round(z * 10 - 2) / 10)}
          >
            <Minus />
          </button>
          <button aria-label="Fit graph" onClick={() => setZoom(1)}>
            {Math.round(zoom * 100)}%
          </button>
          <button
            aria-label="Zoom in graph"
            disabled={zoom >= 1.79}
            onClick={() => setZoom((z) => Math.round(z * 10 + 2) / 10)}
          >
            <Plus />
          </button>
          <button
            aria-label="Center selected node"
            onClick={() =>
              view.current
                ?.querySelector('[aria-pressed=true]')
                ?.scrollIntoView({ block: 'nearest', inline: 'center' })
            }
          >
            <Scan />
          </button>
        </div>
      </div>
      <div
        className="graph-view"
        ref={view}
        onPointerDown={(e) => {
          if (e.pointerType !== 'mouse' || (e.target as Element).closest('button')) return
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = [
            e.clientX + e.currentTarget.scrollLeft,
            e.clientY + e.currentTarget.scrollTop,
          ]
        }}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId) || !drag.current.length) return
          e.currentTarget.scrollTo(drag.current[0] - e.clientX, drag.current[1] - e.clientY)
        }}
      >
        <div
          className="diagram"
          style={{
            width: zoom * 100 + '%',
            height: zoom * 100 + '%',
            minWidth: Math.max(755, zoom * 800),
            minHeight: Math.max(286, zoom * 286),
          }}
        >
          <svg
            viewBox="0 0 1000 300"
            preserveAspectRatio="none"
            aria-hidden="true"
            className="wires"
          >
            {paths.map((path, i) =>
              path.slice(1).map((id, j) => {
                const prev = path[j],
                  x = 100 + nodes[prev][2] * 200,
                  y = 50 + nodes[prev][3] * 100,
                  u = 100 + nodes[id][2] * 200,
                  v = 50 + nodes[id][3] * 100
                const m = (x + u) / 2
                const active = path.includes(stage)
                return (
                  <path
                    key={prev + id}
                    className={nodes[path[1]][4]}
                    opacity={active ? 0.91 : 0.52}
                    strokeWidth={active ? 2 : 1.6}
                    vectorEffect="non-scaling-stroke"
                    strokeDasharray={i === 3 ? '4 4' : ''}
                    d={
                      x === u
                        ? `M${x} ${y} V${v}`
                        : `M${x} ${y} H${m - 22} C${m + 13} ${y} ${m - 13} ${v} ${m + 22} ${v} H${u}`
                    }
                  />
                )
              }),
            )}
          </svg>
          {stages.map((id) => {
            const [title, Icon, col, row, color] = nodes[id]
            return (
              <button
                key={id}
                className={'vertex ' + color}
                data-running={running?.includes(id) || undefined}
                aria-pressed={id === stage}
                aria-label={title}
                onClick={() => select(id)}
                style={{
                  left: col * 20 + 10 + '%',
                  top: ((row + 0.5) * 100) / 3 + '%',
                  fontSize: `clamp(12px,${1.39 * zoom}cqw,${15 * zoom}px)`,
                }}
              >
                <span>
                  <Icon />
                  {title}
                </span>
                <div className="mini">
                  <Preview s={s} id={id} />
                </div>
                <small>{caption(id, s)}</small>
                {col > 0 && <i className="in-port" />}
                {col < 4 && <i className="out-port" />}
              </button>
            )
          })}
        </div>
      </div>
      <div className="path-key">
        {[
          ['mint', 'Streaming'],
          ['purple', 'Full context'],
          ['orange', 'Speech detection'],
        ].map(([color, label]) => (
          <span className={color} key={color}>
            <i />
            {label}
          </span>
        ))}
      </div>
      {choosePass && chooseWord && (
        <div className="prediction-bar">
          <div className="pass-chooser">
            <button
              aria-label="Previous pass"
              disabled={passIndex < 1}
              onClick={() => choosePass(passIndex - 1)}
            >
              <ChevronLeft />
            </button>
            <label>
              {pass ? 'Pass ' + (passIndex + 1) : 'Start'}
              <ChevronDown size={14} />
              <select
                aria-label="Prediction pass"
                value={passIndex}
                onChange={(e) => choosePass(+e.target.value)}
              >
                <option value={-1}>Start of recording</option>
                {trace.passes.map((p, i) => (
                  <option value={i} key={i}>
                    Pass {i + 1} · {seconds(p.at)}
                    {p.final ? ' · Final' : ''}
                  </option>
                ))}
              </select>
            </label>
            <button
              aria-label="Next pass"
              disabled={passIndex === trace.passes.length - 1}
              onClick={() => choosePass(passIndex + 1)}
            >
              <ChevronRight />
            </button>
          </div>
          <div className="pass-words" ref={strip}>
            {words.map((w, i) => (
              <button
                lang={trace.language}
                key={i}
                aria-pressed={w === word}
                onClick={() => chooseWord(i)}
              >
                {w.text}
              </button>
            ))}
            {tail?.type === 'partial' && tail.tail.length > 0 ? (
              <small>Streaming tail · {tail.tail.map((w) => w.text).join(' ')}</small>
            ) : (
              !words.length && <small>No words in this pass</small>
            )}
            {pass?.final && words.length > 0 && <Check size={16} aria-label="Committed" />}
          </div>
        </div>
      )}
    </section>
  )
}
