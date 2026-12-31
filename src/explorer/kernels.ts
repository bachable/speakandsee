// Mirror the pinned kernels.rs exp4 polynomial and eight SIMD accumulation lanes.
// This explains differences from the separate double-precision Math.exp comparison.
export function fastExp(s: number) {
  const f = Math.fround
  const x = Math.min(126, Math.max(-126, f(s * f(Math.LOG2E))))
  const n = Math.floor(x)
  const frac = f(x - n)
  let poly = f(0.001333355)
  for (const c of [0.009618129, 0.05550411, 0.2402265, 0.6931472, 1])
    poly = f(f(c) + f(poly * frac))
  return f(2 ** n * poly)
}
export function fastLogSumExp(xs: number[]) {
  const f = Math.fround
  const max = Math.max(...xs)
  let total = 0
  for (const x of xs) total = f(total + fastExp(f(x - max)))
  return f(max + f(Math.log(total)))
}
export function simdSoftmax(scores: number[]) {
  const f = Math.fround
  const max = Math.max(...scores)
  const lanes = Array(8).fill(0)
  const end = scores.length - (scores.length % 8)
  const exps = scores.map((s, i) => {
    const y = fastExp(f(s - max))
    if (i < end) lanes[i % 8] = f(lanes[i % 8] + y)
    return y
  })
  const a = lanes.slice(0, 4).map((v, i) => f(v + lanes[i + 4]))
  let sum = f(f(a[0] + a[2]) + f(a[1] + a[3]))
  for (let i = end; i < exps.length; i++) sum = f(sum + exps[i])
  const inv = f(1 / sum)
  return exps.map((x) => f(x * inv))
}
