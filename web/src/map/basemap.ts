import type { LayerSpecification, StyleSpecification } from 'maplibre-gl'

export const BASEMAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/positron'

export interface Basemap {
  style: StyleSpecification
  /** Layer the heat layers are inserted before (undefined: on top). */
  heatBefore: string | undefined
  /** Layer the hover/selection outlines are inserted before (the first label). */
  labelsBefore: string | undefined
}

const WATER_LAYERS = new Set(['water', 'waterway'])
const isWater = (l: LayerSpecification): boolean =>
  l.type !== 'symbol' && 'source-layer' in l && WATER_LAYERS.has((l as { 'source-layer'?: string })['source-layer'] ?? '')
const sourceLayerOf = (l: LayerSpecification): string => ('source-layer' in l ? ((l as { 'source-layer'?: string })['source-layer'] ?? '') : '')

/**
 * Re-order a light OpenMapTiles style so that the heat layers sit above the land cover but below water, roads,
 * boundaries and labels: water bodies stay readable and the ocean is never painted with data.
 */
export function prepareBasemap(style: StyleSpecification): Basemap {
  const layers = style.layers
  const water = layers.filter(isWater)
  const rest = layers.filter((l) => !isWater(l))
  const roadsAt = rest.findIndex((l) => ['transportation', 'aeroway'].includes(sourceLayerOf(l)) || l.id.startsWith('tunnel'))
  const at = roadsAt >= 0 ? roadsAt : rest.length
  const ordered = [...rest.slice(0, at), ...water, ...rest.slice(at)]
  return {
    style: { ...style, layers: ordered },
    heatBefore: (water[0] ?? ordered[at])?.id,
    labelsBefore: ordered.find((l) => l.type === 'symbol')?.id,
  }
}

export const blankBasemap = (): Basemap => ({
  style: {
    version: 8,
    sources: {},
    layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#eceff3' } }],
  },
  heatBefore: undefined,
  labelsBefore: undefined,
})

export async function loadBasemap(signal?: AbortSignal): Promise<Basemap> {
  try {
    const res = await fetch(BASEMAP_STYLE_URL, { signal })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const style = (await res.json()) as StyleSpecification
    if (!Array.isArray(style.layers) || style.layers.length === 0) throw new Error('empty style')
    return prepareBasemap(style)
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    return blankBasemap()
  }
}
