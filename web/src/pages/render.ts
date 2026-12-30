import { areaUnitOfCountry, currencyOfCountry } from '../lib/locale'
import { getMetric } from '../lib/metrics'
import { formatValue, type UnitCtx } from '../lib/units'
import { LOCAL_SOURCES, type CityPage, type CountryPage } from './model'

export interface SiteInfo {
  /** Public address of the site, ending in "/"; canonical links and the sitemap use it. */
  url: string
  /** Units of a currency per 1 USD. */
  rates: Record<string, number>
  goatcounter: string
}

export interface Page {
  /** Path below the site root, ending in "/". */
  path: string
  html: string
}

const SITE_NAME = 'Housing Price Map'

export const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const CSS = `:root{color-scheme:light;font-family:system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;line-height:1.55;color:#0f172a;background:#eef1f6}
*{box-sizing:border-box}body{margin:0}main,header,footer{max-width:820px;margin:0 auto;padding:16px 20px}
main{background:#fff;border-radius:10px;box-shadow:0 1px 2px rgba(15,23,42,.08)}
a{color:#1d4ed8}h1{line-height:1.2;margin:.3em 0}.crumbs,.note,footer{color:#55627a;font-size:.9rem}
.price{font-size:2rem;font-weight:700;margin:.2em 0}.price small{font-size:1rem;font-weight:400;color:#55627a}
.go{display:inline-block;background:#1d4ed8;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:600}
.wrap{overflow-x:auto}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:7px 10px;border-bottom:1px solid #d9e0ea}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}`

function ctxFor(country: string, rates: Record<string, number>): UnitCtx {
  const local = currencyOfCountry(country)
  const rate = local ? rates[local] : undefined
  return {
    currency: local && rate ? local : 'USD',
    rate: local && rate ? rate : 1,
    areaUnit: areaUnitOfCountry(country),
    locale: 'en',
    sfx: { mo: '/month', yr: '/year', per1000: 'per 1,000 residents' },
  }
}

const usd = (ctx: UnitCtx): UnitCtx => ({ ...ctx, currency: 'USD', rate: 1 })

/** Prices are stored with three digits, so a converted one must not show more. */
function show(metric: string, v: number, ctx: UnitCtx, digits = 3): string {
  const { unit } = getMetric(metric)
  const rounded = unit === 'money' ? Number((v * ctx.rate).toPrecision(digits)) / ctx.rate : v
  return formatValue(unit, rounded, ctx)
}

/** "€370K (US$435K)": the local currency first, dollars after it for comparing countries. */
function money(v: number, ctx: UnitCtx, digits = 3): string {
  const local = show('p', v, ctx, digits)
  return ctx.currency === 'USD' ? local : `${local} (US${show('p', v, usd(ctx), digits)})`
}

/** Digits of a modelled price: it is good to a factor of two. */
const ROUGH = 2

const TAKES_THE = /\b(States|Kingdom|Emirates|Republic|Islands|Netherlands|Philippines|Bahamas|Gambia|Maldives|Comoros)\b|^Isle of/
const the = (name: string): string => (TAKES_THE.test(name) && !/^the /i.test(name) ? `the ${name}` : name)

const LABELS: Record<string, string> = {
  m: 'Price per area', rent: 'Typical monthly rent', yld: 'Gross rental yield', g1: 'Price change, 1 year',
  g5: 'Price change, 5 years', ar: 'Typical home size', inc: 'Household income', p2i: 'Price-to-income ratio',
  own: 'Owner-occupied homes', yb: 'Typical year built', n: 'Sales counted', den: 'Population density',
  saf: 'Safety index (0–100, higher is safer; from the national homicide rate)',
}

const facts = (metrics: Record<string, number>, ids: readonly string[], ctx: UnitCtx): string =>
  ids.filter((id) => metrics[id] !== undefined)
    .map((id) => `<tr><th scope="row">${LABELS[id]}</th><td class="n">${esc(show(id, metrics[id]!, ctx))}</td></tr>`)
    .join('')

const table = (head: string, rows: string): string => `<div class="wrap"><table>${head}<tbody>${rows}</tbody></table></div>`

interface Shell {
  path: string
  title: string
  description: string
  crumbs: { name: string; path: string }[]
  body: string
}

/** Counts page views the way the app does: cookie-free, off with Do Not Track or the opt-out in Settings. */
const counter = (code: string): string =>
  code
    ? `<script>(function(){try{if(localStorage.getItem('hm.analytics.optout')==='1')return}catch(e){}if(navigator.doNotTrack==='1')return;var s=document.createElement('script');s.async=true;s.src='https://gc.zgo.at/count.js';s.dataset.goatcounter='https://${esc(code)}.goatcounter.com/count';document.head.appendChild(s)})()</script>`
    : ''

function shell(site: SiteInfo, p: Shell): Page {
  const url = site.url + p.path
  const up = '../'.repeat(p.path.split('/').length - 1)
  const trail = [{ name: SITE_NAME, path: '' }, ...p.crumbs]
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: trail.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, item: site.url + c.path })),
  }
  const crumbs = trail
    .map((c, i) => (i === trail.length - 1 ? esc(c.name) : `<a href="${up}${c.path}">${esc(c.name)}</a>`))
    .join(' › ')
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(p.title)}</title>
<meta name="description" content="${esc(p.description)}">
<link rel="canonical" href="${esc(url)}">
<link rel="icon" type="image/svg+xml" href="${up}favicon.svg">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${SITE_NAME}">
<meta property="og:title" content="${esc(p.title)}">
<meta property="og:description" content="${esc(p.description)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${esc(site.url)}og.png">
<meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>
<style>${CSS}</style>
${counter(site.goatcounter)}
</head>
<body>
<header class="crumbs">${crumbs}</header>
<main>
${p.body}
</main>
<footer>Figures are indicative, can be out of date, and are not valuations or advice. <a href="${up}">Open the interactive map</a></footer>
</body>
</html>
`
  return { path: p.path, html }
}

const mapLink = (up: string, zoom: number, lat: number, lng: number, label: string): string =>
  `<p><a class="go" href="${up}#map=${zoom}/${lat}/${lng}">${esc(label)}</a></p>`

const sourceNote = (c: CountryPage): string =>
  `<p class="note">Source: <a href="${esc(c.dataset.source.url)}">${esc(c.dataset.source.name)}</a>. Data period: ${esc(c.dataset.period.replace(' .. ', ' to '))}. ${esc(c.dataset.source.attribution)}</p>`

/** What the price is, which differs by source: recorded sales, a home value index, or owners' own estimates. */
const PRICE_KIND: Record<string, string> = {
  US: 'The typical home value (Zillow Home Value Index)',
  GB: 'The typical recorded sale price',
  FR: 'The typical recorded sale price',
  CA: 'The typical home value, as estimated by owners in the 2021 census,',
}

/** The British figures leave out Scotland and Northern Ireland, so the pages must not say "United Kingdom". */
const coverageName = (c: CountryPage): string => (c.code === 'GB' ? 'England & Wales' : c.name)

const countryPath = (c: CountryPage): string => `prices/${c.slug}/`
const PRICES = { name: 'Home prices', path: 'prices/' }

export function renderCity(site: SiteInfo, country: CountryPage, city: CityPage): Page {
  const ctx = ctxFor(country.code, site.rates)
  const src = LOCAL_SOURCES[country.code]!
  const area = coverageName(country)
  const inside = city.region && city.region !== city.name ? `${city.name}, ${city.region}` : city.name
  const price = show('p', city.price, ctx)
  const path = `${countryPath(country)}${city.slug}/`

  const spread = city.range
    ? ` Most local areas lie between ${show('p', city.range[0], ctx)} and ${show('p', city.range[1], ctx)}.`
    : ''
  const method = src.weight
    ? `This is the middle value of ${city.areaCount} ${src.noun} within about ${city.radiusKm} km of the centre, weighted by ${src.weight === 'n' ? 'number of sales' : 'population'}.`
    : 'This is the figure for the municipality at the centre.'
  const neighbours = country.cities
    .filter((c) => c !== city)
    .map((c) => ({ c, d: (c.lat - city.lat) ** 2 + ((c.lng - city.lng) * Math.cos((city.lat * Math.PI) / 180)) ** 2 }))
    .sort((a, b) => a.d - b.d)
    .slice(0, 6)

  const body = `<h1>Home prices in ${esc(inside)}</h1>
<p class="price">${esc(price)}${ctx.currency === 'USD' ? '' : ` <small>US${esc(show('p', city.price, usd(ctx)))}</small>`}</p>
<p>${esc(PRICE_KIND[country.code]!)} in and around ${esc(city.name)} is ${esc(money(city.price, ctx))}.${esc(spread)} ${esc(city.name)} ranks ${city.rank} of ${country.cities.length} cities in ${esc(the(area))} on this site, from most to least expensive.</p>
${mapLink('../../../', 11, city.lat, city.lng, `See ${city.name} on the heat map`)}
<h2>Key figures</h2>
${table('', facts(city.metrics, ['m', 'g1', 'g5', 'rent', 'yld', 'ar', 'inc', 'p2i', 'own', 'yb', 'n'], ctx))}
${city.places.length >= 3 ? `<h2>${src.rows === 'areas' ? 'Prices by ZIP code' : 'Prices nearby'}</h2>
${table('<thead><tr><th scope="col">Area</th><th scope="col" class="n">Typical price</th></tr></thead>', city.places
    .map((r) => `<tr><td><a href="../../../#map=13/${r.lat.toFixed(4)}/${r.lng.toFixed(4)}">${esc(r.name)}</a></td><td class="n">${esc(show('p', r.price, ctx))}</td></tr>`)
    .join(''))}` : ''}
${neighbours.length ? `<h2>Nearest cities</h2><ul>${neighbours.map(({ c }) => `<li><a href="../${c.slug}/">${esc(c.name)}</a>: ${esc(show('p', c.price, ctx))}</li>`).join('')}</ul>` : ''}
<p class="note">${esc(method)}</p>
${sourceNote(country)}`

  return shell(site, {
    path,
    title: `Home prices in ${inside}: about ${price} | ${SITE_NAME}`,
    description: `${PRICE_KIND[country.code]!} in and around ${city.name} is ${price}.${spread} Compare neighbourhoods on a free heat map.`,
    crumbs: [PRICES, { name: area, path: countryPath(country) }, { name: city.name, path }],
    body,
  })
}

function renderLocalCountry(site: SiteInfo, c: CountryPage): Page {
  const ctx = ctxFor(c.code, site.rates)
  const area = coverageName(c)
  const byPrice = [...c.cities].sort((a, b) => a.rank - b.rank)
  const [top, bottom] = [byPrice[0]!, byPrice.at(-1)!]
  const text = `Of the ${byPrice.length} cities listed for ${the(area)}, ${top.name} is the most expensive, with a typical home price of ${show('p', top.price, ctx)}, and ${bottom.name} the least expensive, at ${show('p', bottom.price, ctx)}.`
  return shell(site, {
    path: countryPath(c),
    title: `Home prices in ${the(area)} by city | ${SITE_NAME}`,
    description: `${text} Compare cities and neighbourhoods on a free heat map.`,
    crumbs: [PRICES, { name: area, path: countryPath(c) }],
    body: `<h1>Home prices in ${esc(the(area))} by city</h1>
<p>${esc(text)}</p>
${mapLink('../../', c.zoom, c.lat, c.lng, `See ${the(area)} on the heat map`)}
${table('<thead><tr><th scope="col" class="n">Rank</th><th scope="col">City</th><th scope="col" class="n">Typical price</th><th scope="col" class="n">1-year change</th></tr></thead>', byPrice
    .map((x) => `<tr><td class="n">${x.rank}</td><td><a href="${x.slug}/">${esc(x.name)}</a>${x.region && x.region !== x.name && c.code !== 'GB' ? `, ${esc(x.region)}` : ''}</td><td class="n">${esc(show('p', x.price, ctx))}</td><td class="n">${x.metrics.g1 === undefined ? '–' : esc(show('g1', x.metrics.g1, ctx))}</td></tr>`)
    .join(''))}
${sourceNote(c)}`,
  })
}

function renderEstimate(site: SiteInfo, c: CountryPage, ranked: readonly CountryPage[]): Page {
  const ctx = ctxFor(c.code, site.rates)
  const e = c.estimate!
  const at = ranked.indexOf(c)
  const similar = ranked.slice(Math.max(0, at - 4), at + 5).filter((x) => x !== c)
  const price = money(e.p!, ctx, ROUGH)
  const name = the(c.name)
  return shell(site, {
    path: countryPath(c),
    title: `Home prices in ${name}: estimate and comparison | ${SITE_NAME}`,
    description: `A typical home in ${name} is estimated at about ${price}. This is a rough national estimate. Compare it with other countries on a free heat map.`,
    crumbs: [PRICES, { name: c.name, path: countryPath(c) }],
    body: `<h1>Home prices in ${esc(name)}</h1>
<p class="price">about ${esc(show('p', e.p!, ctx, ROUGH))}${ctx.currency === 'USD' ? '' : ` <small>US${esc(show('p', e.p!, usd(ctx), ROUGH))}</small>`} <small>(estimate)</small></p>
<p><strong>This is a rough estimate, not a recorded price.</strong> This site has no open sales data for ${esc(name)}, so it estimates one national figure from income and household size. The real typical price can be half or double this, and prices differ widely between cities.</p>
<p>By this estimate ${esc(name)} ranks ${at + 1} of ${ranked.length} estimated countries and territories, from most to least expensive.</p>
${mapLink('../../', c.zoom, c.lat, c.lng, `See ${name} on the heat map`)}
<h2>Key figures</h2>
${table('', facts(e, ['inc', 'den', 'saf'], ctx).replace(LABELS.inc!, `${LABELS.inc} (estimate)`))}
<h2>Countries with similar estimates</h2>
<ul>${similar.map((x) => `<li><a href="../${x.slug}/">${esc(x.name)}</a>: about US${esc(show('p', x.estimate!.p!, usd(ctx), ROUGH))}</li>`).join('')}</ul>
${sourceNote(c)}`,
  })
}

function renderIndex(site: SiteInfo, local: readonly CountryPage[], ranked: readonly CountryPage[]): Page {
  const dollars = usd(ctxFor('US', site.rates))
  const blocks = local
    .map((c) => {
      const ctx = ctxFor(c.code, site.rates)
      const top = [...c.cities].sort((a, b) => b.population - a.population).slice(0, 12)
      return `<h3><a href="${c.slug}/">${esc(coverageName(c))}</a></h3><p>${top.map((x) => `<a href="${c.slug}/${x.slug}/">${esc(x.name)}</a> ${esc(show('p', x.price, ctx))}`).join(' · ')}</p>`
    })
    .join('\n')
  return shell(site, {
    path: PRICES.path,
    title: `Home prices by country and city | ${SITE_NAME}`,
    description: `Typical home prices for cities in ${local.map(coverageName).join(', ')}, and rough estimates for ${ranked.length} other countries and territories.`,
    crumbs: [PRICES],
    body: `<h1>Home prices by country and city</h1>
<p>Pick a place to see its typical home price and how it compares, or <a href="../">open the interactive heat map</a>.</p>
<h2>Cities</h2>
${blocks}
<h2>Estimates for other countries</h2>
<p>These are rough national estimates from income and household size, not recorded prices. The real figure can be half or double.</p>
${table('<thead><tr><th scope="col" class="n">Rank</th><th scope="col">Country or territory</th><th scope="col" class="n">Estimate</th></tr></thead>', ranked
    .map((c, i) => `<tr><td class="n">${i + 1}</td><td><a href="${c.slug}/">${esc(c.name)}</a></td><td class="n">US${esc(show('p', c.estimate!.p!, dollars, ROUGH))}</td></tr>`)
    .join(''))}`,
  })
}

export function renderPages(site: SiteInfo, countries: readonly CountryPage[]): Page[] {
  const local = countries.filter((c) => !c.estimate)
  const ranked = countries.filter((c) => c.estimate).sort((a, b) => b.estimate!.p! - a.estimate!.p!)
  return [
    renderIndex(site, local, ranked),
    ...local.flatMap((c) => [renderLocalCountry(site, c), ...c.cities.map((x) => renderCity(site, c, x))]),
    ...ranked.map((c) => renderEstimate(site, c, ranked)),
  ]
}

export const renderSitemap = (site: SiteInfo, paths: readonly string[], lastmod: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${paths.map((p) => `<url><loc>${esc(site.url + p)}</loc><lastmod>${lastmod}</lastmod></url>`).join('\n')}
</urlset>
`
