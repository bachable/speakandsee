import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, BookOpen, FileAudio2, RotateCw, Info, X } from 'lucide-react'
import { duration, loadTrace, selection, type Trace, type TracedWord } from './trace'
import { Graph, type Stage } from './Graph'
import { Details } from './Details'
import { Timeline } from './Timeline'
import './explorer.css'

export default function Explorer({ theme }: { theme: ReactNode }) {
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
    const controller = new AbortController()
    loadTrace(controller.signal)
      .then(setTrace)
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
    return () => controller.abort()
  }, [version])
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
        <button
          className="source-name"
          aria-label="About the English sample trace"
          onClick={() => info.current?.showModal()}
        >
          <FileAudio2 size={17} />
          English sample <Info size={15} />
        </button>
        <button
          className="guide-button"
          aria-label="Walkthrough"
          aria-pressed={guided}
          onClick={toggle}
        >
          <BookOpen size={17} />
          <span>Walkthrough</span>
        </button>
        {theme}
      </header>
      <dialog ref={info} aria-label="About the English sample trace">
        <button aria-label="Close trace information" onClick={() => info.current?.close()}>
          <X size={18} />
        </button>
        <h2>English sample</h2>
        <p>
          This replay uses a 16-second recording and a saved TinyASR run. The instrumented engine
          matched the original engine at every audio packet and at finish.
        </p>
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
          select={guided ? setGuide : setFree}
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
function Workspace({ trace, guided, toggle, stage, select }: WorkspaceProps) {
  const first = trace.passes.findIndex((p) => p.at === 2.72)
  const startWord = trace.words[first].findIndex((w) => w.text === 'Stockholm')
  const [time, setTime] = useState(trace.passes[first].at)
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
      if (e.name !== 'AbortError') {
        stop()
        setProblem(true)
      }
    })
  }
  function play(a: number, b: number, repeat = false) {
    stop()
    setLoop(repeat)
    clip.current = [a, b]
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
    audio.currentTime = trace.passes[first].at
    return () => audio.pause()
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
      if ((e.target as HTMLElement).closest('button,a,input,select,summary,[role=slider]')) return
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
    position(frame === undefined ? s.pass!.at : frame * 0.04)
  }
  function chooseFinal(w: TracedWord) {
    choosePass(w.pass, trace.words[w.pass].indexOf(w))
    position(w.start)
  }
  return (
    <>
      <audio
        ref={player}
        src="/sample.wav"
        preload="auto"
        onPlay={() => setPlaying(true)}
        onEnded={() => {
          stop()
          setTime(duration)
          follow(duration)
        }}
      />
      {problem && (
        <div className="play-error" role="alert">
          Couldn’t play the sample. Try reloading this page.
        </div>
      )}
      <div className="explorer-body">
        <Graph {...{ s, stage, select, choosePass, chooseWord }} />
        <Details
          {...{ s, stage, select, guided, toggle, choosePass, play, pick, seek }}
          restart={() => {
            choosePass(first, startWord)
            select('text')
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
