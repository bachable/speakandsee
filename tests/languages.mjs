import { chromium, firefox, webkit } from 'playwright'
import { preview } from 'vite'
import assert from 'node:assert/strict'
import languages from '../src/languages.json' with { type: 'json' }

const platform = process.env.BROWSER || 'chrome'
// A temporary regular profile exercises persistence across page reloads.
// WebKit's private profile discards Cache Storage when the page closes.
const engine = { chrome: chromium, firefox, webkit }[platform]
const context = await engine.launchPersistentContext('', {
  ...(platform === 'chrome' ? { channel: 'chrome' } : {}),
  viewport: { width: 1280, height: 768 },
})
const server = process.env.APP_URL
  ? null
  : await preview({ preview: { host: '127.0.0.1', port: 0 } })
try {
  const page = await context.newPage()
  const url = process.env.APP_URL || server.resolvedUrls.local[0]
  const requests = []
  page.on('pageerror', (err) => console.error(err))
  page.on('console', (m) => {
    if (m.type() === 'error') console.error(m.text())
  })
  page.on('request', (req) => {
    if (req.url().endsWith('.tzf.gz')) requests.push(req.url().split('/').pop())
  })
  const select = page.getByRole('combobox', { name: 'Spoken language' })
  const ready = () => page.getByText('Model ready', { exact: true }).waitFor({ timeout: 15000 })
  const transcript = page.locator('.text')
  const history = page.locator('.history')
  await page.goto(url)
  await ready()
  assert.equal(await select.inputValue(), 'en')
  assert.deepEqual(requests, [languages.en.file])
  await page.getByText('Model inspector', { exact: true }).click()
  const snapshots = {}
  for (const [code, expected] of [
    ['sv', /antikviteter|produkter/i],
    ['vi', /mùa đông/i],
    ['fr', /fleuve|amazone/i],
  ]) {
    await select.selectOption(code)
    await ready()
    const model = languages[code]
    assert.equal(requests.at(-1), model.file)
    assert.match(await page.locator('.specs').innerText(), new RegExp(model.name))
    assert.ok(
      (await page.locator('.spec').innerText()).includes((model.bytes / 1048576).toFixed(1)),
    )
    assert.equal(await page.locator('.word-clip').count(), 0)
    assert.equal(await page.locator('.levels path').getAttribute('d'), '')
    await page.getByRole('button', { name: 'Play sample' }).click()
    await page.locator('.status.active').waitFor({ timeout: 5000 })
    assert(await select.isDisabled())
    await page.locator('.prediction').first().waitFor({ timeout: 8000 })
    await ready()
    const result = await transcript.innerText()
    console.log(platform, code, result)
    assert.match(result, expected)
    assert.equal(await transcript.getAttribute('lang'), code)
    assert.ok(await page.locator('.word-clip').count())
    assert.equal(await page.locator('.word-clip').first().getAttribute('lang'), code)
    await page.getByRole('button', { name: 'Prediction history' }).click()
    assert.ok(await history.locator('.Final').count())
    await page.getByRole('button', { name: 'Word timing' }).click()
    snapshots[code] = result
    await page.screenshot({
      path: 'test-results/' + platform + '-' + code + '.png',
      fullPage: true,
    })
  }
  assert.equal(requests.length, 4)
  // Block further model transfers, then restore a previous session.
  await page.route('**/engine/**', (route) => {
    console.error('Unexpected network request', route.request().url())
    return route.abort()
  })
  await select.selectOption('vi')
  await ready()
  assert.equal(await transcript.innerText(), snapshots.vi)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.screenshot({ path: 'test-results/' + platform + '-vi-small.png', fullPage: true })
  assert(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth))
  await page.getByRole('button', { name: 'Clear transcript' }).click()
  await select.selectOption('sv')
  await ready()
  assert.equal(await transcript.innerText(), snapshots.sv)
  await page.reload()
  await ready()
  assert.equal(await select.inputValue(), 'sv')
  assert.match(await transcript.innerText(), /appear here/)
  console.log('Language switching, transcripts and model caching passed.')
} finally {
  await context.close()
  await server?.close()
}
