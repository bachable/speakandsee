import { PACKET_SECONDS, MEL_FRAMES_PER_SECOND } from '../model'
import { CHUNK_FRAMES } from './models'
import { useLayoutEffect, useRef, useState } from 'react'
import {
  Pause,
  Play,
  Repeat1,
  SkipBack,
  SkipForward,
  ZoomIn,
  ZoomOut,
  ChevronDown,
  AudioLines,
  Activity,
  ChartNoAxesColumn,
  Text,
  X,
  GitCommitHorizontal,
} from 'lucide-react'
import { Plot } from './Plots'
import { seconds, span, clamp, type Selection, type TracedWord } from './trace'

type Props = {
  s: Selection
  playing: boolean
  toggle: () => void
  seek: (t: number) => void
  select: (w: TracedWord) => void
  choosePass: (i: number) => void
  loop: boolean
  toggleLoop: () => void
  speed: number
  rate: (v: number) => void
}
export function Timeline({
  s,
  playing,
  toggle,
  seek,
  select,
  choosePass,
  loop,
  toggleLoop,
  speed,
  rate,
}: Props) {
  const { time, trace, pass, word, frame } = s
  const [zoom, setZoom] = useState(() => (matchMedia('(max-width: 600px)').matches ? 3 : 2))
  const { duration } = trace
  const source = trace.mic ? 'recording' : 'sample'
  const length = duration / 2 ** zoom
  const viewport = useRef<HTMLDivElement>(null)
  const transcript = useRef<HTMLDialogElement>(null)
  const slider = useRef<HTMLDivElement>(null)
  const lastZoom = useRef(zoom)
  useLayoutEffect(() => {
    const el = viewport.current!
    const scale = el.scrollWidth / duration
    const x = time * scale - el.scrollLeft
    if (zoom !== lastZoom.current || x < 0 || x > el.clientWidth - 1)
      el.scrollLeft = (time - length * (playing ? 0.12 : 0.65)) * scale
    lastZoom.current = zoom
  }, [time, zoom, playing])
  function scrub(x: number) {
    const rect = slider.current!.getBoundingClientRect()
    seek(clamp(((x - rect.left) / rect.width) * duration, duration))
  }
  const pos = (n: number) => (n / duration) * 100 + '%'
  const width = (duration / length) * 100 + '%'
  const plot = { trace, start: 0, end: duration }
  const tick = length / 8
  const ranges: number[][] = []
  for (const f of pass?.map ?? []) {
    const last = ranges.at(-1)
    if (last && last[1] === f) last[1]++
    else ranges.push([f, f + 1])
  }
  return (
    <section
      className="transport"
      aria-label={trace.mic ? 'Recording timeline' : 'Sample timeline'}
    >
      <div className="transport-bar">
        <button aria-label={'Start of ' + source} onClick={() => seek(0)}>
          <SkipBack />
        </button>
        <button
          className="play-audio"
          aria-label={playing ? 'Pause' : trace.mic ? 'Play recording' : 'Play English sample'}
          onClick={toggle}
        >
          {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
        </button>
        <button aria-label={'End of ' + source} onClick={() => seek(duration)}>
          <SkipForward />
        </button>
        <time>
          {time.toFixed(2)} <span>/ {seconds(duration)}</span>
        </time>
        <label className="speed">
          {speed}× <ChevronDown size={13} />
          <select aria-label="Playback speed" value={speed} onChange={(e) => rate(+e.target.value)}>
            {[0.5, 0.75, 1, 1.25, 1.5, 2].map((n) => (
              <option key={n} value={n}>
                {n}×
              </option>
            ))}
          </select>
        </label>
        <button
          title="Loop selected word"
          aria-label="Loop selected word"
          aria-pressed={loop}
          disabled={!loop && (!word || word.end <= word.start)}
          onClick={toggleLoop}
        >
          <Repeat1 />
        </button>
        <div className="time-key">
          <span className="word-swatch" />
          Word span
          <span className="frame-swatch" />
          Token frame
        </div>
        <div className="zoom-tools">
          <button aria-label="Zoom out timeline" disabled={!zoom} onClick={() => setZoom(zoom - 1)}>
            <ZoomOut />
          </button>
          <button aria-label={'Show entire ' + source} onClick={() => setZoom(0)}>
            {duration / length}×
          </button>
          <button
            aria-label="Zoom in timeline"
            disabled={zoom === 4}
            onClick={() => setZoom(zoom + 1)}
          >
            <ZoomIn />
          </button>
        </div>
      </div>
      <div className="tracks">
        <div className="track-labels lanes">
          <span>
            <GitCommitHorizontal />
            Passes
          </span>
          <span>
            <AudioLines />
            Audio
          </span>
          <span>
            <Activity />
            Speech
          </span>
          <span>
            <ChartNoAxesColumn />
            Log-mel
          </span>
          <button
            className="full-text"
            title="Open final transcript"
            aria-label="Open final transcript"
            onClick={() => transcript.current?.showModal()}
          >
            <Text />
            Final words
          </button>
        </div>
        <div className="viewport" ref={viewport}>
          <div className="track-body lanes" style={{ width }}>
            <div className="ruler">
              {Array.from({ length: Math.round(duration / tick) }, (_, i) => (
                <span key={i} style={{ left: pos(i * tick) }}>
                  {+(i * tick).toFixed(3)}s
                </span>
              ))}
              {ranges.map(([a, b]) => (
                <i
                  key={a}
                  style={{ left: pos(a * PACKET_SECONDS), width: pos((b - a) * PACKET_SECONDS) }}
                  title="Retained context"
                />
              ))}
              {trace.passes.map((p, i) => (
                <button
                  key={i}
                  aria-pressed={pass === p}
                  aria-label={'Pass ' + (i + 1) + ' at ' + seconds(p.at)}
                  title={'Pass ' + (i + 1) + ' · ' + seconds(p.at)}
                  onClick={() => choosePass(i)}
                  style={{ left: pos(p.at) }}
                />
              ))}
            </div>
            <div
              className="scrubber"
              ref={slider}
              role="slider"
              aria-label="Audio position"
              aria-valuemin={0}
              aria-valuemax={duration}
              aria-valuenow={Math.min(duration, +time.toFixed(7))}
              aria-valuetext={seconds(time)}
              tabIndex={0}
              onKeyDown={(e) => {
                const dt = e.shiftKey ? CHUNK_FRAMES / MEL_FRAMES_PER_SECOND : PACKET_SECONDS
                const times: Record<string, number> = {
                  ArrowLeft: time - dt,
                  ArrowRight: time + dt,
                  Home: 0,
                  End: duration,
                }
                if (e.key in times) {
                  e.preventDefault()
                  seek(clamp(times[e.key], duration))
                }
              }}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId)
                scrub(e.clientX)
              }}
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) scrub(e.clientX)
              }}
            >
              <Plot {...plot} kind="wave" />
              <Plot {...plot} kind="vad" />
              <Plot {...plot} kind="mel" />
              {word && (
                <i
                  className="word-range"
                  style={{ left: pos(word.start), width: pos(word.end - word.start) }}
                />
              )}
              {frame !== undefined && (
                <i className="token-frame" style={{ left: pos(frame * PACKET_SECONDS) }} />
              )}
            </div>
            <div className="final-words" lang={trace.language}>
              {trace.committed.map((w, i) => {
                const next = Math.max(w.start + 0.001, trace.committed[i + 1]?.start ?? duration)
                return (
                  <button
                    key={i}
                    aria-label={w.text + ' ' + span(w)}
                    title={w.text + ' · ' + span(w)}
                    aria-pressed={word === w}
                    style={{ left: pos(w.start), width: pos(next - w.start) }}
                    onClick={() => select(w)}
                  >
                    <i style={{ width: (100 * (w.end - w.start)) / (next - w.start) + '%' }} />
                    <span>{w.text}</span>
                  </button>
                )
              })}
            </div>
            <i className="needle" style={{ left: pos(time) }} />
          </div>
        </div>
      </div>
      <dialog ref={transcript} aria-label="Final transcript">
        <button aria-label="Close transcript" onClick={() => transcript.current?.close()}>
          <X size={18} />
        </button>
        <h2>Final transcript</h2>
        <p>
          {trace.committed.length
            ? 'Choose a word to inspect its prediction.'
            : 'No words were committed.'}
        </p>
        <div className="sentence" lang={trace.language}>
          {trace.committed.map((w, j) => (
            <button
              key={j}
              aria-pressed={word === w}
              title={span(w)}
              onClick={() => {
                transcript.current?.close()
                select(w)
              }}
            >
              {w.text}
            </button>
          ))}
        </div>
      </dialog>
    </section>
  )
}
