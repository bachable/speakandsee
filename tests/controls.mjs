import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
const browser = await chromium.launch({
  channel: 'chrome',
  args: [
    '--use-fake-device-for-media-stream',
    '--use-file-for-fake-audio-capture=' + resolve('public/sample.wav'),
  ],
})
try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 768 },
    permissions: [],
  })
  const page = await context.newPage()
  const click = (name) => page.getByRole('button', { name }).click({ timeout: 4000 })
  const wait = (state) => page.getByText(state, { exact: true }).waitFor({ timeout: 10000 })
  const shot = (name) => page.screenshot({ path: 'test-results/' + name + '.png' })
  const url = process.env.APP_URL || 'http://127.0.0.1:5173/'
  await page.goto(url)
  await wait('Model ready')
  await shot('desktop')
  await click('Start dictation')
  await page.locator('[role=alert]').waitFor({ timeout: 4000 })
  console.log('Denied mic', await page.locator('[role=alert]').innerText())
  await click('Dismiss')
  await click('Use dark theme')
  await shot('dark')
  await page.setViewportSize({ width: 390, height: 844 })
  await shot('phone')
  assert(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth))
  await page.setViewportSize({ width: 1280, height: 768 })
  await click('Use light theme')
  await context.grantPermissions(['microphone', 'clipboard-read', 'clipboard-write'])
  await context.setOffline(true)
  await click('Start dictation')
  await wait('Listening')
  await click('Model inspector')
  await page.waitForTimeout(4100)
  await shot('expanded')
  await click('Stop dictation')
  await wait('Model ready')
  const content = await page.locator('.text').innerText()
  assert.match(content, /early/i)
  await click('Copy transcript')
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), content)
  const download = page.waitForEvent('download')
  await click('Download text')
  assert.equal((await download).suggestedFilename(), 'tinyasr-transcript.txt')
  await context.setOffline(false)
  await click('Play sample')
  await wait('Playing sample')
  await page.waitForTimeout(2400)
  await click('Stop sample')
  await wait('Model ready')
  assert.match(await page.locator('.text').innerText(), /early/i)
  await page.route('**/engine/**', (route) => route.abort())
  await page.reload()
  await wait('Model ready')
  console.log('Offline microphone, copy, download, restart, stop and cached model reload passed.')
} finally {
  await browser.close()
}
