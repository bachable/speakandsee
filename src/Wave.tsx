import { useEffect, useRef, type RefObject } from 'react'

// A family of curves through a shared resting axis. Audio energy changes the
// envelope and the phase of each crest without rerendering the transcript.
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
      if (now - last < (active ? 30 : 60)) return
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
      energy += ((active ? level.current : 0) - energy) * 0.4
      time += Math.min(70, now - last) * (active ? 0.0026 : 0.00055)
      last = now
      g.setTransform((w * scale) / 1000, 0, 0, (h * scale) / 220, 0, 0)
      g.clearRect(0, 0, 1000, 220)
      const palette = g.createLinearGradient(0, 0, 1000, 0)
      const colors = [
        '#48cfff00',
        '#55c7ffa0',
        '#169fff',
        '#2466ff',
        '#4335ff',
        '#6263ff',
        '#128bff',
        '#4160fc',
        '#9771ff',
        '#a788ffb0',
        '#a88eff00',
      ]
      colors.forEach((c, i) => palette.addColorStop(i / 10, c))
      g.strokeStyle = palette
      const drift = Math.sin(time) * 0.26
      const envelope = 0.93 + Math.sin(time * 1.7) * 0.04 + energy * 0.28
      for (let j = 0; j <= 60; j++) {
        const s = j / 60,
          a = 2 * s - 1
        g.lineWidth = w < 650 ? 1.45 : 0.92
        g.globalAlpha = 0.35 + 0.38 * s
        g.beginPath()
        for (let x = 0; x <= 1000; x += 2.5) {
          const u = (x - 500) / 500
          const t = u * 10 + drift + energy * Math.sin(time + 3 * u) * 0.65
          const amp = Math.exp(-u * u * 3.9) * envelope
          const wave =
            51 * Math.sin(t * 1.13 - 0.8 + a * 1.95) +
            27 * Math.sin(t * 1.7 + 0.5 - a * 1.35 + drift) +
            17 * Math.cos(t * 0.52 - 0.4 + a * 2.7) +
            10 * Math.cos(t * 2.03 + a * 1.85 + time * 0.55)
          const y = 110 + amp * wave + 5 * Math.sin(6 * u + 2 * a) * Math.sin((Math.PI * x) / 1000)
          g.lineTo(x, y)
        }
        g.stroke()
      }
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
