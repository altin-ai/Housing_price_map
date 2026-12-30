import { afterEach, describe, expect, it, vi } from 'vitest'
import { dataset, uk } from '../test/datasets'
import { absUrl, boundsIntersect, datasetFile, inBounds, loadManifest, type Manifest } from './manifest'

/** Two separate regions inside one bounding box, like Hawaii and the mainland. */
const split = () =>
  dataset({
    id: 'split',
    bounds: [0, 0, 11, 11],
    parts: [[0, 0, 1, 1], [10, 10, 11, 11]],
  })

describe('coverage', () => {
  it('is the bounding box when there is no mask', () => {
    const d = dataset({ id: 'box', bounds: [0, 0, 10, 10] })
    expect(inBounds(d, 5, 5)).toBe(true)
    expect(inBounds(d, 11, 5)).toBe(false)
    expect(boundsIntersect(d, [9, 9, 20, 20])).toBe(true)
    expect(boundsIntersect(d, [11, 0, 20, 10])).toBe(false)
  })

  it('is the mask when there is one, so the gap between regions does not count', () => {
    const d = split()
    expect(inBounds(d, 0.5, 0.5)).toBe(true)
    expect(inBounds(d, 10.5, 10.5)).toBe(true)
    expect(inBounds(d, 5, 5)).toBe(false)
    expect(inBounds(d, 1, 1)).toBe(true)
    expect(boundsIntersect(d, [4, 4, 6, 6])).toBe(false)
    expect(boundsIntersect(d, [0.9, 0.9, 3, 3])).toBe(true)
    expect(boundsIntersect(d, [-5, -5, 20, 20])).toBe(true)
  })

  it('falls back to the bounding box for an empty mask', () => {
    const d = dataset({ id: 'e', bounds: [0, 0, 10, 10], parts: [] })
    expect(inBounds(d, 5, 5)).toBe(true)
  })
})

describe('datasetFile', () => {
  it('finds a file by id and names the dataset when it is missing', () => {
    expect(datasetFile(uk(), 'fine').url).toBe('data/uk-ppd-fine.pmtiles')
    expect(() => datasetFile(uk(), 'nope')).toThrow('dataset uk-ppd: no file "nope"')
  })
})

describe('absUrl', () => {
  it('resolves against the page, so the site works from any sub-path', () => {
    expect(absUrl('data/x.pmtiles')).toBe(new URL('data/x.pmtiles', document.baseURI).href)
    expect(absUrl('data/x.pmtiles')).toMatch(/\/data\/x\.pmtiles$/)
  })
})

describe('loadManifest', () => {
  afterEach(() => vi.unstubAllGlobals())

  const respond = (status: number, body: unknown) => {
    const fetchMock = vi.fn(async () => ({ ok: status >= 200 && status < 300, status, json: async () => body }))
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  it('fetches the manifest fresh every time', async () => {
    const manifest: Manifest = { schema: 1, generated: 'now', fx: { base: 'USD', date: '2024-01-01', rates: { USD: 1 } }, datasets: [] }
    const fetchMock = respond(200, manifest)
    await expect(loadManifest()).resolves.toEqual(manifest)
    expect(fetchMock).toHaveBeenCalledWith(absUrl('data/manifest.json'), { cache: 'no-cache' })
  })

  it('reports an HTTP error', async () => {
    respond(404, {})
    await expect(loadManifest()).rejects.toThrow('manifest.json: HTTP 404')
  })

  it('refuses a schema it does not know', async () => {
    respond(200, { schema: 2, datasets: [] })
    await expect(loadManifest()).rejects.toThrow('Unsupported manifest schema 2')
  })
})
