import { MEL_BANDS, MEL_FRAMES_PER_SECOND, VAD_WINDOW_SECONDS, SAMPLE_RATE_HZ } from '../model'
import { QUERY_ROWS } from './models'
import { memo, useLayoutEffect, useRef } from 'react'
import { attentionLayout, clamp, type Trace } from './trace'

const colors = [
  [20, 24, 64],
  [49, 45, 129],
  [105, 61, 187],
  [188, 78, 185],
  [247, 131, 129],
  [255, 217, 120],
  [255, 249, 193],
]
function heat(v: number) {
  const n = clamp((v + 16) / 16, 1) * (colors.length - 1)
  const i = Math.min(colors.length - 2, Math.floor(n))
  return colors[i].map((c, k) => c + (colors[i + 1][k] - c) * (n - i))
}
type PlotProps = {
  trace: Trace
  start: number
  end: number
  kind: 'wave' | 'vad' | 'mel' | 'attention'
  chunk?: number
}
export const Plot = memo(function Plot({ trace, start, end, kind, chunk = 0 }: PlotProps) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const canvas = ref.current!,
      ctx = canvas.getContext('2d')!
    const { pcm, vad, mel, attention } = trace
    if (kind === 'mel' || kind === 'attention') {
      const spec = kind === 'mel'
      const first = Math.round(start * MEL_FRAMES_PER_SECOND)
      const { keys, offset } = spec ? { keys: 0, offset: 0 } : attentionLayout(trace, chunk)
      const w = (canvas.width = spec
        ? Math.max(1, Math.round(end * MEL_FRAMES_PER_SECOND) - first)
        : keys)
      const h = (canvas.height = spec ? MEL_BANDS : QUERY_ROWS)
      const pixels = ctx.createImageData(w, h)
      for (let x = 0; x < w; x++)
        for (let y = 0; y < h; y++) {
          if (spec && (first + x) * MEL_BANDS >= mel.length) continue
          const color = spec
            ? heat(mel[(first + x) * MEL_BANDS + MEL_BANDS - 1 - y])
            : [7, 152, 146, 255 * Math.min(1, Math.sqrt(attention[offset + y * w + x] * 29))]
          pixels.data.set([...color.slice(0, 3), color[3] ?? 255], (y * w + x) * 4)
        }
      ctx.putImageData(pixels, 0, 0)
      return
    }
    function draw() {
      const w = (canvas.width = Math.min(16384, Math.ceil(canvas.clientWidth * 2))),
        h = (canvas.height = Math.ceil(canvas.clientHeight * 2))
      const color = getComputedStyle(canvas).color
      ctx.fillStyle = ctx.strokeStyle = color
      if (kind === 'vad') {
        ctx.beginPath()
        ctx.moveTo(0, h)
        for (let x = 0; x < w; x++) {
          const [p, on] =
            vad[
              Math.min(
                vad.length - 1,
                Math.floor((start + (x / w) * (end - start)) / VAD_WINDOW_SECONDS),
              )
            ]
          if (on) ctx.fillRect(x, h - 4, 1, 4)
          ctx.lineTo(x, 2 + (1 - p) * (h - 8))
        }
        ctx.lineWidth = 2.5
        ctx.stroke()
        ctx.lineTo(w, h)
        ctx.globalAlpha = 0.22
        ctx.fill()
        ctx.globalAlpha = 1
        return
      }
      const step = w > 600 ? 4 : 6
      const sample = (x: number) =>
        Math.floor(SAMPLE_RATE_HZ * (start + Math.min(1, x / w) * (end - start)))
      ctx.lineWidth = step - 1.6
      ctx.lineCap = 'round'
      ctx.beginPath()
      for (let x = 0; x < w; x += step) {
        let peak = 0
        const until = sample(x + step)
        for (let i = sample(x); i < until; i++) peak = Math.max(peak, Math.abs(pcm[i]))
        const a = Math.max(0.5, Math.min(0.47, peak / (trace.mic ? 0.247 : 8100)) * h)
        ctx.moveTo(x, h / 2 - a)
        ctx.lineTo(x, h / 2 + a)
      }
      ctx.stroke()
    }
    draw()
    let request = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(request)
      request = requestAnimationFrame(draw)
    })
    observer.observe(canvas)
    const theme = new MutationObserver(draw)
    theme.observe(canvas.closest('.app')!, { attributes: true, attributeFilter: ['class'] })
    return () => {
      cancelAnimationFrame(request)
      observer.disconnect()
      theme.disconnect()
    }
  }, [trace, start, end, kind, chunk])
  return (
    <canvas
      aria-hidden="true"
      className={'plot ' + (kind === 'wave' ? 'signal' : kind)}
      ref={ref}
    />
  )
})
