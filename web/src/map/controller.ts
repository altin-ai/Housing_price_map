import {
  AttributionControl, GeolocateControl, Map as MlMap, Marker, NavigationControl, ScaleControl, addProtocol, setWorkerUrl,
  type AddProtocolAction, type GeoJSONSource, type MapGeoJSONFeature,
} from 'maplibre-gl'
// MapLibre 6 looks for its worker next to its own module, which a bundler moves; hand it the real URL.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { cellToBoundary, cellToLatLng, latLngToCell } from 'h3-js'
import { archive, protocol } from '../data/archives'
import type { Quality } from '../data/manifest'
import type { MapView, PinState } from '../lib/url'
import { loadBasemap, type Basemap } from './basemap'
import { HL_HOVER, HL_SELECTED, HeatLayers, type PaintConfig } from './style'
import type { Band, Plan } from './plan'
import type { FeatureInfo, HoverState, Selection, TopItem, ViewInfo } from './types'

export interface Scan {
  items: TopItem[]
  /** Distinct rendered values of the displayed metric (for the "relative to this view" scale). */
  values: number[]
  /** What is rendered at the centre of the view (to infer the country being looked at). */
  center: { datasetId: string; id: string | null } | null
}

export interface ControllerEvents {
  onView: (v: ViewInfo) => void
  onHover: (h: HoverState | null) => void
  onSelect: (s: Selection) => void
  onLoading: (loading: boolean) => void
  onScan: (s: Scan) => void
}

export interface ControllerOptions {
  container: HTMLElement
  initialView: MapView | null
  events: ControllerEvents
  qualityOf: (datasetId: string) => Quality
}

export const WORLD_BOUNDS: [[number, number], [number, number]] = [[-175, -58], [180, 78]]

let protocolAdded = false
const HL_SOURCE = 'hm-hl'
const HL_LAYER = 'hm-hl-line'
/** Searches can cross continents; MapLibre's default flight would take many seconds, so go faster and jump when it would still be long. */
const FLIGHT = { speed: 1.8, maxDuration: 4000 } as const

type Pos = number[]

function ringCentroid(ring: Pos[]): [number, number] {
  const n = ring.length > 1 && ring[0]![0] === ring[ring.length - 1]![0] && ring[0]![1] === ring[ring.length - 1]![1] ? ring.length - 1 : ring.length
  let x = 0
  let y = 0
  for (let i = 0; i < n; i++) {
    x += ring[i]![0]!
    y += ring[i]![1]!
  }
  return [x / n, y / n]
}

function bboxCenter(coords: unknown): [number, number] {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  const walk = (c: unknown): void => {
    if (Array.isArray(c) && typeof c[0] === 'number') {
      x0 = Math.min(x0, c[0])
      x1 = Math.max(x1, c[0])
      y0 = Math.min(y0, c[1] as number)
      y1 = Math.max(y1, c[1] as number)
    } else if (Array.isArray(c)) c.forEach(walk)
  }
  walk(coords)
  return [(x0 + x1) / 2, (y0 + y1) / 2]
}

/** Outer-ring vertex average of a (possibly tile-clipped) hexagon: always inside its H3 cell. */
function hexCentroid(f: MapGeoJSONFeature): [number, number] | null {
  const g = f.geometry
  if (g.type === 'Polygon') return ringCentroid(g.coordinates[0] as Pos[])
  if (g.type === 'MultiPolygon') return ringCentroid(g.coordinates[0]![0] as Pos[])
  return null
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

export class MapController {
  readonly map: MlMap
  private heat: HeatLayers
  private bands = new Map<string, Band>()
  private order = new Map<string, number>()
  private plan: Plan | null = null
  private cfg: PaintConfig | null = null
  private styleReady = false
  private basemap: Basemap
  private pendingMove: MouseEvent | null = null
  private hoverRaf = 0
  private hoverArea: { source: string; sourceLayer: string; id: string | number } | null = null
  private selArea: { source: string; sourceLayer: string; id: string | number } | null = null
  private selCell: { cell: string; res: number } | null = null
  private scanTimer = 0
  private loadingRaf = 0
  private markers: Marker[] = []
  private pinsKey = ''
  private scaleControl: ScaleControl
  private resizeObserver: ResizeObserver
  private destroyed = false

  private constructor(private opts: ControllerOptions, basemap: Basemap) {
    this.basemap = basemap
    const { initialView } = opts
    this.map = new MlMap({
      container: opts.container,
      style: basemap.style,
      ...(initialView
        ? { center: [initialView.lng, initialView.lat], zoom: initialView.zoom }
        : { bounds: WORLD_BOUNDS, fitBoundsOptions: { padding: 10 } }),
      minZoom: 1,
      maxZoom: 17,
      maxPitch: 0,
      dragRotate: false,
      touchPitch: false,
      pitchWithRotate: false,
      attributionControl: false,
      fadeDuration: 120,
      renderWorldCopies: true,
      cancelPendingTileRequestsWhileZooming: true,
    })
    this.map.touchZoomRotate.disableRotation()
    this.map.addControl(new AttributionControl({ compact: true }), 'bottom-right')
    // MapLibre keeps compact credits open until the first drag; the dataset credits are long, so start closed.
    this.map.once('load', () => {
      this.map.getContainer().querySelector<HTMLElement>('.maplibregl-compact-show .maplibregl-ctrl-attrib-button')?.click()
    })
    this.map.addControl(new NavigationControl({ showCompass: false, visualizePitch: false }), 'top-right')
    this.map.addControl(
      new GeolocateControl({ positionOptions: { enableHighAccuracy: false, timeout: 10_000 }, trackUserLocation: false, fitBoundsOptions: { maxZoom: 12 } }),
      'top-right',
    )
    this.scaleControl = new ScaleControl({ maxWidth: 110, unit: 'metric' })
    this.map.addControl(this.scaleControl, 'bottom-right')

    this.heat = new HeatLayers(this.map, () => ({ heat: this.basemap.heatBefore, labels: this.basemap.labelsBefore }))

    this.map.on('load', () => this.onStyleReady())
    this.map.on('moveend', () => this.onMoveEnd())
    this.map.on('mousemove', (e) => this.queueHover(e.originalEvent))
    this.map.on('mouseout', () => this.clearHover())
    this.map.on('click', (e) => this.onClick(e.point.x, e.point.y, e.lngLat.lng, e.lngLat.lat))
    const poke = () => this.scheduleLoading()
    this.map.on('data', poke)
    this.map.on('idle', () => {
      poke()
      this.scheduleScan()
    })

    this.resizeObserver = new ResizeObserver(() => this.map.resize())
    this.resizeObserver.observe(opts.container)
  }

  static async create(opts: ControllerOptions): Promise<MapController> {
    if (!protocolAdded) {
      setWorkerUrl(workerUrl)
      addProtocol('pmtiles', protocol.tilev4 as AddProtocolAction)
      protocolAdded = true
    }
    const basemap = await loadBasemap()
    return new MapController(opts, basemap)
  }

  destroy(): void {
    this.destroyed = true
    cancelAnimationFrame(this.hoverRaf)
    cancelAnimationFrame(this.loadingRaf)
    window.clearTimeout(this.scanTimer)
    this.resizeObserver.disconnect()
    this.markers.forEach((m) => m.remove())
    this.map.remove()
  }

  // ---- style & plan -------------------------------------------------------------------------------------------

  private onStyleReady(): void {
    this.styleReady = true
    this.map.addSource(HL_SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
    this.map.addLayer(
      {
        id: HL_LAYER,
        type: 'line',
        source: HL_SOURCE,
        layout: { 'line-join': 'round' },
        paint: {
          'line-color': ['case', ['==', ['get', 'k'], 'sel'], HL_SELECTED, HL_HOVER],
          'line-width': ['case', ['==', ['get', 'k'], 'sel'], 3, 2.2],
        },
      },
      this.basemap.labelsBefore,
    )
    if (this.plan && this.cfg) this.applyPlan()
    this.onMoveEnd()
  }

  setPlan(plan: Plan, cfg: PaintConfig): void {
    this.plan = plan
    this.cfg = cfg
    this.bands = new Map(plan.bands.map((b) => [b.id, b]))
    this.order = new Map(plan.bands.map((b, i) => [b.id, i]))
    if (this.styleReady) this.applyPlan()
  }

  private applyPlan(): void {
    if (!this.plan || !this.cfg || this.destroyed) return
    for (const s of this.plan.sources) archive(s.url)
    this.heat.apply(this.plan, this.cfg)
    this.clearAreaStates()
    this.scheduleLoading()
    this.scheduleScan()
  }

  setScaleUnit(unit: 'metric' | 'imperial'): void {
    this.scaleControl.setUnit(unit)
  }

  // ---- camera -------------------------------------------------------------------------------------------------

  getView(): MapView {
    const c = this.map.getCenter()
    return { zoom: this.map.getZoom(), lat: c.lat, lng: c.wrap().lng }
  }

  flyTo(lng: number, lat: number, zoom?: number): void {
    this.map.flyTo({ center: [lng, lat], ...(zoom !== undefined ? { zoom } : {}), ...FLIGHT })
  }

  fitBounds(b: [number, number, number, number], maxZoom = 15): void {
    this.map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 60, maxZoom, ...FLIGHT })
  }

  private focusToken = 0

  /** Go to a place and, once the map has settled, optionally select whatever is drawn there. */
  focus(
    lng: number, lat: number,
    o: { zoom?: number; bounds?: [number, number, number, number]; select?: boolean; place?: Selection['place'] } = {},
  ): void {
    const token = ++this.focusToken
    const current = (): boolean => token === this.focusToken && !this.destroyed
    if (o.select !== false) {
      // The name and the numbers appear straight away; the cell outline follows once the map has arrived.
      this.setHighlight('sel', null)
      this.opts.events.onSelect({ lng, lat, info: null, ...(o.place ? { place: o.place } : {}) })
    }
    this.map.once('moveend', () => {
      if (!current() || o.select === false) return
      const pick = (): void => {
        if (current()) this.select(lng, lat, o.place)
      }
      if (this.map.loaded() && !this.map.isMoving()) pick()
      else this.map.once('idle', pick)
    })
    if (o.bounds) this.fitBounds(o.bounds)
    else this.flyTo(lng, lat, o.zoom)
  }

  private onMoveEnd(): void {
    const c = this.map.getCenter().wrap()
    const b = this.map.getBounds()
    this.opts.events.onView({
      zoom: this.map.getZoom(), lat: c.lat, lng: c.lng,
      bounds: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()],
    })
  }

  // ---- hover / click ------------------------------------------------------------------------------------------

  private queueHover(e: MouseEvent): void {
    this.pendingMove = e
    if (this.hoverRaf) return
    this.hoverRaf = requestAnimationFrame(() => {
      this.hoverRaf = 0
      const ev = this.pendingMove
      this.pendingMove = null
      if (ev && !this.destroyed) this.hover(ev)
    })
  }

  private hover(ev: MouseEvent): void {
    if (this.map.isMoving()) return
    const rect = this.map.getCanvas().getBoundingClientRect()
    const x = ev.clientX - rect.left
    const y = ev.clientY - rect.top
    const ll = this.map.unproject([x, y])
    const info = this.featureAt(x, y, ll.lng, ll.lat)
    this.map.getCanvas().style.cursor = info ? 'pointer' : ''
    this.setHighlight('hover', info)
    this.opts.events.onHover(info ? { x: ev.clientX, y: ev.clientY, info } : null)
  }

  private clearHover(): void {
    this.setHighlight('hover', null)
    this.opts.events.onHover(null)
  }

  private onClick(x: number, y: number, lng: number, lat: number): void {
    const info = this.featureAt(x, y, lng, lat)
    this.setHighlight('sel', info)
    this.opts.events.onSelect({ lng, lat, info })
  }

  /** Highlight a selection that did not come from a map click (search result, "top areas" entry). */
  select(lng: number, lat: number, place?: Selection['place']): void {
    const p = this.map.project([lng, lat])
    const info = this.featureAt(p.x, p.y, lng, lat)
    this.setHighlight('sel', info)
    this.opts.events.onSelect({ lng, lat, info, ...(place ? { place } : {}) })
  }

  clearSelection(): void {
    this.setHighlight('sel', null)
  }

  private rendered(x: number, y: number): MapGeoJSONFeature | null {
    const layers = this.heat.fillIds
    if (!layers.length) return null
    const feats = this.map.queryRenderedFeatures([x, y], { layers })
    let best: MapGeoJSONFeature | null = null
    let bestRank = -1
    for (const f of feats) {
      const rank = this.order.get(f.layer.id) ?? -1
      if (rank > bestRank) {
        best = f
        bestRank = rank
      }
    }
    return best
  }

  private featureAt(x: number, y: number, lng: number, lat: number): FeatureInfo | null {
    const f = this.rendered(x, y)
    if (!f) return null
    const band = this.bands.get(f.layer.id)
    if (!band) return null
    const props = (f.properties ?? {}) as FeatureInfo['props']
    const base = {
      bandId: band.id, datasetId: band.datasetId, layerId: band.layerId, kind: band.kind, lng, lat, props,
      valueKey: band.valueKey, value: num(props[band.valueKey]), n: band.nKey ? num(props[band.nKey]) : null,
      q: num(props.q), quality: this.opts.qualityOf(band.datasetId),
    }
    if (band.kind === 'hex' && band.res !== undefined) {
      const cell = latLngToCell(lat, lng, band.res)
      const [cLat, cLng] = cellToLatLng(cell)
      return { ...base, res: band.res, key: cell, center: [cLng, cLat], name: null }
    }
    const id = f.id ?? (props.id as string | number | undefined)
    return {
      ...base,
      key: `${band.layerId}:${id ?? ''}`,
      ...(id !== undefined ? { fid: id } : {}),
      center: bboxCenter(f.geometry.type === 'GeometryCollection' ? [] : f.geometry.coordinates),
      name: typeof props.nm === 'string' ? props.nm : null,
    }
  }

  private setHighlight(kind: 'hover' | 'sel', info: FeatureInfo | null): void {
    if (!this.styleReady) return
    const stateKey = kind
    const prev = kind === 'hover' ? this.hoverArea : this.selArea
    const band = info ? this.bands.get(info.bandId) : null
    const area = info && band && band.kind === 'area' && info.fid !== undefined
      ? { source: band.sourceId, sourceLayer: band.layerId, id: info.fid }
      : null
    const same = prev && area && prev.source === area.source && prev.sourceLayer === area.sourceLayer && prev.id === area.id
    if (prev && !same) this.map.setFeatureState(prev, { [stateKey]: false })
    if (area && !same) this.map.setFeatureState(area, { [stateKey]: true })
    if (kind === 'hover') this.hoverArea = area
    else this.selArea = area

    if (kind === 'sel') this.selCell = info && info.kind === 'hex' && info.res !== undefined ? { cell: info.key, res: info.res } : null
    this.writeHexHighlight(info && info.kind === 'hex' && kind === 'hover' ? info : null)
  }

  private lastHoverHex: FeatureInfo | null = null

  private writeHexHighlight(hoverHex: FeatureInfo | null): void {
    this.lastHoverHex = hoverHex
    const src = this.map.getSource(HL_SOURCE) as GeoJSONSource | undefined
    if (!src) return
    const features: GeoJSON.Feature[] = []
    const ring = (cell: string): GeoJSON.Position[] => cellToBoundary(cell, true)
    if (this.selCell) {
      features.push({ type: 'Feature', properties: { k: 'sel' }, geometry: { type: 'Polygon', coordinates: [ring(this.selCell.cell)] } })
    }
    if (this.lastHoverHex && this.lastHoverHex.key !== this.selCell?.cell) {
      features.push({ type: 'Feature', properties: { k: 'hover' }, geometry: { type: 'Polygon', coordinates: [ring(this.lastHoverHex.key)] } })
    }
    src.setData({ type: 'FeatureCollection', features })
  }

  /** Feature state does not survive a source reload: forget what we set. */
  private clearAreaStates(): void {
    this.hoverArea = null
    this.selArea = null
  }

  // ---- pins ---------------------------------------------------------------------------------------------------

  setPins(pins: PinState[]): void {
    const key = JSON.stringify(pins)
    if (key === this.pinsKey) return
    this.pinsKey = key
    this.markers.forEach((m) => m.remove())
    this.markers = pins.map((p, i) => {
      const el = document.createElement('div')
      el.className = `hm-pin hm-pin-${i + 1}`
      el.textContent = String(i + 1)
      el.title = p.label
      return new Marker({ element: el, anchor: 'bottom' }).setLngLat([p.lng, p.lat]).addTo(this.map)
    })
  }

  // ---- loading indicator ----------------------------------------------------------------------------------------

  private scheduleLoading(): void {
    if (this.loadingRaf || this.destroyed) return
    this.loadingRaf = requestAnimationFrame(() => {
      this.loadingRaf = 0
      if (!this.destroyed && this.styleReady) this.opts.events.onLoading(!this.map.areTilesLoaded())
    })
  }

  // ---- scanning the rendered view ---------------------------------------------------------------------------------

  private scheduleScan(): void {
    window.clearTimeout(this.scanTimer)
    this.scanTimer = window.setTimeout(() => {
      if (!this.destroyed && this.styleReady && !this.map.isMoving()) this.opts.events.onScan(this.scan())
    }, 250)
  }

  /** Distinct features of the finest rendered band of each dataset in view. */
  scan(): Scan {
    const layers = this.heat.fillIds
    if (!layers.length) return { items: [], values: [], center: null }
    const feats = this.map.queryRenderedFeatures({ layers })

    const canvas = this.map.getCanvas()
    const cf = this.rendered(canvas.clientWidth / 2, canvas.clientHeight / 2)
    const cb = cf ? this.bands.get(cf.layer.id) : undefined
    const center: Scan['center'] = cb
      ? { datasetId: cb.datasetId, id: cb.kind === 'area' ? String(cf?.properties?.[cb.idProp] ?? '') || null : null }
      : null

    // Only the finest band per dataset that has anything in view, so cell sizes are not mixed.
    const finest = new Map<string, number>()
    for (const f of feats) {
      const band = this.bands.get(f.layer.id)
      if (!band) continue
      const rank = this.order.get(f.layer.id) ?? -1
      if (rank > (finest.get(band.datasetId) ?? -1)) finest.set(band.datasetId, rank)
    }

    const seen = new Map<string, TopItem>()
    for (const f of feats) {
      const band = this.bands.get(f.layer.id)
      if (!band || (this.order.get(f.layer.id) ?? -1) !== finest.get(band.datasetId)) continue
      const props = f.properties ?? {}
      const value = num(props[band.valueKey])
      if (value === null) continue
      let key: string
      let center: [number, number]
      let name: string | null = null
      if (band.kind === 'hex' && band.res !== undefined) {
        const c = hexCentroid(f)
        if (!c) continue
        const cell = latLngToCell(c[1], c[0], band.res)
        key = cell
        const [la, ln] = cellToLatLng(cell)
        center = [ln, la]
      } else {
        key = `${band.layerId}:${f.id ?? props.id ?? ''}`
        center = bboxCenter(f.geometry.type === 'GeometryCollection' ? [] : f.geometry.coordinates)
        name = typeof props.nm === 'string' ? props.nm : null
      }
      if (seen.has(key)) continue
      seen.set(key, {
        key, name, value, lng: center[0], lat: center[1], n: band.nKey ? num(props[band.nKey]) : null,
        datasetId: band.datasetId, layerId: band.layerId, kind: band.kind, q: num(props.q),
      })
    }
    const items = [...seen.values()]
    return { items, values: items.map((i) => i.value), center }
  }

  rescan(): void {
    if (this.styleReady && !this.destroyed) this.opts.events.onScan(this.scan())
  }
}
