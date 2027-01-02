import {
  PACKET_SECONDS,
  PACKET_SAMPLES,
  VAD_WINDOW_SECONDS,
  MEL_HOP_SAMPLES,
  MEL_BANDS,
  MEL_FRAMES_PER_SECOND,
  WINDOW_LEFT,
  WINDOW_SAMPLES,
  PCM_SCALE,
  lastMelFrame,
} from '../model'
import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  ChevronLeft,
  BookOpen,
  Play,
  RotateCcw,
  ChevronDown,
  X,
  Expand,
  Shrink,
} from 'lucide-react'
import { Preview, nodes, type Stage } from './Graph'
import { seconds, span, type Trace, type Selection } from './trace'
import { Inspect, Range, Readout, fmt } from './Instruments'
import { Attention, Feature, Encoder } from './Acoustics'
import { Beam, Greedy, Turns, piece } from './Decoding'
import { diff, phrase } from '../recognition'

const steps: [Stage, string, string][] = [
  [
    'text',
    'A changing prediction',
    'Compare two readings of the same sentence as TinyASR hears more audio.',
  ],
  [
    'audio',
    'Hear the input',
    'TinyASR reads the recording in packets of 640 samples. A full packet covers 40 milliseconds.',
  ],
  [
    'vad',
    'Find speech',
    'Silero checks for speech every 32 ms. Its decisions help TinyASR choose when to revisit a sentence.',
  ],
  [
    'mel',
    'See the frequencies',
    'Every 10 ms, TinyASR measures energy in 80 frequency bands. Brighter colors mean more energy.',
  ],
  [
    'attention',
    'Look at nearby sound',
    'Each row shows how one position in the streaming encoder weights earlier and current sounds.',
  ],
  [
    'greedy',
    'Read the stream',
    'The streaming decoder picks one token at a time. It can start writing before a word is complete.',
  ],
  [
    'context',
    'Revisit the audio',
    'A full-context pass keeps a map of the original audio frames, compresses long pauses and adds 800 ms of silence.',
  ],
  [
    'encoder',
    'Encode the sound',
    'Six Zipformer stacks combine short acoustic patterns with the surrounding sentence. Each output row has 512 values.',
  ],
  [
    'beam',
    'Choose a token',
    'Beam search considers several token and timing choices. The winning sequence can include a locally lower-ranked choice.',
  ],
  [
    'turn',
    'Finish the sentence',
    'During a pause, a separate model estimates whether the speaker has finished. The result helps decide when to commit the words.',
  ],
]
export function stepDescription(stage: Stage, trace: Trace) {
  if (trace.language === 'vi') {
    if (stage === 'encoder')
      return 'Four Zapformer stacks process sound at different time resolutions. Pairs of 256-channel rows form 512-channel outputs.'
    if (stage === 'attention')
      return 'Zapformer recomputes a sliding window. Inspect the last 16 queries and the keys each one can use.'
    if (stage === 'turn')
      return 'The Vietnamese model has no end-of-turn classifier. After speech, 40 quiet packets in a row (1.6 seconds) end a sentence. Stopping also finalizes the transcript.'
  }
  return steps.find(([id]) => id === stage)![2]
}
type Props = {
  s: Selection
  stage: Stage
  guided: boolean
  toggle: () => void
  select: (id: Stage) => void
  choosePass: (i: number) => void
  pick: (i: number) => void
  play: (a: number, b: number, repeat?: boolean) => void
  seek: (time: number) => void
  restart: () => void
}

type ComparisonProps = Pick<Props, 's' | 'choosePass' | 'play'> & {
  pinned: number | undefined
  pin: (i: number | undefined) => void
}
function Comparison({ s, choosePass, play, pinned, pin }: ComparisonProps) {
  const { trace, words, passIndex: i, pass } = s
  const ref = pinned ?? i - 1
  const commit = trace.passes.findIndex(
    (p, j) => j > i && p.final && pass?.map[0] === p.map[0] && trace.words[j].length,
  )
  const previous = trace.words[ref] ?? []
  const before = trace.passes[ref]
  const reverse = ref > i
  const change = reverse ? diff(words, previous) : diff(previous, words)
  const sameSentence = before && pass && before.map[0] === pass.map[0]
  const revised = sameSentence && !!change.before && !!change.after
  const gap = before && pass ? Math.round(Math.abs(pass.at - before.at) * 1000) : 0
  return (
    <>
      <p>
        {pinned === i && pass ? (
          'Choose another pass to compare with this one.'
        ) : before && pass && !sameSentence ? (
          'These passes cover different sentences.'
        ) : revised ? (
          <>
            After hearing <b>{gap} ms</b> more audio, TinyASR changed its prediction.
          </>
        ) : pass?.final && !words.length ? (
          'The recording has ended. Open Final words to inspect the committed transcript.'
        ) : !words.length ? (
          'No full-context words in this pass. Play the audio or move to the next pass.'
        ) : pass?.final ? (
          'TinyASR committed these words. Their timing can differ from earlier predictions.'
        ) : change.after ? (
          'More audio extended the prediction.'
        ) : (
          'The words stayed the same in these two passes.'
        )}
      </p>
      <div className="comparison">
        {[...new Set([ref, i])]
          .sort((a, b) => a - b)
          .filter((n) => n >= 0)
          .map((n) => {
            const current = n === i,
              p = trace.passes[n],
              list = trace.words[n]
            const changed = n === Math.max(i, ref) ? change.after : change.before
            const part = (sameSentence && changed) || phrase(list.slice(-4))
            return (
              <button key={n} onClick={() => choosePass(n)} aria-pressed={current}>
                <small>
                  Pass {n + 1}
                  <time>{seconds(p.at)}</time>
                </small>
                <strong lang={trace.language}>
                  {part ? revised && n === Math.min(i, ref) ? <del>{part}</del> : part : 'No words'}
                </strong>
              </button>
            )
          })}
      </div>
      {pass && gap > 0 && (
        <button
          className="listen"
          onClick={() => play(Math.min(before.at, pass.at), Math.max(before.at, pass.at))}
        >
          <Play size={13} fill="currentColor" />
          Hear the extra {gap} ms
        </button>
      )}
      <div className="compare-controls">
        <label>
          Compare with {pinned === undefined ? 'previous pass' : 'pass ' + (pinned + 1)}{' '}
          <ChevronDown size={14} />
          <select
            aria-label="Comparison pass"
            value={pinned ?? -1}
            onChange={(e) => pin(+e.target.value < 0 ? undefined : +e.target.value)}
          >
            <option value={-1}>Previous pass</option>
            {trace.passes.map((p, j) => (
              <option key={j} value={j}>
                Pass {j + 1} · {seconds(p.at)}
              </option>
            ))}
          </select>
        </label>
        {pass && (
          <button className="trace-link" onClick={() => pin(pinned !== undefined ? undefined : i)}>
            {pinned !== undefined ? 'Unpin' : 'Pin current'}
          </button>
        )}
      </div>
      {commit >= 0 && (
        <button className="trace-link" onClick={() => choosePass(commit)}>
          View commit at {seconds(trace.passes[commit].at)}
        </button>
      )}
      {pass && before && ref !== i && (
        <details>
          <summary>Compare full predictions</summary>
          {[ref, i].map((k) => (
            <p key={k}>
              <b>
                Pass {k + 1} · {trace.passes[k].final ? 'Final' : 'Prediction'}
              </b>
              <br />
              {phrase(trace.words[k]) || 'No words'}
              <br />
              {trace.passes[k].tokens.length} tokens · score {fmt(trace.passes[k].score)}
            </p>
          ))}
          <p>
            Each score belongs to its own audio and search. Scores across passes measure different
            sequences.
          </p>
        </details>
      )}
    </>
  )
}
function Evidence({
  s,
  stage,
  choosePass,
  play,
  seek,
  pinned,
  pin,
}: ComparisonProps & Pick<Props, 'stage' | 'seek'>) {
  const { trace, focus, word, token, pass, feature, vadIndex } = s
  const [band, setBand] = useState(40)
  const [channel, setChannel] = useState(0)
  const [from, setFrom] = useState(0)
  const [to, setTo] = useState(trace.duration)
  const [offset, setSample] = useState(0)
  const lastPacket = Math.ceil(trace.pcm.length / PACKET_SAMPLES) - 1
  const packet = Math.min(lastPacket, Math.floor(focus / PACKET_SECONDS + 1e-6))
  const lastSample = Math.min(PACKET_SAMPLES - 1, trace.pcm.length - packet * PACKET_SAMPLES - 1)
  const sample = Math.min(offset, lastSample)
  const sampleIndex = packet * PACKET_SAMPLES + sample
  const lastFrame = lastMelFrame(trace.pcm.length)
  const silent = !trace.words.some((list) => list.length) && !trace.committed.length
  if (['attention', 'greedy', 'mel'].includes(stage) && !s.chunk)
    return <p>Streaming data unavailable at this time. The engine skipped streaming to keep up.</p>
  const [p, on, enter, leave] = trace.vad[vadIndex]
  const wasOn = !!trace.vad[vadIndex - 1]?.[1]
  const threshold = wasOn ? leave : enter
  switch (stage) {
    case 'text':
      return silent ? (
        <p>No words were recognized. Inspect speech activity to see the detector’s decisions.</p>
      ) : (
        <Comparison {...{ s, choosePass, play, pinned, pin }} />
      )
    case 'audio':
      return (
        <>
          <b>
            Packet {packet} · {seconds(packet * PACKET_SECONDS)}
          </b>
          <Range
            label="Packet"
            value={packet}
            set={(i) => seek(i * PACKET_SECONDS)}
            max={lastPacket}
          />
          <Range label="Sample" value={sample} set={setSample} max={lastSample} />
          <p>
            PCM value {trace.pcm[sampleIndex]} · normalized{' '}
            {(trace.pcm[sampleIndex] / (trace.mic ? 1 : PCM_SCALE)).toFixed(6)}
          </p>
          <p>
            Sample {sampleIndex} falls in analysis frames{' '}
            {Math.max(
              0,
              Math.floor((sampleIndex + WINDOW_LEFT - WINDOW_SAMPLES) / MEL_HOP_SAMPLES) + 1,
            )}
            –{Math.min(lastFrame, Math.floor((sampleIndex + WINDOW_LEFT) / MEL_HOP_SAMPLES))}.{' '}
            {trace.mic
              ? 'The microphone provides normalized float32 samples.'
              : 'Divide signed PCM by 32,768 to normalize.'}
          </p>
          <button
            className="listen"
            onClick={() =>
              play(
                word?.start ?? packet * PACKET_SECONDS,
                word?.end ?? (packet + 1) * PACKET_SECONDS,
              )
            }
          >
            <Play size={14} />
            Play {word ? 'word' : 'packet'}
          </button>
          <details>
            <summary>Loop a range</summary>
            <p>Seek on the timeline and set each boundary. Pause playback to stop the loop.</p>
            <div className="token-list">
              <button onClick={() => setFrom(s.time)}>Set start · {seconds(from)}</button>
              <button onClick={() => setTo(s.time)}>Set end · {seconds(to)}</button>
            </div>
            <button className="listen" disabled={from >= to} onClick={() => play(from, to, true)}>
              Loop range
            </button>
          </details>
        </>
      )
    case 'vad':
      return (
        <>
          {silent && (
            <p>
              {trace.vad.some((v) => v[1])
                ? 'The detector heard speech, but no words were recognized.'
                : 'No speech detected. The transcript is empty.'}
            </p>
          )}
          <b>
            {on ? 'Speech' : 'Quiet'} · {(p * 100).toFixed(2)}%
          </b>
          <Range
            label="VAD window"
            max={trace.vad.length - 1}
            value={vadIndex}
            set={(i) => seek(i * VAD_WINDOW_SECONDS)}
          />
          <p>
            Window {vadIndex} starts at {(vadIndex * VAD_WINDOW_SECONDS).toFixed(3)} s. Speech
            starts above {Math.round(enter * 100)}% and continues above {Math.round(leave * 100)}%.
          </p>
          <Readout
            rows={[
              ['Previous state', wasOn ? 'Speech' : 'Quiet'],
              ['Silero probability', fmt(p)],
              ['Threshold', fmt(threshold)],
              ['Probability > threshold', p > threshold ? 'Speech' : 'Quiet'],
              ['Captured state', on ? 'Speech' : 'Quiet'],
            ]}
          />
        </>
      )
    case 'mel':
      return (
        <>
          <b>
            Streaming frame {feature} · {seconds(feature / MEL_FRAMES_PER_SECOND)}
          </b>
          <Range
            label="Frame"
            max={lastFrame}
            value={feature}
            set={(i) => seek(i / MEL_FRAMES_PER_SECOND)}
          />
          <Range label="Mel band" max={MEL_BANDS - 1} value={band} set={setBand} />
          <div className="trace-result">
            Captured log energy <b>{fmt(trace.mel[feature * MEL_BANDS + band])}</b>
          </div>
          <Inspect s={s} stream>
            {(slice) => <Feature {...{ s, slice, band }} />}
          </Inspect>
        </>
      )
    case 'attention':
      return <Attention s={s} />
    case 'greedy':
      return (
        <Inspect s={s} stream>
          {(slice) => <Greedy {...{ s, slice }} />}
        </Inspect>
      )
    case 'context':
      return pass ? (
        <>
          <b>
            {pass.map.length} retained frames · {seconds(pass.at)} heard
          </b>
          <p>
            {seconds(pass.map[0] * PACKET_SECONDS)} to{' '}
            {seconds((pass.map.at(-1)! + 1) * PACKET_SECONDS)} of original audio, plus 20 padding
            frames.
          </p>
          <details>
            <summary>Frame map</summary>
            <div className="number-grid">
              {pass.map.map((v, i) => (
                <span key={i}>
                  {i} → {v}
                </span>
              ))}
            </div>
          </details>
        </>
      ) : (
        <p>
          {trace.passes.length
            ? 'The first pass runs at ' + seconds(trace.passes[0].at) + '.'
            : 'No full-context pass ran.'}
        </p>
      )
    case 'encoder':
      return (
        <>
          {token ? (
            <>
              <b>Frame {token.frame} · first 64 channels</b>
              <Range label="Channel" value={channel} set={setChannel} max={63} />
              <p>Activation {token.channels[channel].toFixed(7)}</p>
            </>
          ) : (
            <p>Select a pass with a token to see its encoder row.</p>
          )}
          {token && <Inspect s={s}>{(slice) => <Encoder {...{ s, slice }} />}</Inspect>}
        </>
      )
    case 'beam':
      return pass ? (
        <>
          {token && (
            <>
              <table>
                <thead>
                  <tr>
                    <th>Token</th>
                    <th>Advance</th>
                    <th>Log score</th>
                  </tr>
                </thead>
                <tbody>
                  {token.choices.map(([id, jump, score], i) => (
                    <tr key={i} className={id === token.id && jump === token.jump ? 'chosen' : ''}>
                      <td>{piece(trace, id)}</td>
                      <td>+{jump}</td>
                      <td>{score.toFixed(5)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p>
                Four candidates from the same parent at frame {token.frame}. The highlighted row
                follows the winning path. It ranked{' '}
                {token.choices.findIndex(([id, d]) => id === token.id && d === token.jump) + 1} of 4
                for this parent.
              </p>
            </>
          )}
          {!token && <p>No displayed token in this pass. Inspect the search below.</p>}
          <Inspect s={s}>{(slice) => <Beam {...{ s, slice }} />}</Inspect>
        </>
      ) : (
        <p>No search before the first full-context pass.</p>
      )
    case 'turn':
      if (trace.language === 'vi') {
        const timeouts = trace.mic!.timeouts
        return timeouts.length ? (
          <>
            {timeouts.map(({ at, quiet }) => (
              <button key={at} className="turn-row" onClick={() => seek(at)}>
                {seconds(at)} · {quiet} quiet packets
              </button>
            ))}
          </>
        ) : (
          <p>No silence timeout occurred in this recording.</p>
        )
      }
      return trace.checks.length ? (
        <Turns {...{ s, seek, choosePass }} />
      ) : (
        <p>No end-of-turn check ran.</p>
      )
  }
}

export function Details(props: Props) {
  const { s, stage, guided, toggle, select, pick, restart } = props
  const { word, token, frame, trace, passIndex } = s
  const [pinned, pin] = useState<number>()
  const other = pinned === undefined ? undefined : trace.words[pinned][s.words.indexOf(word)]
  const comparison = other?.tokens[word?.tokens.indexOf(token)]
  const guideSteps =
    trace.mic && !trace.words.some((list) => list.length)
      ? steps.filter(([id]) => id === 'audio' || id === 'vad')
      : steps
  const step = guideSteps.findIndex(([id]) => id === stage)
  const description = steps.find(([id]) => id === stage)!
  const [title, Icon, , , color] = nodes[stage]
  const [wide, expand] = useState(false)
  const scroll = useRef<HTMLDivElement>(null)
  useEffect(() => {
    scroll.current!.scrollTop = 0
  }, [stage, guided])
  return (
    <aside className={wide ? 'wide' : ''} aria-label={guided ? 'Walkthrough' : 'Node details'}>
      <div className="detail-top">
        <button
          className="expand-details"
          aria-label={wide ? 'Collapse details' : 'Expand details'}
          title={wide ? 'Collapse details' : 'Expand details'}
          onClick={() => expand(!wide)}
        >
          {wide ? <Shrink /> : <Expand />}
        </button>
        {guided ? (
          <>
            <BookOpen size={18} />
            <b>Walkthrough</b>
            <label>
              Step {step + 1} of {guideSteps.length}
              <ChevronDown size={14} />
              <select
                aria-label="Walkthrough step"
                value={stage}
                onChange={(e) => select(e.target.value as Stage)}
              >
                {guideSteps.map(([id, text], i) => (
                  <option value={id} key={id}>
                    {i + 1}. {text}
                  </option>
                ))}
              </select>
            </label>
            <button aria-label="Close walkthrough" onClick={toggle}>
              <X />
            </button>
          </>
        ) : (
          <>
            <Icon size={18} />
            <b>Node details</b>
            <button className="resume" onClick={toggle}>
              Resume guide
            </button>
          </>
        )}
      </div>
      {guided && (
        <div className="progress-steps">
          {guideSteps.map(([id, name], i) => (
            <button
              key={id}
              aria-label={name}
              title={name}
              className={i <= step ? 'done' : ''}
              onClick={() => select(id)}
            />
          ))}
        </div>
      )}
      <div className="detail-content" ref={scroll}>
        <h2>{guided ? description[1] : title}</h2>
        {stage !== 'text' && (
          <>
            <p>{stepDescription(stage, trace)}</p>
            {stage !== 'attention' && (
              <div className={'large-preview ' + color}>
                <Preview id={stage} s={s} />
              </div>
            )}
          </>
        )}
        <Evidence key={stage} {...props} pinned={pinned} pin={pin} />
        {stage !== 'text' && (
          <p className="trace-source">
            Captured from TinyASR ·{' '}
            {['mel', 'attention', 'greedy'].includes(stage)
              ? 'streaming chunk ' + (s.chunkIndex + 1)
              : ['context', 'encoder', 'beam'].includes(stage)
                ? s.pass
                  ? 'pass ' + (passIndex + 1)
                  : 'waiting for a pass'
                : stage === 'audio'
                  ? 'original PCM'
                  : stage === 'turn'
                    ? trace.language === 'vi'
                      ? 'silence timeout'
                      : 'turn head'
                    : 'Silero'}
            . Calculations marked derived or recomputed use these recorded values.
            {!s.followTime &&
              token &&
              frame === undefined &&
              ['mel', 'attention', 'greedy', 'audio', 'vad'].includes(stage) &&
              ' This token was emitted in padding. The view uses the word’s start time.'}
          </p>
        )}
        {word && !token && (
          <p>
            This word was retained from an earlier prediction. It has no new token in this pass.
          </p>
        )}
        {word && token && (
          <div className="selection-info">
            <div>
              <b lang={trace.language}>{word.text}</b>
              <small>
                {span(word)} · Pass {passIndex + 1}
              </small>
            </div>
            <div className="token-list" role="group" aria-label="Winning tokens">
              {word.tokens.map((t, i) => (
                <button key={i} aria-pressed={token === t} onClick={() => pick(i)}>
                  {trace.vocab[t.id]}
                </button>
              ))}
            </div>
            <p>
              Frame {token.frame} →{' '}
              {frame === undefined
                ? 'silence padding'
                : 'audio frame ' + frame + ' at ' + seconds(frame * PACKET_SECONDS)}
            </p>
            {pinned !== undefined && pinned !== passIndex && (
              <details>
                <summary>Compare with pass {pinned + 1}</summary>
                {comparison && s.pass?.map[0] === trace.passes[pinned].map[0] ? (
                  <>
                    <p>Same word and piece positions in each pass. The text may differ.</p>
                    <Readout
                      rows={[
                        ['Word', other!.text + ' → ' + word.text],
                        ['Piece', trace.vocab[comparison.id] + ' → ' + trace.vocab[token.id]],
                        ['Frame', comparison.frame + ' → ' + token.frame],
                        ['Token log p', fmt(comparison.logp) + ' → ' + fmt(token.logp)],
                        ['Advance', comparison.jump + ' → ' + token.jump],
                        ['Channel 0', fmt(comparison.channels[0]) + ' → ' + fmt(token.channels[0])],
                      ]}
                    />
                  </>
                ) : (
                  <p>No corresponding token position in this sentence.</p>
                )}
              </details>
            )}
            <details>
              <summary>Token details</summary>
              <p>
                Pieces {word.tokens.map((t) => trace.vocab[t.id]).join(' + ')} → displayed “
                {word.text}”. The ▁ marker starts a word. Token 12 is omitted from the display.
              </p>
              <p>
                Token {token.id} · log p {token.logp.toFixed(6)}
                <br />
                Advance {token.jump} frames · log p {token.durationLogp.toFixed(6)}
              </p>
              <p>
                {frame === undefined
                  ? 'TinyASR maps padded emissions to the last retained audio frame.'
                  : 'Original samples ' +
                    frame * PACKET_SAMPLES +
                    '–' +
                    Math.min(trace.pcm.length - 1, frame * PACKET_SAMPLES + PACKET_SAMPLES - 1) +
                    '.'}{' '}
                The word span estimates when the sound occurred. Emission can come later.
              </p>
            </details>
          </div>
        )}
      </div>
      {guided && (
        <div className="step-nav">
          <button disabled={step <= 0} onClick={() => select(guideSteps[step - 1][0])}>
            <ChevronLeft />
            Back
          </button>
          {step === guideSteps.length - 1 ? (
            <button onClick={restart}>
              <RotateCcw />
              Restart
            </button>
          ) : (
            <button onClick={() => select(guideSteps[step + 1][0])}>
              Next step <ArrowRight />
            </button>
          )}
        </div>
      )}
    </aside>
  )
}
