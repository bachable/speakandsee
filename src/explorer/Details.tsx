import { useEffect, useRef, useState } from 'react'
import { ArrowRight, ChevronLeft, BookOpen, Play, RotateCcw, ChevronDown, X } from 'lucide-react'
import { Preview, nodes, type Stage } from './Graph'
import { seconds, span, type Selection } from './trace'
import { diff, phrase } from '../recognition'

export const steps: [Stage, string, string][] = [
  [
    'text',
    'A changing prediction',
    'Compare two readings of the same sentence as TinyASR hears more audio.',
  ],
  [
    'audio',
    'Hear the input',
    'TinyASR reads the recording in packets of 640 samples. Each packet covers 40 milliseconds.',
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
type Props = {
  s: Selection
  stage: Stage
  guided: boolean
  toggle: () => void
  select: (id: Stage) => void
  choosePass: (i: number) => void
  pick: (i: number) => void
  play: (a: number, b: number) => void
  restart: () => void
}

function Comparison({ s, choosePass, play }: Pick<Props, 's' | 'choosePass' | 'play'>) {
  const { trace, words, passIndex: i, pass } = s
  const previous = trace.words[i - 1] ?? []
  const before = trace.passes[i - 1]
  const change = diff(previous, words)
  const revised = !!change.before && !!change.after
  const gap = before && pass ? Math.round((pass.at - before.at) * 1000) : 0
  return (
    <>
      <p>
        {revised ? (
          <>
            After hearing <b>{gap} ms</b> more audio, TinyASR changed its prediction.
          </>
        ) : pass?.final && !words.length ? (
          'The recording has ended. Open Final words to inspect the committed transcript.'
        ) : !words.length ? (
          'No full-context words in this pass. Play the sample or move to the next pass.'
        ) : pass?.final ? (
          'TinyASR committed these words. Their timing can differ from earlier predictions.'
        ) : change.after ? (
          'More audio extended the prediction.'
        ) : (
          'The words stayed the same in these two passes.'
        )}
      </p>
      <div className="comparison">
        {[i - 1, i]
          .filter((n) => n >= 0)
          .map((n) => {
            const current = n === i,
              p = trace.passes[n],
              list = trace.words[n]
            const changed = current ? change.after : change.before
            const part = changed || phrase(list.slice(-4))
            return (
              <button key={n} onClick={() => choosePass(n)} aria-pressed={current}>
                <small>
                  Pass {n + 1}
                  <time>{seconds(p.at)}</time>
                </small>
                <strong>
                  {part ? revised && !current ? <del>{part}</del> : part : 'No words'}
                </strong>
              </button>
            )
          })}
      </div>
      {gap > 0 && (
        <button className="listen" onClick={() => play(before.at, pass!.at)}>
          <Play size={13} fill="currentColor" />
          Hear the extra {gap} ms
        </button>
      )}
    </>
  )
}
function Evidence({
  s,
  stage,
  choosePass,
  play,
}: Pick<Props, 's' | 'stage' | 'choosePass' | 'play'>) {
  const { trace, focus, word, token, pass, feature, chunk, chunkIndex, vadIndex, turn } = s
  const commitIndex = trace.passes.findIndex(
    (p, i) => i >= s.passIndex && p.final && trace.words[i].length > 0,
  )
  const [band, setBand] = useState(40)
  const [query, setQuery] = useState(8)
  const [channel, setChannel] = useState(0)
  const [sample, setSample] = useState(0)
  const packet = Math.min(399, Math.floor(focus * 25 + 1e-6))
  const attention = trace.attention.subarray(
    (chunkIndex * 16 + query) * 144,
    (chunkIndex * 16 + query + 1) * 144,
  )
  const peak = Math.max(...attention)
  const [p, on] = trace.vad[vadIndex]
  const control = (name: string, value: number, set: (n: number) => void, max: number) => (
    <label className="value-picker">
      {name} {value}
      <input type="range" min="0" max={max} value={value} onChange={(e) => set(+e.target.value)} />
    </label>
  )
  switch (stage) {
    case 'text':
      return <Comparison {...{ s, choosePass, play }} />
    case 'audio':
      return (
        <>
          <b>
            Packet {packet} · {seconds(packet * 0.04)}
          </b>
          {control('Sample', sample, setSample, 639)}
          <p>
            PCM value {trace.pcm[packet * 640 + sample]} · normalized{' '}
            {(trace.pcm[packet * 640 + sample] / 32768).toFixed(6)}
          </p>
          <button
            className="listen"
            onClick={() => play(word?.start ?? packet * 0.04, word?.end ?? (packet + 1) * 0.04)}
          >
            <Play size={14} />
            Play {word ? 'word' : 'packet'}
          </button>
        </>
      )
    case 'vad':
      return (
        <>
          <b>
            {on ? 'Speech' : 'Quiet'} · {(p * 100).toFixed(2)}%
          </b>
          <p>
            Window {vadIndex} starts at {(vadIndex * 0.032).toFixed(3)} s. Speech starts above 50%
            and continues above 35%.
          </p>
        </>
      )
    case 'mel':
      return (
        <>
          <b>
            Streaming frame {feature} · {seconds(feature * 0.01)}
          </b>
          {control('Mel band', band, setBand, 79)}
          <p>Log energy {trace.mel[feature * 80 + band].toFixed(6)}</p>
          <details>
            <summary>Feature calculation</summary>Each 400-sample window is centered, pre-emphasized
            and tapered. A 512-point Fourier transform gives the power spectrum. The band value is
            ln(max(Σ weight × power, ε)).
          </details>
        </>
      )
    case 'attention':
      return (
        <>
          <b>Chunk {chunkIndex + 1} · layer 1 · head 0</b>
          {control('Query', query, setQuery, 15)}
          <p>
            Key {attention.indexOf(peak)} has the highest weight at {peak.toFixed(6)}. The first 128
            slots hold history. The last 16 are new.
          </p>
          <details>
            <summary>All 144 weights</summary>
            <div className="number-grid">
              {Array.from(attention, (v, i) => (
                <span key={i}>
                  {i} · {v.toPrecision(4)}
                </span>
              ))}
            </div>
          </details>
        </>
      )
    case 'greedy':
      return (
        <>
          <b>
            Chunk {chunkIndex + 1} · emitted at {seconds(chunk.at)}
          </b>
          <table>
            <thead>
              <tr>
                <th>Piece</th>
                <th>Frame</th>
                <th>Log p</th>
              </tr>
            </thead>
            <tbody>
              {chunk.tokens.map(([id, frame, p], i) => (
                <tr key={i}>
                  <td>{trace.vocab[id]}</td>
                  <td>{frame}</td>
                  <td>{p.toFixed(5)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>The streaming path runs separately from the full-context search.</p>
        </>
      )
    case 'context':
      return pass ? (
        <>
          <b>
            {pass.map.length} retained frames · {seconds(pass.at)} heard
          </b>
          <p>
            {seconds(pass.map[0] * 0.04)} to {seconds((pass.map.at(-1)! + 1) * 0.04)} of original
            audio, plus 20 padding frames.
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
        <p>The first pass runs at {seconds(trace.passes[0].at)}.</p>
      )
    case 'encoder':
      return (
        <>
          {token ? (
            <>
              <b>Frame {token.frame} · first 64 channels</b>
              {control('Channel', channel, setChannel, 63)}
              <p>Activation {token.channels[channel].toFixed(7)}</p>
            </>
          ) : (
            <p>Select a pass with a token to see its encoder row.</p>
          )}
          <details>
            <summary>Six encoder stacks</summary>
            <table>
              <thead>
                <tr>
                  <th>Stack</th>
                  <th>Layers</th>
                  <th>Width</th>
                  <th>Heads</th>
                </tr>
              </thead>
              <tbody>
                {[
                  [2, 192, 4],
                  [2, 256, 4],
                  [3, 384, 4],
                  [3, 512, 8],
                  [3, 384, 4],
                  [2, 256, 4],
                ].map((row, i) => (
                  <tr key={i}>
                    <td>{i + 1}</td>
                    {row.map((v, j) => (
                      <td key={j}>{v}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )
    case 'beam':
      return token ? (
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
                  <td>{id ? trace.vocab[id] : 'Blank'}</td>
                  <td>+{jump}</td>
                  <td>{score.toFixed(5)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            Four candidates from the same parent at frame {token.frame}. The highlighted row follows
            the winning path.
          </p>
          <details>
            <summary>How the scores work</summary>Parent log score + token log p + advance log p.
            Identical histories can merge. The winning sequence finished at {pass!.score.toFixed(5)}
            .
          </details>
        </>
      ) : (
        <p>No token decision in this pass.</p>
      )
    case 'turn':
      return (
        <>
          <b>
            {turn
              ? 'Last check at ' + seconds(turn.at) + ' · ' + (turn.p * 100).toFixed(1) + '%'
              : 'No check yet'}
          </b>
          <p>Scores above 50% favor ending the sentence. These checks cover the whole recording.</p>
          {trace.turns.map((t) => (
            <div className="turn-row" key={t.at}>
              <span>{seconds(t.at)}</span>
              <meter min={0} max={1} value={t.p} />
              {(t.p * 100).toFixed(1)}%
            </div>
          ))}
          {commitIndex >= 0 && (
            <button className="listen" onClick={() => choosePass(commitIndex)}>
              View commit at {seconds(trace.passes[commitIndex].at)}
            </button>
          )}
        </>
      )
  }
}

export function Details(props: Props) {
  const { s, stage, guided, toggle, select, pick, restart } = props
  const { word, token, frame, trace, passIndex } = s
  const step = steps.findIndex(([id]) => id === stage)
  const [title, Icon, , , color] = nodes[stage]
  const scroll = useRef<HTMLDivElement>(null)
  useEffect(() => {
    scroll.current!.scrollTop = 0
  }, [stage, guided])
  return (
    <aside aria-label={guided ? 'Walkthrough' : 'Node details'}>
      <div className="detail-top">
        {guided ? (
          <>
            <BookOpen size={18} />
            <b>Walkthrough</b>
            <label>
              Step {step + 1} of {steps.length}
              <ChevronDown size={14} />
              <select
                aria-label="Walkthrough step"
                value={stage}
                onChange={(e) => select(e.target.value as Stage)}
              >
                {steps.map(([id, text], i) => (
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
          {steps.map(([id, name], i) => (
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
        <h2>{guided ? steps[step][1] : title}</h2>
        {stage !== 'text' && (
          <>
            <p>{steps[step][2]}</p>
            <div className={'large-preview ' + color}>
              <Preview id={stage} s={s} />
            </div>
          </>
        )}
        <Evidence key={stage} {...props} />
        {word && token && (
          <div className="selection-info">
            <div>
              <b>{word.text}</b>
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
                : 'audio frame ' + frame + ' at ' + seconds(frame * 0.04)}
            </p>
            <details>
              <summary>Token details</summary>
              <p>
                Token {token.id} · log p {token.logp.toFixed(6)}
                <br />
                Advance {token.jump} frames · log p {token.durationLogp.toFixed(6)}
              </p>
              <p>
                {frame === undefined
                  ? 'TinyASR maps padded emissions to the last retained audio frame.'
                  : 'Original samples ' + frame * 640 + '–' + (frame * 640 + 639) + '.'}{' '}
                The word span estimates when the sound occurred. Emission can come later.
              </p>
            </details>
          </div>
        )}
      </div>
      {guided && (
        <div className="step-nav">
          <button disabled={!step} onClick={() => select(steps[step - 1][0])}>
            <ChevronLeft />
            Back
          </button>
          {step === steps.length - 1 ? (
            <button onClick={restart}>
              <RotateCcw />
              Restart
            </button>
          ) : (
            <button onClick={() => select(steps[step + 1][0])}>
              Next step <ArrowRight />
            </button>
          )}
        </div>
      )}
    </aside>
  )
}
