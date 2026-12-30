/**
 * Parses what people type into an amount box: "250000", "250,000", "250 000", "1.2m", "450k", "€ 1 200 000", "1,5m".
 * `locale` decides what a lone separator followed by three digits means: "250,000" is 250 thousand in English and
 * "250.000" is in German. Returns null when nothing numeric is there.
 */
export function parseAmount(raw: string, locale = 'en'): number | null {
  let s = raw.trim().toLowerCase().replace(/[\s\u00a0\u202f'\u2019]/g, '')
  if (!s) return null
  let mult = 1
  const suffix = /([kmb])$/.exec(s)
  if (suffix) {
    mult = suffix[1] === 'k' ? 1e3 : suffix[1] === 'm' ? 1e6 : 1e9
    s = s.slice(0, -1)
  }
  s = s.replace(/[^\d.,-]/g, '')

  const commas = (s.match(/,/g) ?? []).length
  const dots = (s.match(/\./g) ?? []).length
  let decimal: string | null = null
  if (commas && dots) {
    // Both present: the right-most one is the decimal mark.
    decimal = s.lastIndexOf(',') > s.lastIndexOf('.') ? ',' : '.'
  } else if (commas || dots) {
    const mark = commas ? ',' : '.'
    const grouping = commas + dots > 1 || (s.length - s.lastIndexOf(mark) === 4 && mark === groupMark(locale))
    if (!grouping) decimal = mark
  }
  if (decimal) {
    const i = s.lastIndexOf(decimal)
    s = `${s.slice(0, i).replace(/[.,]/g, '')}.${s.slice(i + 1)}`
  } else {
    s = s.replace(/[.,]/g, '')
  }
  const v = parseFloat(s)
  return Number.isFinite(v) ? v * mult : null
}

const groupMarks = new Map<string, string>()

/** The thousands separator of a locale's numbers (","  in English, "." in German). */
function groupMark(locale: string): string {
  let g = groupMarks.get(locale)
  if (g === undefined) {
    try {
      g = new Intl.NumberFormat(locale).formatToParts(1234567.8).find((p) => p.type === 'group')?.value ?? ','
    } catch {
      g = ','
    }
    groupMarks.set(locale, g)
  }
  return g
}

/** Rounds a display value to something readable (2-3 significant digits) so slider positions give tidy bounds. */
export function snapDisplay(d: number, integer = false): number {
  if (integer) return Math.round(d)
  if (d === 0) return 0
  const digits = Math.abs(d) >= 1000 ? 2 : 3
  return Number(d.toPrecision(digits))
}
