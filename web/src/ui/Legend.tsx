import { useMemo } from 'react'
import { useT } from '../i18n'
import { getMetric } from '../lib/metrics'
import { legendTicks } from '../lib/units'
import { gradientCss, scalePosition } from '../map/colors'
import { useStore } from '../state/store'
import { useDisplay } from './hooks'

export function Legend() {
  const t = useT()
  const metric = useStore((s) => s.metric)
  const scaleMode = useStore((s) => s.scaleMode)
  const localScale = useStore((s) => s.localScale)
  const setScaleMode = useStore((s) => s.setScaleMode)
  const palette = useStore((s) => s.settings.palette)
  const { ctx, unit } = useDisplay()
  const def = getMetric(metric)

  const local = scaleMode === 'local' && localScale !== null
  const scale = local ? localScale : def
  const ticks = useMemo(
    () => legendTicks(def.unit, def.log, scale, ctx, 6),
    [def, scale, ctx],
  )
  const caption = unit(metric)

  return (
    <div className="hm-legend" role="group" aria-label={t('legend.aria')}>
      <div className="hm-legend-head">
        <strong>{t(`metric.${metric as 'p'}`)}</strong>
        {caption && <span className="hm-legend-unit">{caption}</span>}
        <div className="hm-seg" role="radiogroup" aria-label={t('legend.scale')}>
          <button
            type="button" role="radio" aria-checked={scaleMode === 'global'}
            className={scaleMode === 'global' ? 'is-on' : ''} title={t('legend.globalHint')}
            onClick={() => setScaleMode('global')}
          >
            {t('legend.global')}
          </button>
          <button
            type="button" role="radio" aria-checked={scaleMode === 'local'}
            className={scaleMode === 'local' ? 'is-on' : ''} title={t('legend.localHint')}
            onClick={() => setScaleMode('local')}
          >
            {t('legend.local')}
          </button>
        </div>
      </div>
      <div className="hm-bar" style={{ backgroundImage: gradientCss(def, palette) }} />
      <div className="hm-ticks" aria-hidden>
        {ticks.map((tk) => {
          const pos = scalePosition(def, tk.value, scale)
          const cls = pos < 0.06 ? ' is-first' : pos > 0.94 ? ' is-last' : ''
          return (
            <span key={tk.value} className={`hm-tick${cls}`} style={{ left: `${pos * 100}%` }}>{tk.label}</span>
          )
        })}
      </div>
      <p className="hm-legend-note">{scaleMode === 'local' ? t('legend.localHint') : t('legend.globalHint')}</p>
    </div>
  )
}
