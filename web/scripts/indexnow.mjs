// Tells Bing, Yandex and the other IndexNow search engines (not Google) which pages the published site has.
// The key is public by design: search engines check that the site serves it at the address given here.
import { siteUrl } from '../site.config.ts'

const KEY = 'a7c1f0e94b6d4d1c8f25b3e6907d42aa'
const site = siteUrl()

const res = await fetch(`${site}sitemap.xml`)
if (!res.ok) throw new Error(`sitemap.xml: HTTP ${res.status}`)
const urlList = [...(await res.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].replaceAll('&amp;', '&'))

const answer = await fetch('https://api.indexnow.org/indexnow', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json; charset=utf-8' },
  body: JSON.stringify({ host: new URL(site).host, key: KEY, keyLocation: `${site}${KEY}.txt`, urlList }),
})
console.log(`IndexNow: ${urlList.length} addresses sent, HTTP ${answer.status} ${await answer.text()}`)
if (!answer.ok) process.exitCode = 1
