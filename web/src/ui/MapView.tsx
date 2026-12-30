import { useEffect, useMemo, useRef, useState } from 'react'
import { useT } from '../i18n'
import { getMetric } from '../lib/metrics'
import { MapController, type Scan } from '../map/controller'
import { mapRef } from '../map/instance'
import { nextLocalScale } from '../map/localScale'
import { buildPlan, isFallbackDataset } from '../map/plan'
import { useStore, wantedFacet } from '../state/store'
import { useDisplay } from './hooks'

const narrow = (): boolean => window.matchMedia('(max-width: 820px)').matches

function onScan(scan: Scan): void {
  const st = useStore.getState()
  if (st.scaleMode === 'local') {
    const next = nextLocalScale(getMetric(st.metric), scan.values, st.localScale)
    if (next !== st.localScale) st.setLocalScale(next)
  }
  st.setTop(scan.items)
  const c = scan.center
  const ds = c ? st.manifest?.datasets.find((d) => d.id === c.datasetId) : undefined
  if (ds) st.setViewCountry(isFallbackDataset(ds) ? c?.id ?? null : ds.country)
}

export function MapView() {
  const t = useT()
  const box = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)

  const manifest = useStore((s) => s.manifest)
  const metric = useStore((s) => s.metric)
  const type = useStore((s) => s.type)
  const beds = useStore((s) => s.beds)
  const ranges = useStore((s) => s.ranges)
  const scaleMode = useStore((s) => s.scaleMode)
  const localScale = useStore((s) => s.localScale)
  const palette = useStore((s) => s.settings.palette)
  const opacity = useStore((s) => s.settings.opacity)
  const pins = useStore((s) => s.pins)
  const initialView = useStore((s) => s.initialView)
  const loading = useStore((s) => s.loading)
  const { areaUnit } = useDisplay()

  const plan = useMemo(
    () =>
      manifest
        ? buildPlan({
            datasets: manifest.datasets,
            metric,
            want: wantedFacet({ type, beds }),
            filters: Object.entries(ranges).map(([m, [lo, hi]]) => ({ metric: m, lo, hi })),
          })
        : null,
    [manifest, metric, type, beds, ranges],
  )

  useEffect(() => {
    useStore.getState().setPlan(plan)
  }, [plan])

  useEffect(() => {
    const el = box.current
    if (!el) return
    let cancelled = false
    let created: MapController | null = null
    const st = useStore.getState
    MapController.create({
      container: el,
      initialView: st().initialView,
      qualityOf: (id) => st().manifest?.datasets.find((d) => d.id === id)?.quality ?? 'observed',
      events: {
        onView: (v) => st().setView(v),
        onHover: (h) => st().setHover(h),
        onSelect: (s) => {
          st().setSelected(s)
          if (narrow()) st().setDrawerOpen(false)
        },
        onLoading: (b) => st().setLoading(b),
        onScan,
      },
    })
      .then((c) => {
        if (cancelled) {
          c.destroy()
          return
        }
        created = c
        mapRef.set(c)
        st().clearInitialView()
        setReady(true)
      })
      .catch((e: unknown) => setFailed(e instanceof Error ? e.message : String(e)))
    return () => {
      cancelled = true
      mapRef.set(null)
      created?.destroy()
      setReady(false)
    }
  }, [])

  useEffect(() => {
    const c = mapRef.get()
    if (!ready || !c || !plan) return
    c.setPlan(plan, {
      metric: getMetric(metric),
      palette,
      opacity,
      scale: scaleMode === 'local' ? localScale : null,
    })
  }, [ready, plan, metric, palette, opacity, scaleMode, localScale])

  useEffect(() => {
    if (ready) mapRef.get()?.setPins(pins)
  }, [ready, pins])

  useEffect(() => {
    if (!ready || !initialView) return
    mapRef.get()?.flyTo(initialView.lng, initialView.lat, initialView.zoom)
    useStore.getState().clearInitialView()
  }, [ready, initialView])

  useEffect(() => {
    if (ready) mapRef.get()?.setScaleUnit(areaUnit === 'ft2' ? 'imperial' : 'metric')
  }, [ready, areaUnit])

  // Switching to relative colours (or changing metric) needs a fresh look at what is on screen.
  useEffect(() => {
    if (ready && scaleMode === 'local') mapRef.get()?.rescan()
  }, [ready, scaleMode, metric, plan])

  return (
    <div className="hm-map-wrap">
      <div ref={box} className="hm-map" role="application" aria-label={t('map.aria')} />
      {loading && ready && (
        <div className="hm-loading" role="status">
          <span className="hm-spinner" aria-hidden />
          {t('map.loading')}
        </div>
      )}
      {failed && (
        <div className="hm-fatal" role="alert">
          {t('map.failed')}
          <small>{failed}</small>
        </div>
      )}
    </div>
  )
}
