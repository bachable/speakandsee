import { englishSample } from './models'
import { PACKET_SECONDS } from '../model'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, BookOpen, FileAudio2, RotateCw, Info, X, Mic, Trash2 } from 'lucide-react'
import { languages } from '../languages'
import type { ExplorerLanguage } from './runtime'
import { clamp, loadTrace, selection, wordKey, type Trace, type TracedWord } from './trace'
import { Graph, type Stage } from './Graph'
import { Details } from './Details'
import { Timeline } from './Timeline'
import { Live } from './Live'
import { audioURL, microphone, type MicState } from './microphone'
import './explorer.css'

type RecordingSource = ExplorerLanguage | false

export default function Explorer({ theme }: { theme: ReactNode }) {
  const [source, change] = useState({ mic: false as RecordingSource, version: 0, refresh: false })
  return (
    <Source
      key={source.version}
      theme={theme}
      mic={source.mic}
      refresh={source.refresh}
      replace={(mic, refresh = false) => change({ mic, refresh, version: source.version + 1 })}
    />
  )
}

function Source({
  theme,
  mic,
  refresh,
  replace,
}: {
  theme: ReactNode
  mic: RecordingSource
  refresh: boolean
  replace: (mic: RecordingSource, refresh?: boolean) => void
}) {
  const session = useRef<ReturnType<typeof microphone> | null>(null)
  const [state, update] = useState<MicState>({ status: 'loading' })
  const info = useRef<HTMLDialogElement>(null)
  const [trace, setTrace] = useState<Trace>()
  const [failed, setFailed] = useState(false)
  const [version, setVersion] = useState(0)
  const [guided, setGuided] = useState(true)
  const [guide, setGuide] = useState<Stage>('text')
  const [free, setFree] = useState<Stage>('text')
  const toggle = () => {
    if (guided) setFree(guide)
    setGuided(!guided)
  }
  useEffect(() => {
    if (mic) {
      try {
        session.current = microphone(
          mic,
          (next) => {
            update(next)
            if (next.status === 'failed') setTrace(undefined)
            if (next.status === 'replay' && next.trace) {
              setTrace(next.trace)
              if (!next.trace.words.some((words) => words.length)) setGuide('vad')
            }
          },
          refresh,
        )
      } catch {
        update({ status: 'failed', error: 'The trace worker is unavailable.' })
      }
      const leave = () => {
        session.current?.dispose()
        replace(false)
      }
      window.addEventListener('pagehide', leave)
      return () => {
        window.removeEventListener('pagehide', leave)
        session.current?.dispose()
      }
    }
    const controller = new AbortController()
    loadTrace(controller.signal)
      .then(setTrace)
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
    return () => controller.abort()
  }, [version])
  const about = mic ? 'About this recording' : 'About the English sample trace'
  return (
    <div className="explorer">
      <header>
        <a href="#/" title="Back to live dictation" aria-label="Back to live dictation">
          <ArrowLeft size={19} />
        </a>
        <h1>
          <img src="/mark.svg" alt="" />
          Model Explorer
        </h1>
        {(!mic || trace) && (
          <button
            className="source-name"
            aria-label={about}
            onClick={() => info.current?.showModal()}
          >
            <FileAudio2 size={17} />
            {mic ? languages[mic].name + ' recording' : 'English sample'} <Info size={15} />
          </button>
        )}
        {mic && (
          <button
            className="source-action"
            aria-label="English sample"
            title="Return to English sample"
            onClick={() => replace(false)}
          >
            <FileAudio2 size={17} />
            <span>English sample</span>
          </button>
        )}
        {(!mic || trace) &&
          (['en', 'vi'] as const).map((language) => {
            const label =
              mic === language ? 'Record again' : 'Record in ' + languages[language].name
            return (
              <button
                key={language}
                className="source-action record"
                data-code={language.toUpperCase()}
                aria-label={label}
                title={label}
                onClick={() => replace(language)}
              >
                <Mic size={17} />
                <span>{label}</span>
              </button>
            )
          })}
        {mic && trace && (
          <button
            className="source-action"
            aria-label="Clear recording"
            title="Clear recording"
            onClick={() => replace(false)}
          >
            <Trash2 size={17} />
          </button>
        )}
        {trace && (
          <button
            className="guide-button"
            aria-label="Walkthrough"
            aria-pressed={guided}
            onClick={toggle}
          >
            <BookOpen size={17} />
            <span>Walkthrough</span>
          </button>
        )}
        {theme}
      </header>
      <dialog ref={info} aria-label={about}>
        <button aria-label="Close trace information" onClick={() => info.current?.close()}>
          <X size={18} />
        </button>
        {trace?.mic ? (
          <>
            <h2>{languages[trace.language].name} microphone recording</h2>
            <p>
              Audio stays in memory until you clear it, change sources or leave Explorer. Numerical
              details replay the original packets using {trace.mic.ticks} saved clock readings.
              TinyASR checks each response against the live run.
            </p>
            <p>
              {trace.mic.deferred} refreshes deferred.{' '}
              {trace.mic.skippedAt
                ? 'Streaming stopped at ' + trace.mic.skippedAt.toFixed(2) + ' s to keep up.'
                : 'Streaming remained on.'}
            </p>
          </>
        ) : (
          <>
            <h2>English sample</h2>
            <p>
              This replay uses a 16-second recording and a saved TinyASR run. The instrumented
              engine matched the original engine at every audio packet and at finish.
            </p>
          </>
        )}
        <p>
          The timeline shows the recording, Silero speech probabilities and streaming log-mel
          features. The purple line spans the audio retained for the selected pass. Dots mark when
          TinyASR reconsidered the sentence.
        </p>
        <p>
          Select a word to inspect its winning tokens. The blue range shows when TinyASR estimated
          the word was spoken. The dashed marker locates a token emission, which can occur later.
          Tokens in silence padding have no original audio.
        </p>
        <p>
          The streaming and full-context paths process sound separately. Attention and greedy tokens
          come from the streaming chunk at the inspected time. Encoder values and beam scores come
          from the selected full-context pass.
        </p>
        <p>
          Numerical details load one recorded chunk or pass at a time. Captured values come from the
          fixed-clock WebAssembly replay. Derived equations use browser arithmetic and can differ
          slightly from the float32 kernels.
        </p>
      </dialog>
      {trace ? (
        <Workspace
          trace={trace}
          guided={guided}
          toggle={toggle}
          stage={guided ? guide : free}
          select={(stage) => {
            if (
              guided &&
              trace.mic &&
              !trace.words.some((list) => list.length) &&
              stage !== 'audio' &&
              stage !== 'vad'
            ) {
              setGuided(false)
              setFree(stage)
            } else if (guided) setGuide(stage)
            else setFree(stage)
          }}
        />
      ) : mic ? (
        <Live
          language={mic}
          state={state}
          begin={() => session.current?.begin()}
          stop={() => session.current?.stop()}
          cancel={() => replace(false)}
          retry={() => replace(mic, state.reloadAssets)}
        />
      ) : (
        <div className="load-state" role="status">
          {failed ? (
            <>
              Couldn’t load the sample trace.
              <button
                onClick={() => {
                  setFailed(false)
                  setVersion(version + 1)
                }}
              >
                <RotateCw size={18} />
                Retry
              </button>
            </>
          ) : (
            'Opening English sample…'
          )}
        </div>
      )}
    </div>
  )
}

type WorkspaceProps = {
  trace: Trace
  guided: boolean
  toggle: () => void
  stage: Stage
  select: (id: Stage) => void
}
function opening(trace: Trace) {
  // Prefer the featured correction when present. A regenerated sample may
  // move it to a different pass or omit it, so use the live fallback below.
  if (!trace.mic) {
    for (let i = 1; i < trace.words.length; i++) {
      const index = trace.words[i].findIndex(
        (word, j) =>
          word.text === englishSample.correction.after &&
          trace.words[i - 1][j]?.text === englishSample.correction.before,
      )
      if (index >= 0) return { first: i, startWord: index }
    }
  }
  for (let i = 1; i < trace.words.length; i++) {
    if (trace.passes[i - 1].map[0] !== trace.passes[i].map[0]) continue
    const index = trace.words[i].findIndex((word, j) => {
      const before = trace.words[i - 1][j]
      return before && word.tokens.length && wordKey(before.text) !== wordKey(word.text)
    })
    if (index >= 0) return { first: i, startWord: index }
  }
  const word = trace.committed.find((w) => w.pass >= 0)
  if (word) return { first: word.pass, startWord: trace.words[word.pass].indexOf(word) }
  const first = trace.words.findIndex((list) => list.length)
  return { first, startWord: first < 0 ? -1 : 0 }
}

function Workspace({ trace, guided, toggle, stage, select }: WorkspaceProps) {
  const { duration } = trace
  const [{ first, startWord }] = useState(() => opening(trace))
  const [time, setTime] = useState(trace.passes[first]?.at ?? 0)
  const [cursor, setCursor] = useState({
    pass: first,
    word: startWord,
    token: 0,
    followTime: false,
  })
  const [playing, setPlaying] = useState(false)
  const [speed, rate] = useState(1)
  const [problem, setProblem] = useState(false)
  const [loop, setLoop] = useState(false)
  const player = useRef<HTMLAudioElement>(null)
  const clip = useRef<[number, number] | null>(null)
  const s = selection(trace, cursor.pass, cursor.word, cursor.token, time, cursor.followTime)

  function stop() {
    player.current!.pause()
    setPlaying(false)
    setLoop(false)
    clip.current = null
  }
  function position(t: number) {
    t = clamp(t, duration)
    player.current!.currentTime = t
    setTime(t)
  }
  function choosePass(i: number, index?: number) {
    stop()
    position(trace.passes[i]?.at ?? 0)
    const words = trace.words[i] ?? []
    const sameSentence = s.pass?.map[0] === trace.passes[i]?.map[0]
    const word = index ?? (sameSentence && words[cursor.word] ? cursor.word : words.length - 1)
    setCursor({ pass: i, word, token: 0, followTime: false })
  }
  function follow(t: number) {
    const pass = trace.passes.reduce((last, p, i) => (p.at <= t + 0.00001 ? i : last), -1)
    const words = trace.words[pass] ?? []
    setCursor((c) =>
      c.pass === pass && c.followTime
        ? c
        : { pass, word: words.length - 1, token: 0, followTime: true },
    )
  }
  function seek(t: number) {
    stop()
    position(t)
    follow(t)
  }
  function start() {
    setProblem(false)
    player.current!.playbackRate = speed
    player.current!.play().catch((e) => {
      if (player.current && e.name !== 'AbortError') {
        stop()
        setProblem(true)
      }
    })
  }
  function play(a: number, b: number, repeat = false) {
    stop()
    setLoop(repeat)
    clip.current = [a, Math.min(b, duration)]
    position(a)
    start()
  }
  function transport() {
    if (playing) {
      stop()
      return
    }
    if (time >= duration) seek(0)
    start()
  }
  useEffect(() => {
    const audio = player.current!
    const url = trace.mic ? audioURL(trace.pcm) : '/sample.wav'
    audio.src = url
    audio.currentTime = trace.passes[first]?.at ?? 0
    return () => {
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
      if (trace.mic) URL.revokeObjectURL(url)
    }
  }, [])
  useEffect(() => {
    if (!playing) return
    const audio = player.current!
    let request: number
    function update() {
      const t = audio.currentTime,
        range = clip.current
      if (range && t >= range[1]) {
        if (loop) position(range[0])
        else {
          stop()
          position(range[1])
          return
        }
      } else {
        setTime(t)
        if (!range) follow(t)
      }
      request = requestAnimationFrame(update)
    }
    request = requestAnimationFrame(update)
    return () => cancelAnimationFrame(request)
  }, [playing, loop, trace])
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        document.querySelector('dialog[open]') ||
        (e.target as HTMLElement).closest('button,a,input,select,summary,[role=slider]')
      )
        return
      if (e.code === 'Space') {
        e.preventDefault()
        transport()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  function chooseWord(i: number) {
    stop()
    setCursor({ ...cursor, word: i, token: 0, followTime: false })
    position(s.words[i].start)
  }
  function pick(token: number) {
    stop()
    setCursor({ ...cursor, token, followTime: false })
    const frame = s.pass!.map[s.word.tokens[token].frame]
    position(frame === undefined ? s.pass!.at : frame * PACKET_SECONDS)
  }
  function chooseFinal(w: TracedWord) {
    if (w.pass < 0) return seek(w.start)
    choosePass(w.pass, trace.words[w.pass].indexOf(w))
    position(w.start)
  }
  return (
    <>
      <audio
        ref={player}
        preload="auto"
        onPlay={() => setPlaying(true)}
        onEnded={() => {
          if (loop && clip.current) {
            position(clip.current[0])
            start()
            return
          }
          stop()
          setTime(duration)
          follow(duration)
        }}
      />
      {problem && (
        <div className="play-error" role="alert">
          Couldn’t play the audio. Try again.
        </div>
      )}
      <div className="explorer-body">
        <Graph {...{ s, stage, select, choosePass, chooseWord }} />
        <Details
          {...{ s, stage, select, guided, toggle, choosePass, play, pick, seek }}
          restart={() => {
            choosePass(first, startWord)
            select(first < 0 ? 'audio' : 'text')
          }}
        />
      </div>
      <Timeline
        {...{ s, playing, seek, choosePass, speed, loop }}
        toggle={transport}
        select={chooseFinal}
        rate={(v) => {
          player.current!.playbackRate = v
          rate(v)
        }}
        toggleLoop={() => {
          if (loop) stop()
          else if (s.word) play(s.word.start, s.word.end, true)
        }}
      />
    </>
  )
}
