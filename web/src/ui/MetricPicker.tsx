import { useMemo } from 'react'
import { datasetName, useT } from '../i18n'
import { GROUP_ORDER, METRICS } from '../lib/metrics'
import { useStore } from '../state/store'
import { useAvailableMetrics, useViewDatasets } from './hooks'

export function MetricPicker() {
  const t = useT()
  const metric = useStore((s) => s.metric)
  const setMetric = useStore((s) => s.setMetric)
  const available = useAvailableMetrics()
  const inView = useViewDatasets()

  const places = useMemo(
    () => inView.filter((d) => d.metrics.includes(metric)).map((d) => datasetName(t, d)),
    [inView, metric, t],
  )

  return (
    <section className="hm-section" aria-labelledby="hm-metric-h">
      <h3 id="hm-metric-h">{t('metric.heading')}</h3>
      {GROUP_ORDER.map((g) => (
        <div key={g} className="hm-group">
          <div className="hm-group-title">{t(`group.${g}`)}</div>
          <div className="hm-chips" role="group" aria-label={t(`group.${g}`)}>
            {METRICS.filter((m) => m.group === g).map((m) => {
              const on = available.has(m.id)
              return (
                <button
                  key={m.id}
                  type="button"
                  className={`hm-chip${metric === m.id ? ' is-on' : ''}`}
                  disabled={!on}
                  aria-pressed={metric === m.id}
                  title={on ? t(`metric.${m.id}.desc`) : t('metric.unavailable')}
                  onClick={() => setMetric(m.id)}
                >
                  {t(`metric.${m.id}`)}
                </button>
              )
            })}
          </div>
        </div>
      ))}
      <p className="hm-hint">{t(`metric.${metric as 'p'}.desc`)}</p>
      {places.length > 0 && <p className="hm-hint hm-hint-sub">{t('metric.coverage', { places: places.join(' · ') })}</p>}
    </section>
  )
}
