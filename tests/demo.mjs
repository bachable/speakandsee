import { chromium, firefox, webkit } from 'playwright'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
const mic = process.argv.includes('mic')
const platform = process.env.BROWSER || 'chrome'
const browser =
  platform === 'chrome'
    ? await chromium.launch({
        channel: 'chrome',
        args: mic
          ? [
              '--use-fake-device-for-media-stream',
              '--use-fake-ui-for-media-stream',
              '--use-file-for-fake-audio-capture=' + resolve('public/sample.wav'),
            ]
          : [],
      })
    : await { firefox, webkit }[platform].launch()
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.on('console', (m) => {
    if (m.type() === 'error') console.log(m.text())
  })
  page.on('pageerror', (e) => console.log(e))
  const url = process.env.APP_URL || 'http://127.0.0.1:5173/'
  const requests = []
  page.on('request', (req) => requests.push([req.method(), req.url()]))
  await page.goto(url)
  await page.getByText('Model ready').waitFor({ timeout: 15000 })
  await page.evaluate(() => document.fonts.ready)
  const shot = (name) =>
    page.screenshot({ path: 'test-results/' + platform + name + '.png', fullPage: true })
  assert.match(await page.title(), /Speak and See \(SnS\)/)
  await shot('start')
  const click = (name) => page.getByRole('button', { name }).click({ timeout: 4000 })
  await click(mic ? 'Start dictation' : 'Play sample')
  await page.locator('.status.active').waitFor({ timeout: 5000 })
  await click('Model inspector')
  await page.waitForTimeout(6600)
  await shot('active')
  const firstTab = page.locator('.tabs button').first()
  assert.equal(await firstTab.innerText(), 'Word timing')
  assert.equal(await firstTab.getAttribute('aria-pressed'), 'true')
  const timeline = page.getByRole('region', { name: 'Word timeline' })
  const selected = page.locator('.word-clip[aria-pressed=true]')
  await page.waitForFunction(() => document.querySelector('.timeline-view')?.scrollLeft > 0)
  assert.equal(await page.locator('.live-edge').getAttribute('aria-pressed'), 'true')
  await click('Previous word')
  assert.equal(await page.locator('.live-edge').getAttribute('aria-pressed'), 'false')
  await click('Live')
  assert.equal(await page.locator('.live-edge').getAttribute('aria-pressed'), 'true')
  await shot('live-words')
  await click('Prediction history')
  console.log('Partial', await page.locator('.text').innerText())
  if (mic) {
    await page.waitForTimeout(Number(process.env.MIC_MS || 3200))
    await click('Stop dictation')
  }
  await page.getByText('Model ready').waitFor({ timeout: 18000 })
  await shot('final')
  console.log('Final', await page.locator('.text').innerText())
  assert.match(await page.locator('.text').innerText(), /train/i)
  assert.ok((await page.locator('.Prediction').count()) > 0)
  await click('Revisions')
  assert.ok((await page.locator('del').count()) > 0)
  await click('Word timing')
  const clips = page.locator('.word-clip')
  await clips.first().waitFor()
  assert.ok(await page.locator('.levels path').getAttribute('d'))
  assert.ok((await page.locator('.timeline-ruler span').count()) > 2)
  assert.equal(await clips.evaluateAll((els) => new Set(els.map((el) => el.offsetTop)).size), 1)
  await clips.nth(2).click()
  assert.equal(await selected.innerText(), await page.locator('.word-detail strong').innerText())
  assert.match(await page.locator('.word-detail small').innerText(), /\d+:\d+\.\d+ – \d+:\d+\.\d+/)
  await timeline.press('ArrowRight')
  assert.equal(await selected.innerText(), await clips.nth(3).innerText())
  await shot('timing')
  const bar = page.locator('.word-clip[aria-pressed=true] + .duration-bar')
  const initialWidth = (await bar.boundingBox()).width
  await click('Zoom in')
  assert.ok((await bar.boundingBox()).width > initialWidth)
  await click('Zoom out')
  await timeline.press('End')
  await page.waitForFunction(() => document.querySelector('.timeline-view').scrollLeft > 0)
  await timeline.press('Home')
  await page.waitForFunction(() => document.querySelector('.timeline-view').scrollLeft === 0)
  await click('Clear transcript')
  assert.match(await page.locator('.text').innerText(), /appear here/)
  assert.equal(await clips.count(), 0)
  assert.equal(await page.locator('.levels path').getAttribute('d'), '')
  assert(requests.every(([m, u]) => m === 'GET' && new URL(u).origin === new URL(url).origin))
  console.log('Verified local GETs only.')
} finally {
  await browser.close()
}
