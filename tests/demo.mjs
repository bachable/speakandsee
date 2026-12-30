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
  await shot('start')
  const click = (name) => page.getByRole('button', { name }).click({ timeout: 4000 })
  await click(mic ? 'Start dictation' : 'Play sample')
  await page.locator('.status.active').waitFor({ timeout: 5000 })
  await click('Model inspector')
  await page.waitForTimeout(6600)
  await shot('active')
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
  await shot('timing')
  assert.ok((await page.locator('.timing small').count()) > 0)
  await click('Clear transcript')
  assert.match(await page.locator('.text').innerText(), /appear here/)
  assert(requests.every(([m, u]) => m === 'GET' && new URL(u).origin === new URL(url).origin))
  console.log('Verified local GETs only.')
} finally {
  await browser.close()
}
