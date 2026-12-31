import { useState, useEffect, type ReactNode } from 'react'
import { fetchSlice, type Slice } from './numerics'
import type { Selection } from './trace'

export function Inspect({
  s,
  stream = false,
  children,
}: {
  s: Selection
  stream?: boolean
  children: (slice: Slice) => ReactNode
}) {
  const name = stream ? 'chunk' + s.chunkIndex : 'pass' + s.passIndex
  const [attempt, retry] = useState(0)
  const [result, set] = useState<{ name: string; data?: Slice }>()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const timer = setTimeout(
      () => {
        fetchSlice(s.trace, name, signal)
          .then((data) => {
            if (!signal.aborted) set({ name, data })
          })
          .catch(() => {
            if (!signal.aborted) set({ name })
          })
      },
      s.followTime ? 90 : 0,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [s.trace, name, s.followTime, attempt])
  if (result?.name !== name) return <p role="status">Loading recorded values…</p>
  if (!result.data)
    return (
      <p role="status">
        Numerical trace unavailable.{' '}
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
  return children(result.data)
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
