import { useLayoutEffect, useRef, useState } from 'react'
import { useT } from '../i18n'
import { useStore } from '../state/store'
import { useDisplay } from './hooks'
import { qualityKey } from './quality'

const OFFSET = 14

/** Value of the hovered cell or area, following the pointer. */
export function Tooltip() {
  const t = useT()
  const hover = useStore((s) => s.hover)
  const metric = useStore((s) => s.metric)
  const { fmt, ctx } = useDisplay()
  const ref = useRef<HTMLDivElement>(null)
  const [flip, setFlip] = useState({ x: false, y: false })

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !hover) return
    const r = el.getBoundingClientRect()
    const fx = hover.x + OFFSET + r.width > window.innerWidth - 8
    const fy = hover.y + OFFSET + r.height > window.innerHeight - 8
    setFlip((f) => (f.x === fx && f.y === fy ? f : { x: fx, y: fy }))
  }, [hover])

  if (!hover) return null
  const { info } = hover
  const style = {
    left: hover.x + (flip.x ? -OFFSET : OFFSET),
    top: hover.y + (flip.y ? -OFFSET : OFFSET),
    transform: `translate(${flip.x ? '-100%' : '0'}, ${flip.y ? '-100%' : '0'})`,
  }

  return (
    <div ref={ref} className="hm-tooltip" style={style} role="tooltip">
      {info.name && <div className="hm-tt-name">{info.name}</div>}
      <div className="hm-tt-row">
        <span>{t(`metric.${metric as 'p'}`)}</span>
        <strong>{info.value === null ? t('info.noValue') : fmt(metric, info.value)}</strong>
      </div>
      <div className="hm-tt-meta">
        {info.n !== null && <span>{t('info.sales', { n: new Intl.NumberFormat(ctx.locale).format(Math.round(info.n)) })}</span>}
        <span className={`hm-q hm-q-${info.q === 2 ? 'modeled' : info.quality}`}>{t(qualityKey(info.quality, info.q))}</span>
      </div>
    </div>
  )
}
