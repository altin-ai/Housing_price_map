import { open } from 'node:fs/promises'
import { VectorTile } from '@mapbox/vector-tile'
import { latLngToCell } from 'h3-js'
import { PbfReader } from 'pbf'
import { PMTiles, type RangeResponse, type Source } from 'pmtiles'
import { datasetFile, type Dataset, type LayerDef } from '../data/manifest'
import { coreTileZoom, lngLatToTile, polygonContains } from '../data/pointQuery'

/** One feature of a layer: a hexagon, a postcode area, a municipality... */
export interface LocalArea {
  id: string
  name: string | null
  lat: number
  lng: number
  props: Record<string, unknown>
  contains: (lat: number, lng: number) => boolean
}

class DiskSource implements Source {
  private readonly path: string

  constructor(path: string) {
    this.path = path
  }

  getKey(): string {
    return this.path
  }

  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const file = await open(this.path)
    try {
      const data = new ArrayBuffer(length)
      const { bytesRead } = await file.read(new Uint8Array(data), 0, length, offset)
      return { data: bytesRead === length ? data : data.slice(0, bytesRead) }
    } finally {
      await file.close()
    }
  }
}

const EARTH_KM = 6371

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2
  return 2 * EARTH_KM * Math.asin(Math.sqrt(h))
}

function tileToLngLat(x: number, y: number, z: number): { lat: number; lng: number } {
  const n = 2 ** z
  return { lng: (x / n) * 360 - 180, lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI }
}

type Piece = LocalArea & { size: number }

/** Reads a layer's features straight from the PMTiles files on disk. */
export class TileReader {
  private readonly root: string
  private readonly archives = new Map<string, PMTiles>()
  private readonly tiles = new Map<string, Promise<Piece[]>>()

  /** `root` is the folder the manifest's file URLs are relative to. */
  constructor(root: string) {
    this.root = root
  }

  /** Every feature in the tiles that a circle around a point touches, each once. */
  areasNear(ds: Dataset, layer: LayerDef, lat: number, lng: number, radiusKm: number): Promise<LocalArea[]> {
    const dLat = radiusKm / 111
    const dLng = dLat / Math.max(0.1, Math.cos((lat * Math.PI) / 180))
    return this.areasIn(ds, layer, [lng - dLng, lat - dLat, lng + dLng, lat + dLat])
  }

  async areasIn(ds: Dataset, layer: LayerDef, box: [number, number, number, number], zoom?: number): Promise<LocalArea[]> {
    const file = datasetFile(ds, layer.file)
    const z = zoom ?? Math.min(file.maxzoom, Math.max(file.minzoom, coreTileZoom(layer)))
    const last = 2 ** z - 1
    const nw = lngLatToTile(box[0], box[3], z)
    const se = lngLatToTile(box[2], box[1], z)
    const jobs: Promise<Piece[]>[] = []
    for (let x = Math.max(0, nw.x); x <= Math.min(last, se.x); x++) {
      for (let y = Math.max(0, nw.y); y <= Math.min(last, se.y); y++) jobs.push(this.tile(file.url, layer, z, x, y))
    }
    // A feature on a tile border is in several tiles, cut to each: join the parts, placed where the largest one is.
    const byId = new Map<string, Piece>()
    for (const piece of (await Promise.all(jobs)).flat()) {
      const seen = byId.get(piece.id)
      if (!seen) byId.set(piece.id, piece)
      else {
        const main = piece.size > seen.size ? piece : seen
        byId.set(piece.id, { ...main, contains: (a, b) => seen.contains(a, b) || piece.contains(a, b) })
      }
    }
    return [...byId.values()]
  }

  private tile(url: string, layer: LayerDef, z: number, x: number, y: number): Promise<Piece[]> {
    const key = `${url}|${layer.id}|${z}/${x}/${y}`
    let got = this.tiles.get(key)
    if (!got) this.tiles.set(key, (got = this.readTile(url, layer, z, x, y)))
    return got
  }

  private async readTile(url: string, layer: LayerDef, z: number, x: number, y: number): Promise<Piece[]> {
    let archive = this.archives.get(url)
    if (!archive) this.archives.set(url, (archive = new PMTiles(new DiskSource(`${this.root}/${url}`))))
    const res = await archive.getZxy(z, x, y)
    const vl = res ? new VectorTile(new PbfReader(new Uint8Array(res.data))).layers[layer.id] : undefined
    const out: Piece[] = []
    for (let i = 0; vl && i < vl.length; i++) {
      const f = vl.feature(i)
      if (f.type !== 3) continue
      const rings = f.loadGeometry()
      const extent = vl.extent
      let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity]
      for (const p of rings.flat()) {
        x0 = Math.min(x0, p.x)
        x1 = Math.max(x1, p.x)
        y0 = Math.min(y0, p.y)
        y1 = Math.max(y1, p.y)
      }
      const { lat, lng } = tileToLngLat(x + (x0 + x1) / 2 / extent, y + (y0 + y1) / 2 / extent, z)
      out.push({
        id: layer.kind === 'hex' ? latLngToCell(lat, lng, layer.res!) : String(f.properties.id),
        name: typeof f.properties.nm === 'string' ? f.properties.nm : null,
        lat,
        lng,
        props: f.properties,
        size: (x1 - x0) * (y1 - y0),
        contains: (la, ln) => {
          const t = lngLatToTile(ln, la, z)
          return t.x === x && t.y === y && polygonContains(rings, (t.fx - x) * extent, (t.fy - y) * extent)
        },
      })
    }
    return out
  }
}
