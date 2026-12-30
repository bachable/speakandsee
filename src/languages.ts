import packs from './languages.json'

export type Language = keyof typeof packs
export const languages = packs
export const codes = Object.keys(packs) as Language[]

export function preferredLanguage(): Language {
  try {
    const saved = localStorage.getItem('language')
    return codes.find((code) => code === saved) ?? 'en'
  } catch {
    return 'en'
  }
}

// Open once per context. WebKit needs the page to keep a cache handle alive
// when the recognition worker is replaced. Retain the original English cache
// name since all files are keyed by URL and the English assets are unchanged.
async function openCache() {
  try {
    return await caches.open('tinyasr-en-0b8ad96-c2e03f2')
  } catch {
    return undefined
  }
}
export const assetCache = openCache()
