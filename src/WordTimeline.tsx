import { MEL_FRAMES_PER_SECOND as LEVELS_PER_SECOND } from './model'
import { Fragment, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, StepForward, ZoomIn, ZoomOut } from 'lucide-react'
import type { Language } from './languages'
import type { Session, Word } from './recognition'
import './timeline.css'

const scales = [50, 100, 160, 280, 400, 600, 900] // pixels per second
const inset = 28

function stamp(seconds: number, precision = 2) {
  const ticks = Math.round(seconds * 100)
  const minutes = Math.floor(ticks / 6000)
  const rest = ((ticks % 6000) / 100).toFixed(precision)
  return String(minutes).padStart(2, '0') + ':' + rest.padStart(precision ? precision + 3 : 2, '0')
}

function range(word: Word) {
  return stamp(word.start) + ' – ' + stamp(word.end)
}

// Each stored level covers 10 ms. Combine adjacent bins at wider views,
// keeping the local peak. Only draw the visible slice of long recordings.
function envelope(levels: number[], scale: number, from: number, to: number) {
  const stride = Math.max(1, Math.round((3 * LEVELS_PER_SECOND) / scale))
  const step = (stride * scale) / LEVELS_PER_SECOND
  const stop = Math.min(levels.length, Math.ceil(to * LEVELS_PER_SECOND))
  let path = ''
  for (let i = Math.floor((from * LEVELS_PER_SECOND) / stride) * stride; i < stop; i += stride) {
    let peak = 0
    for (let j = i; j < Math.min(stop, i + stride); j++) peak = Math.max(peak, levels[j])
    const height = Math.min(19, Math.max(0.7, Math.sqrt(peak) * 69))
    path += `M${(i * scale) / LEVELS_PER_SECOND + step / 2} ${20 - height}v${height * 2}`
  }
  return { path, stroke: Math.max(1, step - 1) }
}

export function WordTimeline({
  session,
  language,
  live,
}: {
  session: Session
  language: Language
  live: boolean
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [left, setLeft] = useState(0)
  const [zoom, setZoom] = useState(3)
  // null tracks the newest prediction. Select a fixed word when reviewing.
  const [selected, setSelected] = useState<number | null>(live ? null : 0)
  const words = [...session.final, ...session.predicted]
  const index = Math.min(selected ?? words.length - 1, words.length - 1)
  const word = words[index]
  const scale = scales[zoom]
  const interval = scale >= 400 ? 0.25 : scale >= 160 ? 0.5 : scale >= 100 ? 1 : 2
  const end = Math.max(session.seconds, words.at(-1)?.end ?? 0)
  const length = Math.max(width - 2 * inset, end * scale)
  const following = live && selected === null
  const cursor = following ? session.seconds : word?.start
  const from = Math.max(0, (left - 120) / scale)
  const to = (left + width + 120) / scale
  const { path, stroke } = envelope(session.levels, scale, from, to)
  const ticks = []
  for (let n = Math.ceil(from / interval); n <= Math.floor(to / interval); n++) {
    const t = n * interval
    if (t * scale > length) break
    ticks.push(
      <span key={n} style={{ left: t * scale }}>
        {stamp(t, interval === 0.25 ? 2 : interval === 0.5 ? 1 : 0)}
      </span>,
    )
  }

  useLayoutEffect(() => {
    const el = viewport.current!
    const observer = new ResizeObserver(() => setWidth(el.clientWidth))
    observer.observe(el)
    setWidth(el.clientWidth)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (!session.seconds) setSelected(live ? null : 0)
    else if (!live && selected === null) setSelected(Math.max(0, index))
  }, [session.seconds, live, selected, index])
  useLayoutEffect(() => {
    const el = viewport.current!
    if (following) el.scrollLeft = el.scrollWidth
  }, [length, following, width])
  function choose(i: number) {
    const next = words[i]
    if (!next) return
    setSelected(i)
    const el = viewport.current!
    if (next.start * scale < el.scrollLeft || next.end * scale > el.scrollLeft + width - 2 * inset)
      el.scrollLeft = inset + ((next.start + next.end) * scale) / 2 - width / 2
  }
  function changeZoom(next: number) {
    const el = viewport.current!
    const point = word ? (word.start + word.end) / 2 : -1
    const x = inset + point * scale - left
    const anchor = point >= 0 && x >= 0 && x <= width ? x : width / 2
    const time = (left + anchor - inset) / scale
    setZoom(next)
    requestAnimationFrame(() => {
      if (selected !== null) el.scrollLeft = time * scales[next] + inset - anchor
    })
  }
  function selectTime(time: number) {
    if (!words.length) return
    const i = words.findIndex((w) => w.end >= time)
    if (i === -1) setSelected(words.length - 1)
    else setSelected(i > 0 && time - words[i - 1].end < words[i].start - time ? i - 1 : i)
  }

  return (
    <div className="timing" role="group" aria-label="Word timing">
      <div className="timeline-tools">
        <div className="word-step">
          <button
            className="icon"
            aria-label="Previous word"
            title="Previous word"
            disabled={index <= 0}
            onClick={() => choose(index - 1)}
          >
            <ChevronLeft />
          </button>
          <button
            className="icon"
            aria-label="Next word"
            title="Next word"
            disabled={index >= words.length - 1}
            onClick={() => choose(index + 1)}
          >
            <ChevronRight />
          </button>
        </div>
        {word ? (
          <div className="word-detail">
            <strong lang={language} title={word.text}>
              {word.text}
            </strong>
            <small>{range(word)}</small>
            <span>{Math.round((word.end - word.start) * 1000)} ms</span>
          </div>
        ) : (
          <small>
            {live ? 'Listening…' : 'Start dictation or play a sample to see word timing.'}
          </small>
        )}
        <div className="timeline-zoom">
          {live && (
            <button
              className="live-edge"
              aria-pressed={following}
              title="Follow live audio"
              onClick={() => setSelected(following ? Math.max(index, 0) : null)}
            >
              <StepForward size={14} />
              Live
            </button>
          )}
          <button
            className="icon"
            aria-label="Zoom out"
            title="Zoom out"
            disabled={!zoom}
            onClick={() => changeZoom(zoom - 1)}
          >
            <ZoomOut />
          </button>
          <input
            aria-label="Timeline zoom"
            aria-valuetext={scale + ' pixels per second'}
            type="range"
            min={0}
            max={scales.length - 1}
            value={zoom}
            onChange={(e) => changeZoom(Number(e.target.value))}
          />
          <button
            className="icon"
            aria-label="Zoom in"
            title="Zoom in"
            disabled={zoom === scales.length - 1}
            onClick={() => changeZoom(zoom + 1)}
          >
            <ZoomIn />
          </button>
        </div>
      </div>
      <div
        ref={viewport}
        className="timeline-view"
        role="region"
        aria-label="Word timeline"
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget
          setLeft(el.scrollLeft)
          if (following && el.scrollWidth - el.scrollLeft - el.clientWidth > 4)
            setSelected(Math.max(index, 0))
        }}
        onKeyDown={(e) => {
          if (e.key === 'Home' || e.key === 'End') {
            e.preventDefault()
            choose(e.key === 'Home' ? 0 : words.length - 1)
          }
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault()
            choose(index + (e.key === 'ArrowLeft' ? -1 : 1))
          }
        }}
      >
        <div className="timeline-strip" style={{ width: length + 2 * inset, paddingInline: inset }}>
          <div
            className="timeline-track"
            style={{ backgroundSize: interval * scale + 'px 100%' }}
            onClick={(e) =>
              selectTime((e.clientX - e.currentTarget.getBoundingClientRect().left) / scale)
            }
            onPointerMove={(e) => {
              if (e.buttons === 1 && e.pointerType === 'mouse')
                selectTime((e.clientX - e.currentTarget.getBoundingClientRect().left) / scale)
            }}
          >
            <div
              className="timeline-ruler"
              aria-hidden="true"
              style={{ backgroundSize: (interval * scale) / 5 + 'px 6px' }}
            >
              {ticks}
            </div>
            <div className="word-lane">
              {words.map((w, i) => {
                if (w.end < from || w.start > to) return null
                const predicted = i >= session.final.length
                const size = Math.max(1, (w.end - w.start) * scale)
                // Keep the duration bar exact. Let the label borrow up to half
                // of a neighboring pause so 40 ms words remain readable.
                const gapBefore = i ? ((w.start - words[i - 1].end) * scale) / 2 : w.start * scale
                const gapAfter =
                  i + 1 < words.length
                    ? ((words[i + 1].start - w.end) * scale) / 2
                    : length - w.end * scale
                const extra = Math.max(0, w.text.length * 7 + 14 - size)
                const before = Math.max(
                  0,
                  Math.min(gapBefore, Math.max(extra / 2, extra - gapAfter)),
                )
                const after = Math.max(0, Math.min(gapAfter, extra - before))
                const labelWidth = size + before + after
                return (
                  <Fragment key={i}>
                    <button
                      lang={language}
                      className={'word-clip' + (predicted ? ' provisional' : '')}
                      tabIndex={-1}
                      title={w.text + ' · ' + range(w)}
                      aria-label={w.text + ' ' + range(w) + (predicted ? ' predicted' : '')}
                      aria-pressed={index === i}
                      style={{
                        left: w.start * scale - before,
                        width: labelWidth,
                        fontSize: labelWidth < 30 ? 11 : 13,
                      }}
                      onClick={(e) => {
                        e.stopPropagation()
                        choose(i)
                      }}
                    >
                      {w.text}
                    </button>
                    <i className="duration-bar" style={{ left: w.start * scale, width: size }} />
                  </Fragment>
                )
              })}
            </div>
            <svg className="levels" width={length} height="40" aria-hidden="true">
              <path d={path} strokeWidth={stroke} />
            </svg>
            {word && (
              <div
                className="time-span"
                style={{ left: word.start * scale, width: (word.end - word.start) * scale }}
              />
            )}
            {cursor !== undefined && (
              <div className="time-marker" style={{ left: cursor * scale }} />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
