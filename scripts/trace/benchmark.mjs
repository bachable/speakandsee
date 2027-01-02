import { Tag } from '../../src/explorer/traceFormat.ts'
import { CHUNK_FRAMES, englishSample } from '../../src/explorer/models.ts'
import {
  SAMPLE_RATE_HZ,
  PACKET_SAMPLES,
  MEL_BANDS,
  MEL_FRAMES_PER_SECOND,
} from '../../src/model.ts'
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { runtime } from '../../src/explorer/runtime.ts'
import { gunzipSync, gzipSync } from 'node:zlib'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { cpus } from 'node:os'

const explorer = process.argv.includes('--explorer')
const cross = process.argv.includes('--cross')
const paced = cross || process.argv.includes('--paced')
const files = new Map(
  Object.entries({
    ...(explorer
      ? {
          '/explorer.js': 'scripts/trace/explorer.js',
          '/clock.json': 'scripts/trace/english-clock.json',
          '/explorer': '.tinyasr/explorer.wasm',
        }
      : {}),
    ...(paced ? { '/pace.js': 'scripts/trace/pace.js' } : {}),
    '/worker.js': 'scripts/trace/worker.js',
    '/sample.wav': 'public/sample.wav',
    '/model.gz': 'public/engine/en-ru-uk.tzf.gz',
    '/vad.gz': 'public/engine/silero_vad.onnx.gz',
    '/stock': 'public/engine/tinyasr.wasm',
    '/rebuilt': '.tinyasr/rebuilt.wasm',
    '/traced': '.tinyasr/traced.wasm',
  }).map(([url, path]) => [url, readFileSync(path)]),
)
const hashes = Object.fromEntries(
  [...files].map(([key, data]) => [key, createHash('sha256').update(data).digest('hex')]),
)
assert.equal(hashes['/stock'], hashes['/rebuilt'])
assert.equal(
  hashes['/sample.wav'],
  '0749180b7f1c17649571405a075374e2cb5e925184ef7aaec3f1a5c72ba149ff',
)
const server = createServer((req, res) => {
  if (req.url === '/')
    return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html>')
  if (!files.has(req.url)) return res.writeHead(404).end()
  res
    .writeHead(200, {
      'Content-Type': req.url.endsWith('.js') ? 'text/javascript' : 'application/octet-stream',
    })
    .end(files.get(req.url))
})
const browser = await chromium.launch({ channel: 'chrome' })
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const page = await browser.newPage()
  page.on('console', (m) => {
    if (m.type() === 'log') console.log(m.text())
  })
  await page.goto('http://127.0.0.1:' + server.address().port)
  const quick = process.argv.includes('--quick')
  // Let the checked-in live probe locate the vocabulary in the TZF pack.
  // The offline and reference engines still run independently in Chrome.
  const fixture = explorer
    ? {
        Tag,
        CHUNK_FRAMES,
        englishSample,
        SAMPLE_RATE_HZ,
        PACKET_SAMPLES,
        MEL_BANDS,
        MEL_FRAMES_PER_SECOND,
        pieces: runtime(
          readFileSync('public/explorer/live.wasm'),
          gunzipSync(files.get('/model.gz')),
          gunzipSync(files.get('/vad.gz')),
        ).vocab,
      }
    : undefined
  const run = await page.evaluate(
    (opts) =>
      new Promise((resolve, reject) => {
        const worker = new Worker(
          opts.explorer ? '/explorer.js' : opts.paced ? '/pace.js' : '/worker.js',
        )
        worker.onerror = (e) => reject(Error(e.message))
        worker.onmessage = ({ data }) => {
          if (data.progress) console.log(data.progress)
          else if (data.error) reject(Error(data.error))
          else resolve(data.result)
        }
        worker.postMessage(opts)
      }),
    { explorer, paced, cross, rounds: quick ? 0 : 8, pace: !quick, fixture },
  )
  const report = { browser: browser.version(), cpu: cpus()[0].model, hashes, ...run }
  if (explorer) {
    for (const [key, hash] of Object.entries(
      JSON.parse(readFileSync('docs/model-explorer-phase-1.json')).hashes,
    ))
      if (key !== '/worker.js') assert.equal(hashes[key], hash)
    mkdirSync('public/explorer/details', { recursive: true })
    for (const [key, encoded] of Object.entries(report.shards)) {
      const data = Buffer.from(encoded, 'base64')
      assert(data.length <= 1024 * 1024, key + ' exceeds shard budget')
      const compressed = gzipSync(data)
      writeFileSync('public/explorer/details/' + key + '.bin', compressed)
      report.shards[key] = {
        bytes: data.length,
        hash: createHash('sha256').update(data).digest('hex'),
      }
    }
    for (const key of ['mel', 'attention']) {
      writeFileSync(
        'public/explorer/' + key + '.f32',
        new Uint8Array(new Float32Array(report[key]).buffer),
      )
      delete report[key]
    }
    writeFileSync('public/explorer/english.json', JSON.stringify(report) + '\n')
    console.log(
      'Verified English sample',
      report.events.length,
      'events,',
      report.passes.length,
      'passes',
    )
  } else {
    const file = cross
      ? '.tinyasr/cross.json'
      : paced
        ? '.tinyasr/pace.json'
        : quick
          ? '.tinyasr/quick.json'
          : '.tinyasr/benchmark.json'
    writeFileSync(file, JSON.stringify(report, null, 2))
    console.log(file, run.warm ?? run.pairs)
  }
} finally {
  server.close()
  await browser.close()
}
