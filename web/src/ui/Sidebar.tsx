import type { ReactElement } from 'react'
import { useT } from '../i18n'
import { useStore, type Panel } from '../state/store'
import { ComparePanel } from './ComparePanel'
import { FacetFilters } from './FacetFilters'
import { IconCompare, IconLayers, IconRank, IconTrash } from './icons'
import { MetricPicker } from './MetricPicker'
import { Notices } from './Notices'
import { RangeFilters } from './RangeFilters'
import { TopAreas } from './TopAreas'

const TABS: readonly { id: Panel; icon: ReactElement; label: 'panel.explore' | 'panel.compare' | 'panel.top' }[] = [
  { id: 'explore', icon: <IconLayers />, label: 'panel.explore' },
  { id: 'top', icon: <IconRank />, label: 'panel.top' },
  { id: 'compare', icon: <IconCompare />, label: 'panel.compare' },
]

export function Sidebar() {
  const t = useT()
  const panel = useStore((s) => s.panel)
  const setPanel = useStore((s) => s.setPanel)
  const open = useStore((s) => s.drawerOpen)
  const pinCount = useStore((s) => s.pins.length)
  const hasFilters = useStore((s) => s.type !== '' || s.beds !== null || Object.keys(s.ranges).length > 0)
  const clearFilters = useStore((s) => s.clearFilters)

  return (
    <aside id="hm-sidebar" className={`hm-sidebar${open ? ' is-open' : ''}`} aria-label={t('panel.aria')}>
      <div className="hm-tabs" role="tablist">
        {TABS.map((tab) => (
          <button
            key={tab.id} type="button" role="tab" id={`hm-tab-${tab.id}`} aria-selected={panel === tab.id}
            aria-controls="hm-panel" className={panel === tab.id ? 'is-on' : ''} onClick={() => setPanel(tab.id)}
          >
            {tab.icon}
            <span>{t(tab.label)}</span>
            {tab.id === 'compare' && pinCount > 0 && <b className="hm-badge">{pinCount}</b>}
          </button>
        ))}
      </div>
      <div id="hm-panel" className="hm-panel" role="tabpanel" aria-labelledby={`hm-tab-${panel}`}>
        {panel === 'explore' && (
          <>
            <MetricPicker />
            <section className="hm-section" aria-labelledby="hm-filters-h">
              <div className="hm-section-head">
                <h3 id="hm-filters-h">{t('filters.heading')}</h3>
                {hasFilters && (
                  <button type="button" className="hm-link" onClick={clearFilters}>
                    <IconTrash width={14} height={14} /> {t('filters.clear')}
                  </button>
                )}
              </div>
              <FacetFilters />
              <RangeFilters />
            </section>
            <Notices />
          </>
        )}
        {panel === 'top' && <TopAreas />}
        {panel === 'compare' && <ComparePanel />}
        <p className="hm-hint"><a href="./prices/">{t('about.pricesList')}</a></p>
      </div>
    </aside>
  )
}
