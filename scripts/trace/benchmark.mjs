import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { cpus } from 'node:os'

const cross = process.argv.includes('--cross')
const paced = cross || process.argv.includes('--paced')
const files = new Map(
  Object.entries({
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
  const run = await page.evaluate(
    (opts) =>
      new Promise((resolve, reject) => {
        const worker = new Worker(opts.paced ? '/pace.js' : '/worker.js')
        worker.onerror = (e) => reject(Error(e.message))
        worker.onmessage = ({ data }) => {
          if (data.progress) console.log(data.progress)
          else if (data.error) reject(Error(data.error))
          else resolve(data.result)
        }
        worker.postMessage(opts)
      }),
    { paced, cross, rounds: quick ? 0 : 8, pace: !quick },
  )
  const report = { browser: browser.version(), cpu: cpus()[0].model, hashes, ...run }
  const file = cross
    ? '.tinyasr/cross.json'
    : paced
      ? '.tinyasr/pace.json'
      : quick
        ? '.tinyasr/quick.json'
        : '.tinyasr/benchmark.json'
  writeFileSync(file, JSON.stringify(report, null, 2))
  console.log(file, run.warm ?? run.pairs)
} finally {
  server.close()
  await browser.close()
}
