import { useMemo } from 'react'
import { datasetName, useT, type Key } from '../i18n'
import type { PlanNote } from '../map/plan'
import { useStore } from '../state/store'
import { useViewDatasets } from './hooks'
import { IconInfo } from './icons'

/** Plain-language explanation of how the map had to adapt to what each dataset in view can do. */
export function Notices() {
  const t = useT()
  const plan = useStore((s) => s.plan)
  const manifest = useStore((s) => s.manifest)
  // Whole zoom levels only, so the notes are not recomputed on every frame of a zoom gesture.
  const zoom = useStore((s) => Math.floor(s.view?.zoom ?? 0))
  const inView = useViewDatasets()

  const lines = useMemo(() => {
    if (!plan || !manifest) return []
    const visible = new Set(inView.map((d) => d.id))
    const name = (id: string): string => {
      const d = manifest.datasets.find((x) => x.id === id)
      return d ? datasetName(t, d) : id
    }
    const metric = (m: string): string => t(`metric.${m}` as Key)
    const out: string[] = []
    const seen = new Set<string>()
    const add = (s: string): void => {
      if (!seen.has(s)) {
        seen.add(s)
        out.push(s)
      }
    }
    const describe = (n: PlanNote): void => {
      if (!visible.has(n.datasetId)) return
      const dataset = name(n.datasetId)
      switch (n.kind) {
        case 'metric-missing':
          add(t('note.metricMissing', { dataset }))
          break
        case 'filter-missing':
          add(t('note.filterMissing', { dataset, metric: metric(n.metric) }))
          break
        case 'approx':
          add(t('note.filterApprox', { dataset, metric: metric(n.metric) }))
          break
        case 'coarse': {
          // Only worth saying once the map is zoomed in past the finest layer that carries what was asked for.
          const layer = manifest.datasets.find((d) => d.id === n.datasetId)?.layers.find((l) => l.id === n.layerId)
          if (layer && zoom > layer.maxzoom) add(t('note.coarse', { dataset }))
          break
        }
        case 'facet': {
          if (n.droppedType) add(t('note.typeDropped', { dataset }))
          else if (n.broaderType) add(t('note.typeBroader', { dataset, type: t(`type.${n.resolved.type || 'any'}` as Key) }))
          if (n.droppedBeds) add(t('note.bedsDropped', { dataset }))
          break
        }
      }
    }
    plan.notes.forEach(describe)
    return out
  }, [plan, manifest, inView, zoom, t])

  if (!lines.length) return null
  return (
    <div className="hm-notices" role="note">
      {lines.map((l) => (
        <p key={l}><IconInfo width={14} height={14} /> <span>{l}</span></p>
      ))}
    </div>
  )
}
