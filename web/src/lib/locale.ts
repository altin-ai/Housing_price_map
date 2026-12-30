import { TZ_COUNTRY } from './tzCountry'
import type { AreaUnit } from './units'

const GROUPS: Record<string, string> = {
  EUR: 'AD AT AX BE BL CY DE EE ES FI FR GF GP GR HR IE IT LT LU LV MC ME MF MQ MT NL PM PT RE SI SK SM TF VA XK YT',
  USD: 'US AS EC FM GU MH MP PR PW SV TC TL UM VG VI BQ ZW',
  XAF: 'CM CF CG GA GQ TD',
  XOF: 'BF BJ CI GW ML NE SN TG',
  XCD: 'AG AI DM GD KN LC MS VC',
  XPF: 'NC PF WF',
  AUD: 'AU CC CX HM KI NF NR TV',
  NZD: 'NZ CK NU PN TK',
  GBP: 'GB GG IM JE GS',
  CHF: 'CH LI',
  DKK: 'DK FO GL',
  NOK: 'NO SJ BV',
  ILS: 'IL PS',
  MAD: 'MA EH',
  AED: 'AE', AFN: 'AF', ALL: 'AL', AMD: 'AM', AOA: 'AO', ARS: 'AR', AZN: 'AZ', BAM: 'BA', BBD: 'BB',
  BDT: 'BD', BGN: 'BG', BHD: 'BH', BIF: 'BI', BMD: 'BM', BND: 'BN', BOB: 'BO', BRL: 'BR', BSD: 'BS',
  BTN: 'BT', BWP: 'BW', BYN: 'BY', BZD: 'BZ', CAD: 'CA', CDF: 'CD', CLP: 'CL', CNY: 'CN', COP: 'CO',
  CRC: 'CR', CUP: 'CU', CVE: 'CV', CZK: 'CZ', DJF: 'DJ', DOP: 'DO', DZD: 'DZ', EGP: 'EG', ERN: 'ER',
  ETB: 'ET', FJD: 'FJ', GEL: 'GE', GHS: 'GH', GIP: 'GI', GMD: 'GM', GNF: 'GN', GTQ: 'GT', GYD: 'GY',
  HKD: 'HK', HNL: 'HN', HTG: 'HT', HUF: 'HU', IDR: 'ID', INR: 'IN', IQD: 'IQ', IRR: 'IR', ISK: 'IS',
  JMD: 'JM', JOD: 'JO', JPY: 'JP', KES: 'KE', KGS: 'KG', KHR: 'KH', KMF: 'KM', KRW: 'KR', KWD: 'KW',
  KYD: 'KY', KZT: 'KZ', LAK: 'LA', LBP: 'LB', LKR: 'LK', LRD: 'LR', LSL: 'LS', LYD: 'LY', MDL: 'MD',
  MGA: 'MG', MKD: 'MK', MMK: 'MM', MNT: 'MN', MOP: 'MO', MRU: 'MR', MUR: 'MU', MVR: 'MV', MWK: 'MW',
  MXN: 'MX', MYR: 'MY', MZN: 'MZ', NAD: 'NA', NGN: 'NG', NIO: 'NI', NPR: 'NP', OMR: 'OM', PAB: 'PA',
  PEN: 'PE', PGK: 'PG', PHP: 'PH', PKR: 'PK', PLN: 'PL', PYG: 'PY', QAR: 'QA', RON: 'RO', RSD: 'RS',
  RUB: 'RU', RWF: 'RW', SAR: 'SA', SBD: 'SB', SCR: 'SC', SDG: 'SD', SEK: 'SE', SGD: 'SG', SLE: 'SL',
  SOS: 'SO', SRD: 'SR', SSP: 'SS', SYP: 'SY', SZL: 'SZ', THB: 'TH', TJS: 'TJ', TMT: 'TM', TND: 'TN',
  TOP: 'TO', TRY: 'TR', TTD: 'TT', TWD: 'TW', TZS: 'TZ', UAH: 'UA', UGX: 'UG', UYU: 'UY', UZS: 'UZ',
  VES: 'VE', VND: 'VN', VUV: 'VU', WST: 'WS', YER: 'YE', ZAR: 'ZA', ZMW: 'ZM',
}

const COUNTRY_CURRENCY: ReadonlyMap<string, string> = new Map(
  Object.entries(GROUPS).flatMap(([cur, ccs]) => ccs.split(' ').map((cc) => [cc, cur] as const)),
)

/** Countries where floor areas are quoted in square feet. */
const IMPERIAL = new Set(['US', 'GB', 'CA', 'IN', 'HK', 'SG', 'MY', 'AE', 'PK', 'BD', 'LR', 'MM'])

export const currencyOfCountry = (cc: string | null | undefined): string | null =>
  (cc && COUNTRY_CURRENCY.get(cc.toUpperCase())) || null

export const areaUnitOfCountry = (cc: string | null | undefined): AreaUnit =>
  cc && IMPERIAL.has(cc.toUpperCase()) ? 'ft2' : 'm2'

const regionOfLocale = (tag: string): string | null => {
  try {
    return new Intl.Locale(tag).region ?? null
  } catch {
    return null
  }
}

/** Best guess of the user's country: time zone first (location), then the browser language region. */
export function detectRegion(): string | null {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    const cc = tz ? TZ_COUNTRY[tz] : undefined
    if (cc) return cc
  } catch {
    /* ignore */
  }
  const langs = typeof navigator !== 'undefined' ? (navigator.languages?.length ? navigator.languages : [navigator.language]) : []
  for (const l of langs) {
    const r = l ? regionOfLocale(l) : null
    if (r) return r
  }
  return null
}

export function detectCurrency(region: string | null = detectRegion()): string {
  return currencyOfCountry(region) ?? 'USD'
}

/** First browser language whose base language we ship, else English. */
export function detectLang(supported: readonly string[]): string {
  const langs = typeof navigator !== 'undefined' ? (navigator.languages?.length ? navigator.languages : [navigator.language]) : []
  for (const l of langs) {
    const base = (l ?? '').toLowerCase().split('-')[0] ?? ''
    if (supported.includes(base)) return base
  }
  return 'en'
}

/** Locale tag for number formatting: keep the browser's regional variant when it matches the UI language. */
export function localeFor(lang: string): string {
  const langs = typeof navigator !== 'undefined' ? (navigator.languages?.length ? navigator.languages : [navigator.language]) : []
  const hit = langs.find((l) => l && l.toLowerCase().split('-')[0] === lang)
  return hit ?? lang
}

export function currencyName(code: string, lang: string): string {
  try {
    return new Intl.DisplayNames([lang], { type: 'currency' }).of(code) ?? code
  } catch {
    return code
  }
}

export function countryName(cc: string, lang: string): string {
  try {
    return new Intl.DisplayNames([lang], { type: 'region' }).of(cc) ?? cc
  } catch {
    return cc
  }
}
