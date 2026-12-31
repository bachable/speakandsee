import assets from './runtimeAssets.json'
import { assetCache, languages, type Language } from './languages'

async function engineBytes(
  cache: Cache | undefined,
  url: string,
  refresh: boolean,
  progress?: (size: number) => void,
) {
  const hit = refresh ? undefined : await cache?.match(url).catch(() => undefined)
  async function read(response: Response) {
    if (!response.ok || !response.body) throw Error('Cannot load ' + url)
    if (!progress) return response.blob()
    const reader = response.body.getReader()
    const chunks: Uint8Array<ArrayBuffer>[] = []
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return new Blob(chunks)
      chunks.push(value)
      progress(value.length)
    }
  }
  try {
    const response = hit ?? (await fetch(url, refresh ? { cache: 'reload' } : undefined))
    const blob = await read(response)
    // Some static hosts already decompress files with a .gz extension.
    const header = new Uint8Array(await blob.slice(0, 2).arrayBuffer())
    const bytes =
      header[0] === 31 && header[1] === 139
        ? await new Response(
            blob.stream().pipeThrough(new DecompressionStream('gzip')),
          ).arrayBuffer()
        : await blob.arrayBuffer()
    return { url, bytes: new Uint8Array(bytes), pending: hit ? undefined : blob }
  } catch (error) {
    if (hit) await cache?.delete(url).catch(() => {})
    throw error
  }
}

// A 200 response may contain an HTML fallback or an incompatible binary.
// Publish new cache entries only after TinyASR has accepted the whole set.
export async function loadEngine<L extends Language, T>(
  language: L,
  wasmUrl: string,
  initialize: (
    wasm: Uint8Array<ArrayBuffer>,
    model: Uint8Array,
    detector: Uint8Array,
    language: L,
  ) => T,
  refresh = false,
  progress?: (size: number) => void,
): Promise<T> {
  const cache = await assetCache
  const files = await Promise.all(
    [wasmUrl, '/engine/' + languages[language].file, '/engine/' + assets.detector.file].map((url) =>
      engineBytes(cache, url, refresh, progress),
    ),
  )
  const [wasm, model, detector] = files
  let engine: T
  try {
    engine = initialize(wasm.bytes, model.bytes, detector.bytes, language)
  } catch (error) {
    // Older versions cached files before loading. Discard suspect hits.
    if (cache)
      await Promise.all(
        files.filter((f) => !f.pending).map((f) => cache.delete(f.url).catch(() => {})),
      )
    throw error
  }
  if (cache)
    await Promise.all(
      files.map(
        ({ url, pending }) => pending && cache.put(url, new Response(pending)).catch(() => {}),
      ),
    )
  return engine
}
