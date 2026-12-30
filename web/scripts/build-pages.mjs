// Adds a text page per country and major city, and sitemap.xml, to the built site in dist/.
// Without map data (a checkout that has not run the pipeline) there is nothing to write about, so it does nothing.
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { siteUrl } from '../site.config.ts'

const dist = fileURLToPath(new URL('../dist', import.meta.url))

if (!existsSync(`${dist}/data/manifest.json`)) {
  console.log('text pages: no map data in dist/data, skipped')
} else {
  // The generator shares TypeScript modules with the app, so Vite loads it.
  const vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    server: { middlewareMode: true, ws: false },
    appType: 'custom',
    logLevel: 'warn',
  })
  try {
    const { writePages } = await vite.ssrLoadModule('/src/pages/build.ts')
    const started = Date.now()
    const count = await writePages(dist, { url: siteUrl(), goatcounter: process.env.VITE_GOATCOUNTER?.trim() ?? '' })
    console.log(`text pages: ${count} written in ${((Date.now() - started) / 1000).toFixed(1)} s`)
  } finally {
    await vite.close()
  }
}
