import { useState } from 'react'
import { Mic, Square } from 'lucide-react'
import { phrase } from '../recognition'
import { Graph, nodes, type Stage } from './Graph'
import { steps } from './Details'
import { seconds, selection } from './trace'
import { Plot } from './Plots'
import type { MicState } from './microphone'

export function Live({
  state,
  begin,
  stop,
  cancel,
  retry,
}: {
  state: MicState
  begin: () => void
  stop: () => void
  cancel: () => void
  retry: () => void
}) {
  const [stage, select] = useState<Stage>('audio')
  const { status, error, trace, lag } = state
  const live = status === 'live'
  const controls = (
    <div className="mic-actions">
      {live && (
        <button className="stop-mic" onClick={stop}>
          <Square size={14} fill="currentColor" />
          Stop recording
        </button>
      )}
      {status === 'ready' && (
        <button className="start-mic" onClick={begin}>
          <Mic size={17} />
          Start recording
        </button>
      )}
      {error && (
        <button className="start-mic" onClick={retry}>
          Retry
        </button>
      )}
      {!error && <button onClick={cancel}>Cancel</button>}
    </div>
  )
  if (!trace || !live)
    return (
      <div className="mic-setup">
        <Mic size={32} />
        <h2>Record in English</h2>
        <p>
          Speak for up to <b>60 seconds</b>. Audio and model traces stay in this tab until you clear
          the recording, replace it or leave Explorer.
        </p>
        <p>
          Stop to replay the audio and inspect calculations. Replay keeps up to 32 MiB of recent
          details in memory.
        </p>
        <strong role={error ? 'alert' : 'status'}>
          {error ??
            {
              loading: 'Loading English model…',
              ready: 'Ready to record',
              permission: 'Waiting for microphone permission…',
              live: 'Listening…',
              finishing: 'Finishing the trace…',
              replay: '',
              failed: '',
            }[status]}
        </strong>
        {controls}
      </div>
    )
  const pass = trace.passes.length - 1
  const s = selection(trace, pass, (trace.words[pass]?.length ?? 0) - 1, 0, trace.duration, true)
  const chunkIndex = trace.mic!.skippedAt ? -1 : trace.chunks.length - 1
  const chunk = trace.chunks[chunkIndex]
  const last = trace.events.filter((e) => e.type !== 'eou').at(-1)
  const prediction = last?.type === 'partial' ? phrase(last.open) : ''
  const tail = last?.type === 'partial' ? phrase(last.tail) : ''
  const plot = { trace, start: Math.max(0, trace.duration - 6), end: trace.duration }
  const recent = (at?: number) => at !== undefined && trace.duration - at < 0.25
  const running: Stage[] = ['audio', 'vad']
  if (trace.mel.length && !trace.mic!.skippedAt) running.push('mel')
  if (recent(chunk?.at)) running.push('attention', 'greedy')
  if (recent(s.pass?.at)) running.push('context', 'encoder', 'beam')
  if (recent(s.turn?.at)) running.push('turn')
  if (recent(last?.at)) running.push('text')
  return (
    <>
      <div className="explorer-body">
        <Graph s={{ ...s, chunk, chunkIndex }} {...{ stage, select, running }} />
        <aside aria-label="Live transcript">
          <div className="detail-content">
            <h2>Live transcript</h2>
            <div className="live-text" aria-live="polite">
              {phrase(trace.committed)} <strong>{prediction}</strong> <em>{tail}</em>
              {!trace.committed.length && !prediction && !tail && 'Listening for speech…'}
            </div>
            <p>
              Bold words are provisional. <em>Italics</em> show the streaming tail. Regular text is
              committed.
            </p>
            <h3>{nodes[stage][0]}</h3>
            <p>{steps.find((step) => step[0] === stage)![2]}</p>
            <p>
              Highlighted nodes ran in the last 250 ms of processed audio. Stop to inspect the
              recorded values.
            </p>
            <p>
              {trace.chunks.length} streaming chunks · {trace.passes.length} full passes ·{' '}
              {trace.checks.length} turn checks
            </p>
          </div>
        </aside>
      </div>
      <section className="live-timeline" aria-label="Live audio">
        <div className="live-bar">
          <b>Recording · {seconds(trace.duration)} / 60 s</b>
          <span>
            {lag} ms queued · {trace.mic!.deferred} deferred refreshes
          </span>
          {trace.mic!.skippedAt && (
            <strong role="status">Streaming skipped from {seconds(trace.mic!.skippedAt)}</strong>
          )}
          {controls}
        </div>
        <div className="live-plots">
          Audio <Plot {...plot} kind="wave" />
          Speech <Plot {...plot} kind="vad" />
          Log-mel <Plot {...plot} kind="mel" />
        </div>
      </section>
    </>
  )
}
