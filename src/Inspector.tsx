import { BEAM_WIDTH, PACKET_MS, SAMPLE_RATE_HZ } from './model'
import { useRef, useState } from 'react'
import { ChartNoAxesColumn, ArrowRight, ChevronDown, Cpu } from 'lucide-react'
import { languages, type Language } from './languages'
import { WordTimeline } from './WordTimeline'
import type { Session } from './recognition'

const tabs = ['Word timing', 'Prediction history', 'Revisions'] as const

export function Inspector({
  session: s,
  language,
  live,
}: {
  session: Session
  language: Language
  live: boolean
}) {
  const model = languages[language]
  const [expanded, toggle] = useState(false)
  const [tab, setTab] = useState<(typeof tabs)[number]>(tabs[0])
  const box = useRef<HTMLElement>(null)
  const rows = s.rows.filter((row) => tab !== 'Revisions' || row.label === 'Revision')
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
        <ChartNoAxesColumn size={21} className="activity" />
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
        <div className="tabs" style={{ '--tab': tabs.indexOf(tab) } as React.CSSProperties}>
          {tabs.map((t) => (
            <button key={t} aria-pressed={t === tab} onClick={() => setTab(t)}>
              {t}
            </button>
          ))}
        </div>
        {tab === 'Word timing' ? (
          expanded && <WordTimeline key={language} session={s} language={language} live={live} />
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
          <Cpu size={15} /> {model.name} · {SAMPLE_RATE_HZ / 1000} kHz mono · {PACKET_MS} ms frames
          · Beam width {BEAM_WIDTH}
          {tab !== 'Word timing' && <span>Latest 200 events · Newest first</span>}
        </div>
      </div>
    </section>
  )
}
