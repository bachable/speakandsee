import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'

import languages from '../src/languages.json' with { type: 'json' }

const models =
  'https://huggingface.co/TelegramMessenger/TinyASR/resolve/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239/models/'
const runtime =
  'https://raw.githubusercontent.com/dkaraush/tinyasr/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/web/'
const files = [
  [runtime, 'tinyasr.wasm', 'feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7'],
  ...Object.values(languages).map(({ file, sha256 }) => [models, file, sha256]),
  [
    models,
    'silero_vad.onnx.gz',
    '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13',
  ],
]
await mkdir('public/engine', { recursive: true })
for (const [base, name, hash] of files) {
  const path = 'public/engine/' + name
  const verify = (bytes) => createHash('sha256').update(bytes).digest('hex') === hash
  if (verify(await readFile(path).catch(() => ''))) continue
  console.log('Downloading', name)
  const file = execFileSync('curl', ['-fsSL', '--retry', '2', base + name], { maxBuffer: 45000000 })
  if (!verify(file)) throw Error('Checksum mismatch for ' + name)
  await writeFile(path, file)
}
