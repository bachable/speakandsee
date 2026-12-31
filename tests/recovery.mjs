import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { preview } from 'vite'

const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
})
const server = await preview({ preview: { host: '127.0.0.1', port: 0 } })
const url = server.resolvedUrls.local[0]
after(async () => {
  await browser.close()
  await server.close()
})

async function freshPage(t) {
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(10000)
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  return page
}

test('Explorer retries invalid WASM without retaining the bad response', async (t) => {
  const page = await freshPage(t)
  let attempts = 0
  await page.route('**/explorer/live.wasm', (route) =>
    ++attempts === 1 ? route.fulfill({ status: 200, body: 'invalid bytes' }) : route.continue(),
  )
  await page.goto(url + '#/explorer')
  await page.getByRole('button', { name: 'Record in English' }).click()
  await page.getByRole('alert').waitFor()
  assert.equal(
    await page.evaluate(async () => !!(await caches.match('/explorer/live.wasm'))),
    false,
  )
  await page.getByRole('button', { name: 'Retry' }).click()
  await page.getByText('Ready to record').waitFor()
  assert.equal(attempts, 2)
  assert.equal(await page.evaluate(async () => !!(await caches.match('/explorer/live.wasm'))), true)

  // Simulate a bad entry left by an older deployment.
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.evaluate(async () => {
    const [name] = await caches.keys()
    const cache = await caches.open(name)
    await cache.put('/explorer/live.wasm', new Response('stale'))
  })
  await page.getByRole('button', { name: 'Record in English' }).click()
  await page.getByRole('alert').waitFor()
  assert.equal(attempts, 2)
  assert.equal(
    await page.evaluate(async () => !!(await caches.match('/explorer/live.wasm'))),
    false,
  )
  await page.getByRole('button', { name: 'Retry' }).click()
  await page.getByText('Ready to record').waitFor()
  assert.equal(attempts, 3)
})

test('the walkthrough survives a changed sample pass time', async (t) => {
  const page = await freshPage(t)
  await page.route('**/explorer/english.json', async (route) => {
    const response = await route.fetch()
    const json = await response.json()
    json.passes.find((p) => p.at === 2.72).at += 0.00001
    await route.fulfill({ response, json })
  })
  await page.goto(url + '#/explorer')
  assert.equal(await page.locator('.pass-words [aria-pressed=true]').innerText(), 'Stockholm')
})

test('dictation recovers from a lost worklet flush and starts again', async (t) => {
  const page = await freshPage(t)
  await page.addInitScript(() => {
    window.AudioWorkletNode = class extends AudioWorkletNode {
      constructor(...args) {
        super(...args)
        window.capturePort = this.port
      }
    }
  })
  await page.goto(url)
  for (const disconnect of [true, false]) {
    await page.getByRole('button', { name: 'Start dictation' }).click()
    await page.getByText('Listening', { exact: true }).waitFor()
    if (disconnect) await page.evaluate(() => window.capturePort.close())
    await page.getByRole('button', { name: /Stop dictation/ }).click()
    await page.getByText('Model ready', { exact: true }).waitFor({ timeout: 4000 })
  }
})

test('the last audible frame and attention chunk agree at exactly 2.24 s', async (t) => {
  const page = await freshPage(t)
  await page.addInitScript(() => {
    window.packets = 0
    window.AudioWorkletNode = class extends AudioWorkletNode {
      constructor(...args) {
        super(...args)
        // Let exactly 56 real worklet packets through. Keep the final flush
        // acknowledgement but discard any trailing partial packet.
        this.port.addEventListener('message', (event) => {
          if (event.data === 'end') return
          if (window.packets === 56) event.stopImmediatePropagation()
          else window.packets++
        })
      }
    }
  })
  await page.goto(url + '#/explorer')
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  await click('Record in English')
  await click('Start recording')
  await page.waitForFunction(() => window.packets === 56)
  await click('Stop recording')
  const position = page.getByRole('slider', { name: 'Audio position' })
  await position.press('End')
  assert.equal(await position.getAttribute('aria-valuemax'), '2.24')
  await click('Log-mel')
  const frame = page.getByRole('slider', { name: 'Frame', exact: true })
  assert.equal(await frame.getAttribute('max'), '223')
  assert.equal(await frame.inputValue(), '223')
  await click('Attention')
  await page.getByText('Chunk 7 · layer 1 · head 0').waitFor()
})
