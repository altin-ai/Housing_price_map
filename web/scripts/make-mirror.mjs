// Makes dist-mirror/ from dist/: the same site without the map data, which it reads from the main site instead.
// The data is far above the file size limits of most free hosts; the rest is a few megabytes.
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { siteUrl } from '../site.config.ts'

const web = fileURLToPath(new URL('..', import.meta.url))
const [from, to] = [`${web}dist`, `${web}dist-mirror`]

rmSync(to, { recursive: true, force: true })
cpSync(from, to, { recursive: true, filter: (path) => path !== `${from}/data` })

const index = `${to}/index.html`
const html = readFileSync(index, 'utf8')
const marked = html.replace('<head>', `<head>\n    <meta name="hm-data-home" content="${siteUrl()}" />`)
if (marked === html) throw new Error('dist/index.html has no <head> to mark')
writeFileSync(index, marked)
console.log(`mirror: dist-mirror/ reads its map data from ${siteUrl()}`)
