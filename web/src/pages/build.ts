import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Manifest } from '../data/manifest'
import { buildModel, type GazetteerCore } from './model'
import { renderPages, renderSitemap, type SiteInfo } from './render'
import { TileReader } from './tiles'

const json = async <T>(path: string): Promise<T> => JSON.parse(await readFile(path, 'utf8')) as T

/** Write the text pages and sitemap.xml into the built site; returns the number of pages. */
export async function writePages(dist: string, opts: Pick<SiteInfo, 'url' | 'goatcounter'>): Promise<number> {
  const manifest = await json<Manifest>(join(dist, 'data/manifest.json'))
  const core = await json<GazetteerCore>(join(dist, 'data/gazetteer/core.json'))
  const site: SiteInfo = { ...opts, rates: { ...manifest.fx.rates, USD: 1 } }
  const pages = renderPages(site, await buildModel(manifest, core, new TileReader(dist)))

  const paths = new Set(pages.map((p) => p.path))
  if (paths.size !== pages.length) throw new Error('two pages share an address')
  for (const p of pages) {
    await mkdir(join(dist, p.path), { recursive: true })
    await writeFile(join(dist, p.path, 'index.html'), p.html)
  }
  await writeFile(join(dist, 'sitemap.xml'), renderSitemap(site, ['', ...paths], manifest.generated.slice(0, 10)))
  return pages.length
}
