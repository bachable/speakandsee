import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'

import assets from '../src/runtimeAssets.json' with { type: 'json' }
import languages from '../src/languages.json' with { type: 'json' }

const models =
  'https://huggingface.co/TelegramMessenger/TinyASR/resolve/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239/models/'
const runtime =
  'https://raw.githubusercontent.com/dkaraush/tinyasr/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/web/'
const files = [
  [runtime, assets.wasm],
  ...Object.values(languages).map((pack) => [models, pack]),
  [models, assets.detector],
]
await mkdir('public/engine', { recursive: true })
for (const [base, { file: name, bytes, sha256 }] of files) {
  const path = 'public/engine/' + name
  const verify = (data) =>
    data.length === bytes && createHash('sha256').update(data).digest('hex') === sha256
  if (verify(await readFile(path).catch(() => ''))) continue
  console.log('Downloading', name)
  const file = execFileSync('curl', ['-fsSL', '--retry', '2', base + name], { maxBuffer: 45000000 })
  if (!verify(file)) throw Error('Checksum mismatch for ' + name)
  await writeFile(path, file)
}
