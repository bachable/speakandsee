import { chromium, firefox, webkit } from 'playwright'
import { preview } from 'vite'
import { resolve } from 'node:path'
import { mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'

const platform = process.env.BROWSER || 'chrome'
const browser =
  platform === 'chrome'
    ? await chromium.launch({
        channel: 'chrome',
        args: [
          '--use-fake-device-for-media-stream',
          '--use-fake-ui-for-media-stream',
          '--use-file-for-fake-audio-capture=' + resolve('public/sample.wav'),
        ],
      })
    : await { firefox, webkit }[platform].launch()
const server = await preview({ preview: { host: '127.0.0.1', port: 0 } })
mkdirSync('test-results', { recursive: true })
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    reducedMotion: 'reduce',
  })
  const url = server.resolvedUrls.local[0]
  page.setDefaultTimeout(15000)
  const errors = [],
    requests = []
  page.on('pageerror', (e) => {
    errors.push(e.message)
    console.error(e.message)
  })
  page.on('request', (req) => requests.push([req.method(), req.url()]))
  page.on('console', (m) => {
    if (m.type() === 'error') console.error(m.text())
  })
  await page.addInitScript((native) => {
    window.tracks = []
    window.contexts = []
    window.revoked = []
    const revoke = URL.revokeObjectURL
    URL.revokeObjectURL = (url) => {
      window.revoked.push(url)
      revoke.call(URL, url)
    }
    const Original = window.AudioContext
    window.AudioContext = class extends Original {
      constructor(...args) {
        super(...args)
        window.contexts.push(this)
      }
    }
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      if (window.mode === 'deny') throw new DOMException('Denied', 'NotAllowedError')
      let stream
      if (native && !window.mode) stream = await original(constraints)
      else {
        const ctx = new Original()
        await ctx.resume()
        const out = ctx.createMediaStreamDestination()
        stream = out.stream
        if (!window.mode) {
          const src = ctx.createBufferSource()
          src.buffer = await ctx.decodeAudioData(await (await fetch('/sample.wav')).arrayBuffer())
          src.connect(out)
          src.start()
        } else {
          const silence = ctx.createConstantSource()
          silence.offset.value = 0
          silence.connect(out)
          silence.start()
        }
        const track = stream.getTracks()[0],
          stop = track.stop.bind(track)
        track.stop = () => {
          stop()
          if (ctx.state !== 'closed') ctx.close()
        }
      }
      window.tracks.push(...stream.getTracks())
      if (window.mode === 'pending') await new Promise((resolve) => (window.release = resolve))
      return stream
    }
  }, platform === 'chrome')
  const button = (name) => page.getByRole('button', { name, exact: true })
  const click = (name) => button(name).click()
  const shot = (what) =>
    page.screenshot({ path: 'test-results/' + platform + '-mic-' + what + '.png', fullPage: true })
  const begin = async (mode = '') => {
    await page.evaluate((m) => (window.mode = m), mode)
    await page.getByRole('button', { name: /^Record (in English|again)$/ }).click()
    await page
      .getByText(/60 seconds/)
      .first()
      .waitFor()
    await click('Start recording')
  }
  const clean = () =>
    page.waitForFunction(
      () =>
        window.tracks.every((t) => t.readyState === 'ended') &&
        window.contexts.every((c) => c.state === 'closed'),
    )
  await page.goto(url + '#/explorer')
  await button('Play English sample').waitFor()
  if (process.env.LIMIT)
    await page.evaluate(() => {
      window.maxQueue = 0
      window.heap = []
      const interval = setInterval(() => {
        const stats = document.querySelector('.live-bar span')
        if (stats) {
          window.maxQueue = Math.max(window.maxQueue, parseInt(stats.textContent))
          if (performance.memory) window.heap.push(performance.memory.usedJSHeapSize)
        }
        if (window.heap.length > 700) clearInterval(interval)
      }, 100)
    })
  await begin()
  await page.locator('.live-plots').waitFor()
  await page.waitForFunction(
    () => document.querySelector('.live-text strong')?.textContent.length > 0,
  )
  await page.waitForTimeout(3000)
  await shot('live')
  console.log(
    platform,
    await page.locator('.live-bar').innerText(),
    await page.locator('.live-text').innerText(),
  )
  if (process.env.LIMIT) {
    await button('Play recording').waitFor({ timeout: 110000 })
    assert.equal(
      await page.getByRole('slider', { name: 'Audio position' }).getAttribute('aria-valuemax'),
      '60',
    )
    await clean()
    console.log(
      'peak sampled queue (ms), JS heap (bytes)',
      await page.evaluate(() => [
        window.maxQueue,
        window.heap[0],
        Math.max(...window.heap),
        window.heap.at(-1),
      ]),
    )
    await click('About this recording')
    console.log(await page.getByRole('dialog').innerText())
    await click('Close trace information')
    await click('End of recording')
    const started = Date.now()
    await click('Attention')
    await page.getByText('Replaying recorded audio and clock…').waitFor()
    await page.waitForTimeout(300)
    await click('Cancel replay')
    await page.getByText('Replay cancelled.', { exact: false }).waitFor()
    await click('Start of recording')
    await page.getByText(/Scores and softmax/).waitFor()
    console.log('cancel and replay first chunk', Date.now() - started)
    assert.deepEqual(errors, [])
    console.log('limit passed')
  } else {
    await click('Stop recording')
    await button('Play recording').waitFor()
    await clean()
    const audio = page.locator('audio')
    const src = await audio.getAttribute('src')
    assert.match(src, /^blob:/)
    const slider = page.getByRole('slider', { name: 'Audio position' })
    const duration = +(await slider.getAttribute('aria-valuemax'))
    assert.ok(duration > 2 && duration < 16)
    await shot('replay')
    await click('Start of recording')
    await click('Play recording')
    await page.waitForFunction(() => document.querySelector('audio').currentTime > 0.15)
    await click('Pause')
    await click('Audio input')
    await page.getByText('Loop a range').click()
    await page.getByRole('button', { name: /Set end/ }).click()
    await click('Loop range')
    await button('Pause').waitFor()
    await click('Pause')
    await slider.press('End')
    await click('Beam search')
    await click('Attention')
    await slider.press('Home')
    await page.getByText(/Scores and softmax/).waitFor()
    await click('Log-mel')
    await page.getByText('Feature calculation').waitFor()
    await click('Open final transcript')
    await page.locator('.sentence button').first().click()
    await click('Beam search')
    await page.getByText(/Beam merges/).waitFor()
    await click('Use dark theme')
    await page.setViewportSize({ width: 375, height: 812 })
    assert(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth))
    await page.setViewportSize({ width: 1280, height: 800 })
    await click('Clear recording')
    await button('Play English sample').waitFor()
    assert(await page.evaluate((url) => window.revoked.includes(url), src))
    await begin('silence')
    await page.locator('.live-plots').waitFor()
    await page.evaluate(() => window.tracks.at(-1).dispatchEvent(new Event('ended')))
    await button('Play recording').waitFor()
    await page.getByText(/No speech detected/).waitFor()
    await click('End of turn')
    await page.getByText('No end-of-turn check ran.').waitFor()
    await clean()
    await begin('deny')
    await page.getByRole('alert').waitFor()
    await clean()
    await click('Retry')
    await page.evaluate(() => (window.mode = 'pending'))
    await click('Start recording')
    await page.waitForFunction(() => !!window.release)
    await click('Cancel')
    await page.evaluate(() => window.release())
    await clean()
    await begin('silence')
    await page.locator('.live-plots').waitFor()
    await page.getByRole('link', { name: 'Back to live dictation' }).click()
    await clean()
    assert.deepEqual(errors, [])
    assert(
      requests.every(
        ([method, where]) =>
          method === 'GET' && (where.startsWith(url) || where.startsWith('blob:')),
      ),
    )
    assert(!requests.some(([, where]) => where.includes('/explorer/details')))
    console.log(platform, 'passed', duration)
  }
} finally {
  await browser.close()
  await server.close()
}
