import { useEffect, useRef, type RefObject } from 'react'

// Translucent bands share a centerline. The microphone drives both height and
// motion. Only the inspector shows the measured signal on a time scale.
const bands = [
  ['#00bfef', '#00c9fc', '#387aff', '#9151ff', '#eb46dd', '#ff446c', '#ff9040'],
  ['#16ddcb', '#18dcff', '#1598fc', '#6042fa', '#a842ff', '#ff4189', '#ffab52'],
  ['#14e0dc', '#00c5fc', '#1973ff', '#563fff', '#da46ff', '#ff5386', '#ffba43'],
]

export function Wave({ level, active }: { level: RefObject<number>; active: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current!,
      g = canvas.getContext('2d')!
    const reduce = matchMedia('(prefers-reduced-motion: reduce)')
    let frame = 0,
      last = -100,
      energy = 0,
      time = 0
    function paint(now: number) {
      frame = requestAnimationFrame(paint)
      if (now - last < (active ? 30 : 48)) return
      const w = canvas.clientWidth,
        h = canvas.clientHeight,
        scale = Math.min(devicePixelRatio, 2)
      const resize =
        canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)
      if (!resize && reduce.matches && last > 0) return
      if (resize) {
        canvas.width = Math.round(w * scale)
        canvas.height = Math.round(h * scale)
      }
      energy += ((active ? level.current : 0) - energy) * 0.32
      time += Math.min(60, now - last) * (active ? 0.0026 : 0.00072)
      last = now
      g.setTransform((w * scale) / 1000, 0, 0, (h * scale) / 240, 0, 0)
      g.clearRect(0, 0, 1000, 240)
      const intensity = (active ? 0.64 + energy * 0.68 : 1) + 0.04 * Math.sin(time)
      const phase = Math.sin(time) * 0.34
      bands.forEach((colors, b) => {
        const palette = g.createLinearGradient(0, 0, 1000, 0)
        palette.addColorStop(0, colors[0] + '00')
        colors.forEach((c, i) => palette.addColorStop(0.13 + (0.74 * i) / 6, c))
        palette.addColorStop(1, colors[6] + '00')
        g.strokeStyle = palette
        // Build a shaded ribbon out of thin contours. A bright leading edge
        // and a translucent reverse edge make each fold visible at crossings.
        for (let j = 0; j <= 54; j++) {
          const s = j / 54,
            a = s * 2 - 1
          g.lineWidth = j === 54 ? 1.65 : 1.05
          g.globalAlpha =
            j === 54 ? 0.76 : (0.055 + 0.21 * s ** 3 + 0.1 * (1 - s) ** 6) * (b === 2 ? 1.45 : 1)
          g.beginPath()
          for (let x = 0; x <= 1000; x += 2.5) {
            const u = (x - 500) / 500
            const t = u * 8.6 + phase + energy * Math.sin(time + u * 4) * 0.68
            const amp = Math.exp(-u * u * 3.85) * intensity
            const y =
              b === 0
                ? 56 * Math.sin(t * 1.14 - 0.8 + a * 0.47) +
                  25 * Math.sin(t * 1.76 + 1.6 - a * 0.86 + phase)
                : b === 1
                  ? 40 * Math.sin(t * 1.26 + 2.6 + a * 0.8 + phase) +
                    37 * Math.cos(t * 1.85 + 1.3 + a * 1.1)
                  : 54 * Math.sin(t * 1.18 + 0.98 + a * 0.57) +
                    29 * Math.cos(t * 1.98 + 0.5 + a * 0.82 - phase)
            g.lineTo(x, 120 + amp * (y + 12 * a + 9 * Math.sin(time * 0.7 + b + t * 0.6)))
          }
          g.stroke()
        }
      })
    }
    paint(performance.now())
    return () => cancelAnimationFrame(frame)
  }, [active, level])
  return (
    <div className="wave" aria-hidden="true">
      <canvas ref={ref} />
    </div>
  )
}
