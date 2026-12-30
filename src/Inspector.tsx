import { useEffect, useRef, useState } from 'react'
import { Activity, ArrowRight, ChevronDown, Cpu } from 'lucide-react'
import { languages, type Language } from './languages'
import type { Session } from './recognition'

export function Inspector({ session: s, language }: { session: Session; language: Language }) {
  const model = languages[language]
  const [expanded, toggle] = useState(false)
  const [tab, setTab] = useState('Prediction history')
  const box = useRef<HTMLElement>(null)
  const timing = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  useEffect(() => {
    const el = timing.current
    if (!s.seconds) follow.current = true
    if (el && follow.current && expanded) el.scrollTop = el.scrollHeight
  }, [s.final, s.predicted, expanded, tab])
  const rows = s.rows.filter((row) => tab !== 'Revisions' || row.label === 'Revision')
  const words = [...s.final, ...s.predicted]
  return (
    <section className="inspector paper" ref={box}>
      <button
        className="expand"
        aria-expanded={expanded}
        aria-controls="details"
        onClick={() => {
          toggle(!expanded)
          if (!expanded)
            requestAnimationFrame(() =>
              box.current?.scrollIntoView({
                block: 'nearest',
                behavior: matchMedia('(prefers-reduced-motion: reduce)').matches
                  ? 'instant'
                  : 'smooth',
              }),
            )
        }}
      >
        <Activity size={20} className="activity" />
        <span>Model inspector</span>
        <span className="spec">
          WebAssembly <i /> INT4 <i /> {(model.bytes / 1048576).toFixed(1)} MiB
        </span>
        <ChevronDown className="arrow" size={18} />
      </button>
      <div id="details" hidden={!expanded}>
        <div className="stats">
          {[
            ['First text', s.first ? s.first.toFixed(2) + ' s' : '—', 'Audio before first result'],
            [
              'Compute time',
              s.seconds ? Math.round(s.compute) + ' ms' : '—',
              s.compute
                ? ((1000 * s.seconds) / s.compute).toFixed(1) + '× real-time speed'
                : 'Total recognition time',
            ],
            ['Predictions', s.predictions, 'Partial text updates'],
            ['Revisions', s.revisions, 'Edits to earlier text'],
          ].map(([label, value, note]) => (
            <div key={label}>
              <span>{label}</span>
              <strong>{value}</strong>
              <small>{note}</small>
            </div>
          ))}
        </div>
        <div className="tabs">
          {['Prediction history', 'Revisions', 'Word timing'].map((t) => (
            <button
              key={t}
              aria-pressed={t === tab}
              onClick={() => {
                follow.current = true
                setTab(t)
              }}
            >
              {t}
            </button>
          ))}
        </div>
        {tab === 'Word timing' ? (
          <div
            className="timing scroll"
            key={language}
            ref={timing}
            onScroll={(e) => {
              const el = e.currentTarget
              follow.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 32
            }}
          >
            {!words.length ? (
              <p>Recognized words will appear here with their start and end times.</p>
            ) : (
              words.map((w, i) => (
                <div lang={language} key={i} className={i >= s.final.length ? 'tentative' : ''}>
                  {w.text}
                  <small>
                    {w.start.toFixed(2)}–{w.end.toFixed(2)} s
                  </small>
                </div>
              ))
            )}
          </div>
        ) : (
          <div className="history scroll" key={language + tab}>
            {!rows.length ? (
              <p>
                {tab === 'Revisions'
                  ? 'No revisions yet. Changes to spelling, wording or punctuation will appear here.'
                  : 'Start dictation or play the sample to see how predictions change.'}
              </p>
            ) : (
              rows.map((row, i) => (
                <div className="row" key={row.at + row.label + row.after + (s.rows.length - i)}>
                  <time>{row.at.toFixed(2)} s</time>
                  <b className={row.label}>{row.label}</b>
                  <span lang={row.label === 'Pause' ? 'en' : language}>
                    {row.label === 'Revision' && (
                      <>
                        <del>{row.before || '∅'}</del> <ArrowRight size={14} />{' '}
                      </>
                    )}
                    {row.after || '∅'}
                  </span>
                </div>
              ))
            )}
          </div>
        )}
        <div className="specs">
          <Cpu size={15} /> {model.name} · 16 kHz mono · 40 ms frames · Beam width 4
          {tab !== 'Word timing' && <span>Latest 200 events · Newest first</span>}
        </div>
      </div>
    </section>
  )
}
