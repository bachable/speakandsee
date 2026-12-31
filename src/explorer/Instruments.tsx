import { useState, useEffect, type ReactNode } from 'react'
import type { ChunkSlice, PassSlice, Slice } from './slices'
import { fetchSlice } from './numerics'
import type { Selection } from './trace'

type InspectProps = { s: Selection } & (
  | { stream: true; children: (slice: ChunkSlice) => ReactNode }
  | { stream?: false; children: (slice: PassSlice) => ReactNode }
)

export function Inspect(props: InspectProps) {
  const { s, stream } = props
  const name = stream ? 'chunk' + s.chunkIndex : 'pass' + s.passIndex
  const [cancelled, cancel] = useState<string>()
  const [attempt, retry] = useState(0)
  const [result, set] = useState<{ name: string; data?: Slice; error?: string }>()
  useEffect(() => {
    if (cancelled === name) return
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(
      () => {
        fetchSlice(s.trace, name, signal)
          .then((data) => {
            if (!signal.aborted) set({ name, data })
          })
          .catch((e) => {
            if (!signal.aborted) set({ name, error: String(e) })
          })
      },
      s.followTime ? 90 : 0,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [s.trace, name, s.followTime, attempt, cancelled])
  useEffect(() => cancel(undefined), [name])
  if (cancelled === name)
    return (
      <p role="status">
        Replay cancelled. <button onClick={() => cancel(undefined)}>Retry</button>
      </p>
    )
  if (result?.name !== name)
    return (
      <p role="status">
        {s.trace.mic ? 'Replaying recorded audio and clock…' : 'Loading recorded values…'}{' '}
        {s.trace.mic && <button onClick={() => cancel(name)}>Cancel replay</button>}
      </p>
    )
  if (!result.data)
    return (
      <p role="status">
        {result.error?.match(/clock|event mismatch/i)
          ? 'Replay diverged from the recorded clock or events.'
          : 'Numerical trace unavailable.'}{' '}
        <button
          onClick={() => {
            set(undefined)
            retry(attempt + 1)
          }}
        >
          Retry
        </button>
      </p>
    )
  if (props.stream && result.data.kind === 'chunk') return props.children(result.data)
  if (!props.stream && result.data.kind === 'pass') return props.children(result.data)
  throw Error('Unexpected slice kind')
}

export function Range({
  label,
  min = 0,
  max,
  value,
  set,
}: {
  label: string
  min?: number
  max: number
  value: number
  set: (n: number) => void
}) {
  return (
    <label className="value-picker">
      {label} {value}
      <input
        aria-label={label}
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => set(+e.target.value)}
      />
    </label>
  )
}

export const fmt = (n: number) =>
  n === 0 ? '0' : Math.abs(n) < 0.0001 ? n.toExponential(4) : String(+n.toPrecision(7))
export function Readout({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="readout">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  )
}
export function Table({
  labels,
  rows,
  active,
}: {
  labels: string[]
  rows: ReactNode[][]
  active?: number
}) {
  return (
    <div className="data-table">
      <table>
        <thead>
          <tr>
            {labels.map((k) => (
              <th key={k}>{k}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className={i === active ? 'highlight' : ''}>
              {row.map((v, j) => (
                <td key={j}>{v}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
