import { useEffect, useRef, useState } from 'react'
import { connect, type Source } from './audio'
import { assetCache, languages, preferredLanguage, type Language } from './languages'
import { empty, update, type Message, type Session } from './recognition'

type State = 'loading' | 'ready' | 'pending' | 'active' | 'finishing' | 'failed'
export function useDictation(enabled = true) {
  const [state, setState] = useState<State>('loading')
  const [progress, setProgress] = useState(0)
  const [source, setSource] = useState<Source>('mic')
  const [language, setLanguage] = useState(preferredLanguage)
  const [sessions, setSessions] = useState<Partial<Record<Language, Session>>>({})
  const session = sessions[language] ?? empty()
  function resetSession() {
    setSessions((prev) => ({ ...prev, [language]: empty() }))
  }
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  const engine = useRef<Worker | null>(null)
  const controller = useRef<AbortController | null>(null)
  const stopInput = useRef<(() => void) | null>(null)
  const level = useRef(0)
  const cancel = () => {
    controller.current?.abort()
    controller.current = null
    stopInput.current = null
    level.current = 0
  }
  useEffect(() => {
    if (!enabled) return
    const worker = new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module' })
    engine.current = worker
    const fail = (message: string) => {
      console.error(message)
      cancel()
      worker.terminate()
      setState('failed')
      setError(
        'TinyASR couldn’t load or run. Check your connection and use a recent desktop browser.',
      )
    }
    worker.onerror = (e) => fail(e.message)
    worker.onmessage = ({ data: m }: MessageEvent<Message>) => {
      if (m.type === 'progress') setProgress(m.percent)
      if (m.type === 'ready') {
        setState('ready')
        try {
          localStorage.setItem('language', language)
        } catch {
          /* private mode */
        }
      }
      if (m.type === 'error') fail(m.message)
      if (m.type === 'update') {
        setSessions((prev) => ({ ...prev, [language]: update(prev[language] ?? empty(), m) }))
        if (m.done) {
          cancel()
          setState('ready')
        }
      }
    }
    assetCache.then(() => {
      if (engine.current === worker)
        worker.postMessage({ type: 'load', language, refresh: version > 0 })
    })
    return () => {
      engine.current = null
      worker.onmessage = worker.onerror = null
      cancel()
      worker.terminate()
    }
  }, [version, language, enabled])
  function stop() {
    if (!stopInput.current) return
    setState('finishing')
    stopInput.current()
    stopInput.current = null
  }
  async function begin(kind: Source) {
    if (state !== 'ready' || controller.current) return
    setError('')
    setState('pending')
    setSource(kind)
    const control = new AbortController()
    controller.current = control
    const worker = engine.current!
    try {
      const finish = await connect(
        kind,
        languages[language].sample,
        control.signal,
        (chunk) => {
          if (control.signal.aborted) return
          if (chunk === 'end') {
            worker.postMessage('stop')
            return
          }
          let sum = 0
          for (const v of chunk) sum += v * v
          level.current = Math.min(1, Math.sqrt(sum / chunk.length) * 9)
          worker.postMessage(chunk, [chunk.buffer])
        },
        stop,
      )
      if (control.signal.aborted) return
      stopInput.current = finish
      resetSession()
      worker.postMessage('start')
      setState('active')
    } catch (e) {
      if (control.signal.aborted) return
      cancel()
      setState('ready')
      setError(
        kind === 'sample'
          ? 'The sample couldn’t play. Try reloading this page.'
          : e instanceof DOMException && e.name === 'NotAllowedError'
            ? 'Microphone access is blocked. Allow it in your browser’s site settings or play the sample.'
            : 'Microphone unavailable. Check your input device or play the sample.',
      )
    }
  }
  return {
    state,
    language,
    changeLanguage: (next: Language) => {
      if (next === language || controller.current) return
      setError('')
      setState('loading')
      setProgress(0)
      setVersion(0)
      setLanguage(next)
    },
    progress,
    source,
    session,
    level,
    error,
    begin,
    stop,
    clear: () => {
      resetSession()
      if (state !== 'failed') setError('')
    },
    retry: () => {
      setError('')
      setState('loading')
      setProgress(0)
      setVersion((v) => v + 1)
    },
    dismiss: () => setError(''),
    cancel: () => {
      cancel()
      setState('ready')
    },
  }
}
