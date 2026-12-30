import { PMTiles, Protocol } from 'pmtiles'

/** One PMTiles reader per archive, shared by MapLibre (through the protocol) and by direct point queries. */
export const protocol = new Protocol()

const archives = new Map<string, PMTiles>()

export function archive(url: string): PMTiles {
  let p = archives.get(url)
  if (!p) {
    p = new PMTiles(url)
    archives.set(url, p)
    protocol.add(p)
  }
  return p
}
