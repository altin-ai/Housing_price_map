import { useEffect, useMemo, useState } from 'react'
import type { Dataset } from '../data/manifest'
import { boundsIntersect } from '../data/manifest'
import { useI18n, useT } from '../i18n'
import { supportedFacets } from '../lib/keys'
import { areaUnitOfCountry, currencyOfCountry, detectCurrency, detectRegion, localeFor } from '../lib/locale'
import { getMetric } from '../lib/metrics'
import { formatValue, unitLabel, type AreaUnit, type UnitCtx } from '../lib/units'
import { isFallbackDataset } from '../map/plan'
import { loadedGazetteer, whenGazetteer } from '../search/createSearch'
import type { Gazetteer } from '../search/gazetteer'
import { effectiveSettings, useStore } from '../state/store'

const detected = { region: detectRegion(), currency: detectCurrency() }

export interface Display {
  ctx: UnitCtx
  currency: string
  areaUnit: AreaUnit
  /** Formats a canonical value of `metric` (USD / m2) for display. */
  fmt: (metric: string, value: number, compact?: boolean) => string
  /** Unit caption of a metric, e.g. "EUR/m²". */
  unit: (metric: string) => string
}

/** Display currency, area unit and number formatting, resolved from settings, the link and the view. */
export function useDisplay(): Display {
  const settings = useStore((s) => s.settings)
  const linkSettings = useStore((s) => s.linkSettings)
  const rates = useStore((s) => s.rates)
  const viewCountry = useStore((s) => s.viewCountry)
  const lang = useI18n((s) => s.lang)
  const t = useT()

  return useMemo(() => {
    const eff = effectiveSettings({ settings, linkSettings })
    let currency =
      eff.currency === null ? detected.currency : eff.currency === 'local' ? currencyOfCountry(viewCountry) ?? detected.currency : eff.currency
    if (!rates || !(currency in rates)) currency = 'USD'
    const rate = rates?.[currency] ?? 1
    const areaUnit: AreaUnit = eff.areaUnit ?? areaUnitOfCountry(eff.currency === 'local' ? viewCountry ?? detected.region : detected.region)
    const ctx: UnitCtx = {
      currency, rate, areaUnit, locale: localeFor(lang),
      sfx: { mo: t('unit.perMonth'), yr: t('unit.perYear'), per1000: t('unit.per1000') },
    }
    return {
      ctx, currency, areaUnit,
      fmt: (metric, value, compact) => formatValue(getMetric(metric).unit, value, ctx, compact === undefined ? {} : { compact }),
      unit: (metric) => unitLabel(getMetric(metric).unit, ctx),
    }
  }, [settings, linkSettings, rates, viewCountry, lang, t])
}

/** Datasets whose data overlaps the current map view (national ones first, the fallback only when nothing else does). */
export function datasetsInView(datasets: Dataset[], bounds: [number, number, number, number] | null): Dataset[] {
  if (!bounds) return datasets
  const hit = datasets.filter((d) => boundsIntersect(d, bounds))
  const national = hit.filter((d) => !isFallbackDataset(d))
  return national.length ? national : hit
}

export function useViewDatasets(): Dataset[] {
  const manifest = useStore((s) => s.manifest)
  const view = useStore((s) => s.view)
  return useMemo(() => (manifest ? datasetsInView(manifest.datasets, view?.bounds ?? null) : []), [manifest, view])
}

/** Housing types and bedroom counts that at least one dataset in view can filter on. */
export function useSupportedFacets(): { types: Set<string>; beds: Set<number> } {
  const datasets = useViewDatasets()
  return useMemo(() => supportedFacets(datasets), [datasets])
}

/** The place gazetteer once it has loaded (null until then or if it is unavailable). */
export function useGazetteer(): Gazetteer | null {
  const [gaz, setGaz] = useState<Gazetteer | null>(() => loadedGazetteer())
  useEffect(() => {
    if (gaz) return
    let live = true
    void whenGazetteer().then((g) => {
      if (live) setGaz(g)
    })
    return () => {
      live = false
    }
  }, [gaz])
  return gaz
}

/** Metrics that at least one dataset in the manifest carries. */
export function useAvailableMetrics(): Set<string> {
  const manifest = useStore((s) => s.manifest)
  return useMemo(() => {
    const out = new Set<string>()
    for (const d of manifest?.datasets ?? []) for (const m of d.metrics) out.add(m)
    return out
  }, [manifest])
}
