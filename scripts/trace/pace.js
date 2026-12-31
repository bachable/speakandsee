// Reuse the exact same engine, packet scheduler and clock as the controlled benchmark.
importScripts('/worker.js')

async function pacedPairs(cross) {
  const [wav, model, detector] = await Promise.all(
    ['/sample.wav', '/model.gz', '/vad.gz'].map(bytes),
  )
  const pcm = Float32Array.from(new Int16Array(wav.buffer, 78), (x) => x / 32768)
  const stock = await engine('/stock', model, detector)
  const live = await engine('/traced', model, detector)
  const commits = (run) =>
    run.events
      .flatMap((x) => JSON.parse(x))
      .filter((e) => e.type === 'commit')
      .flatMap((e) => e.words)
  const reference = commits(await stock(pcm, 0))
  await live(pcm, 1)
  const pairs = []
  for (let i = 0; i < (cross ? 2 : 4); i++) {
    const row = {}
    const order = [
      ['stock', stock, 0],
      ['live', live, 1],
    ]
    if (i % 2) order.reverse()
    let last
    for (const [name, fn, mode] of order) {
      const run = await fn(pcm, mode, null, true)
      const identicalCommits = JSON.stringify(commits(run)) === JSON.stringify(reference)
      row[name] = { ...run.metrics, identicalCommits, clock: run.ticks.length }
      if (cross) {
        const words = commits(run)
        const text = (list) => list.map((w) => w.text).join(' ')
        const replay =
          name === 'stock' ? await live(pcm, 1, run.ticks) : await stock(pcm, 0, run.ticks)
        same(replay, run, 'Cross replay of ' + name)
        Object.assign(row[name], {
          text: text(words),
          sameText: text(words) === text(reference),
          changedWords: words.flatMap((w, j) =>
            JSON.stringify(w) === JSON.stringify(reference[j])
              ? []
              : [{ index: j, from: reference[j], to: w }],
          ),
          matchedResponses: replay.events.length,
        })
      }
      if (last) row.differentPackets = run.events.filter((v, j) => v !== last[j]).length
      last = run.events
      postMessage({ progress: name + ' lag ' + run.metrics.lag.toFixed(1) + ' ms' })
    }
    pairs.push(row)
  }
  return { pairs, words: reference.length }
}
onmessage = ({ data }) =>
  pacedPairs(data.cross)
    .then((result) => postMessage({ result }))
    .catch((e) => postMessage({ error: e.stack }))
