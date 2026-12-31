import { lazy, Suspense, useState, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowUpRight,
  Check,
  ChevronsUpDown,
  Clock3,
  Copy,
  Download,
  Globe2,
  LockKeyhole,
  Mic,
  Moon,
  Workflow,
  Play,
  RotateCw,
  Square,
  Sun,
  Trash2,
  X,
} from 'lucide-react'
import { useDictation } from './useDictation'
import { codes, languages, type Language } from './languages'
import { phrase } from './recognition'
import { Wave } from './Wave'
import { Inspector } from './Inspector'
import './style.css'

function clock(seconds: number) {
  const pair = (n: number) => String(Math.floor(n)).padStart(2, '0')
  return pair(seconds / 60) + ':' + pair(seconds % 60)
}

const Explorer = lazy(() => import('./explorer/Explorer'))
function App() {
  const [exploring, setExploring] = useState(location.hash === '#/explorer')
  const [visitedDemo, setVisitedDemo] = useState(!exploring)
  const d = useDictation(visitedDemo),
    s = d.session
  const [dark, setDark] = useState(() => {
    try {
      const saved = localStorage.getItem('theme')
      return saved ? saved === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches
    } catch {
      return false
    }
  })
  const model = languages[d.language]
  const [notice, setNotice] = useState('')
  const transcript = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const count = s.final.length + s.predicted.length
  const text = phrase([...s.final, ...s.predicted])
  const active = d.state === 'active',
    waiting = d.state === 'pending',
    ready = d.state === 'ready'
  const failed = d.state === 'failed',
    loading = d.state === 'loading'
  const status = loading
    ? 'Loading ' + model.name + ' ' + d.progress + '%'
    : failed
      ? 'Model unavailable'
      : waiting
        ? d.source === 'mic'
          ? 'Waiting for microphone'
          : 'Opening sample'
        : active
          ? d.source === 'mic'
            ? 'Listening'
            : 'Playing sample'
          : ready
            ? 'Model ready'
            : 'Finalizing'
  useEffect(() => {
    if (!notice) return
    const id = setTimeout(() => setNotice(''), 2100)
    return () => clearTimeout(id)
  }, [notice])
  useEffect(() => {
    const el = transcript.current
    if (!el) return
    if (!count) follow.current = true
    if (follow.current) el.scrollTop = el.scrollHeight
  }, [text, count, exploring])
  useEffect(() => {
    const navigate = () => {
      const next = location.hash === '#/explorer'
      if (!next) setVisitedDemo(true)
      setExploring(next)
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [])
  useEffect(() => {
    document.title = exploring
      ? 'Model Explorer · Speak and See'
      : 'Speak and See (SnS) · Live dictation'
    if (exploring && waiting) d.cancel()
    if (exploring && active) d.stop()
  }, [exploring, waiting, active])
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setNotice('Copied')
    } catch {
      setNotice('Select the transcript to copy it manually.')
    }
  }
  function download() {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([text + '\n'], { type: 'text/plain;charset=utf-8' }))
    a.download = 'sns-transcript.txt'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  const theme = (
    <button
      className="icon theme"
      aria-label={dark ? 'Use light theme' : 'Use dark theme'}
      onClick={() => {
        setDark(!dark)
        try {
          localStorage.setItem('theme', dark ? 'light' : 'dark')
        } catch {
          /* private mode */
        }
      }}
    >
      {dark ? <Sun /> : <Moon />}
    </button>
  )
  if (exploring)
    return (
      <div className={dark ? 'app dark' : 'app'}>
        <Suspense fallback={<div role="status">Opening Model Explorer…</div>}>
          <Explorer theme={theme} />
        </Suspense>
      </div>
    )
  return (
    <div className={dark ? 'app dark' : 'app'}>
      <header>
        <div className="nav">
          <h1>
            <img src="/mark.svg" alt="" />
            <span className="brand-name">Speak and See</span>
            <abbr title="Speak and See" className="brand-short">
              SnS
            </abbr>
          </h1>
          <span className={'status ' + d.state} role="status">
            <i />
            {status}
          </span>
          <a className="explorer-link" href="#/explorer" aria-label="Model Explorer">
            <Workflow size={16} /> <span>Model Explorer</span>
          </a>
          <a
            href="https://huggingface.co/TelegramMessenger/TinyASR"
            target="_blank"
            rel="noreferrer"
          >
            TinyASR <ArrowUpRight size={14} />
          </a>
          {theme}
        </div>
      </header>
      <main>
        <Wave active={active} level={d.level} />
        <div className="controls">
          {active || waiting || d.state === 'finishing' ? (
            <button
              className="primary stop"
              onClick={waiting ? d.cancel : d.stop}
              disabled={d.state === 'finishing'}
            >
              <Square fill="currentColor" size={15} />
              {waiting
                ? 'Cancel'
                : d.state === 'finishing'
                  ? 'Finalizing…'
                  : d.source === 'mic'
                    ? 'Stop dictation'
                    : 'Stop sample'}
              <span>{clock(s.seconds)}</span>
            </button>
          ) : failed ? (
            <button className="primary" onClick={d.retry}>
              <RotateCw size={17} />
              Retry loading
            </button>
          ) : (
            <>
              <button className="primary" disabled={!ready} onClick={() => d.begin('mic')}>
                <Mic size={20} fill="currentColor" />
                {loading ? 'Loading ' + d.progress + '%' : 'Start dictation'}
              </button>
              <button className="secondary" disabled={!ready} onClick={() => d.begin('sample')}>
                <Play size={15} fill="currentColor" />
                Play sample
              </button>
            </>
          )}
        </div>
        {d.error && (
          <div role="alert">
            {d.error}
            {!failed && (
              <button className="icon" aria-label="Dismiss" onClick={d.dismiss}>
                <X />
              </button>
            )}
          </div>
        )}
        <div className="workspace">
          <section className="paper transcript">
            <div className="toolbar">
              <h2>Transcript</h2>
              <label className="language">
                <Globe2 size={15} />
                {model.name}
                <ChevronsUpDown size={14} />
                <select
                  aria-label="Spoken language"
                  value={d.language}
                  disabled={active || waiting || d.state === 'finishing'}
                  onChange={(event) => {
                    setNotice('')
                    follow.current = true
                    d.changeLanguage(event.target.value as Language)
                  }}
                >
                  {codes.map((code) => (
                    <option key={code} value={code}>
                      {languages[code].name}
                    </option>
                  ))}
                </select>
              </label>
              <span role="status" className="notice">
                {notice}
              </span>
              <div className="actions">
                <button
                  className="icon"
                  title="Copy transcript"
                  aria-label="Copy transcript"
                  disabled={!count}
                  onClick={copy}
                >
                  {notice === 'Copied' ? <Check /> : <Copy />}
                </button>
                <button
                  className="icon"
                  title="Download text"
                  aria-label="Download text"
                  disabled={!count}
                  onClick={download}
                >
                  <Download />
                </button>
              </div>
              <button
                className="icon clear"
                title="Clear transcript"
                aria-label="Clear transcript"
                disabled={(!ready && !failed) || (!count && !s.seconds)}
                onClick={d.clear}
              >
                <Trash2 />
              </button>
            </div>
            <div
              className="text scroll"
              ref={transcript}
              role="region"
              aria-label="Transcription"
              lang={count ? d.language : 'en'}
              tabIndex={0}
              onScroll={(e) => {
                const el = e.currentTarget
                follow.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 32
              }}
            >
              {count ? (
                <>
                  <span aria-live="polite">{phrase(s.final)}</span>
                  {s.final.length > 0 && s.predicted.length > 0 ? ' ' : ''}
                  <span className="tentative">
                    {s.predicted.map((w, i) => (
                      <span className="prediction" key={i + w.text}>
                        {i ? ' ' : ''}
                        {w.text}
                      </span>
                    ))}
                  </span>
                  {active && <i className="caret" />}
                </>
              ) : (
                <span className="placeholder">
                  <i className="caret" />
                  {active
                    ? 'Listening…'
                    : s.seconds
                      ? 'No speech detected. Try again.'
                      : 'Your words will appear here…'}
                </span>
              )}
            </div>
            <div className="metadata">
              <Clock3 size={15} />
              <span>{clock(s.seconds)}</span>
              <i />
              {count} {count === 1 ? 'word' : 'words'}
              {ready && count > 0 && (
                <span className="session-note">Starting again replaces this transcript.</span>
              )}
              <div className="legend">
                <i />
                Final <i />
                Predicted
              </div>
            </div>
          </section>
          <Inspector session={s} language={d.language} live={active || d.state === 'finishing'} />
          <footer>
            <LockKeyhole size={14} />
            Audio stays on your device
            {d.language !== 'en' && (
              <a href="/sample-credits.txt" target="_blank" rel="noreferrer">
                Sample credits <ArrowUpRight size={13} />
              </a>
            )}
          </footer>
        </div>
      </main>
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
