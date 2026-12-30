const SPECIAL: Record<string, string> = {
  ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', đ: 'd', ð: 'd', þ: 'th', ł: 'l', ı: 'i', ħ: 'h', ŋ: 'n', ĸ: 'k',
}
const SPECIAL_RE = /[ßæœøđðþłıħŋĸ]/g
// Latin/Greek/Cyrillic combining diacritics, Hebrew points and Arabic harakat; Indic/Thai marks are meaningful and stay.
const COMBINING_RE = /[\u0300-\u036f\u0483-\u0489\u0591-\u05c7\u064b-\u065f\u0670]/g
const APOSTROPHE_RE = /['’‘`´ʻʼ]/g
const NON_WORD_RE = /[^\p{L}\p{N}]+/gu
const ASCII_RE = /^[\x00-\x7f]*$/

/** Lower-case, strip accents ("Zürich" -> "zurich", "Łódź" -> "lodz", "Straße" -> "strasse"). Keeps punctuation. */
export function fold(s: string): string {
  let t = s.toLowerCase()
  if (!ASCII_RE.test(t)) t = t.normalize('NFKD').replace(COMBINING_RE, '').replace(SPECIAL_RE, (c) => SPECIAL[c] ?? c)
  return t
}

/** Search normal form: folded, apostrophes removed, everything that is not a letter or digit becomes one space. */
export function norm(s: string): string {
  return fold(s).replace(APOSTROPHE_RE, '').replace(NON_WORD_RE, ' ').trim()
}

export function tokens(s: string): string[] {
  const n = norm(s)
  return n ? n.split(' ') : []
}

// Abbreviation groups: every member is indexed under all the others, so "St Louis" finds "Saint Louis" and back.
const ALIAS_GROUPS = [
  ['st', 'saint', 'sankt', 'sint'],
  ['ste', 'sainte'],
  ['mt', 'mount'],
  ['ft', 'fort'],
]
const ALIASES = new Map<string, string[]>(ALIAS_GROUPS.flatMap((g) => g.map((t) => [t, g] as const)))

export function aliasTerms(term: string): string | string[] {
  return ALIASES.get(term) ?? term
}

/** Optimal-string-alignment (Damerau-Levenshtein with adjacent transpositions); returns max + 1 when over `max`. */
export function osa(a: string, b: string, max = Infinity): number {
  const la = a.length
  const lb = b.length
  if (Math.abs(la - lb) > max) return max + 1
  if (!la) return lb
  if (!lb) return la
  let prev2: number[] = []
  let prev: number[] = Array.from({ length: lb + 1 }, (_, j) => j)
  for (let i = 1; i <= la; i++) {
    const cur: number[] = [i]
    let rowMin = i
    for (let j = 1; j <= lb; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost)
      if (i > 1 && j > 1 && a.charCodeAt(i - 1) === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === b.charCodeAt(j - 1)) {
        v = Math.min(v, prev2[j - 2]! + 1)
      }
      cur[j] = v
      if (v < rowMin) rowMin = v
    }
    if (rowMin > max) return max + 1
    prev2 = prev
    prev = cur
  }
  return prev[lb]!
}

/** Distance between a (possibly partially typed) query and the start of a name: "pariss" ~ "paris", "nwe yo" ~ "new york". */
export function prefixOsa(q: string, name: string, max = Infinity): number {
  let best = osa(q, name, max)
  const n = q.length
  for (const k of [n - 1, n, n + 1]) {
    if (k < 1 || k >= name.length) continue
    best = Math.min(best, osa(q, name.slice(0, k), Math.min(max, best)))
  }
  return best
}

/** Every query token equals the start of some token of `text` (both already normalised). */
export function tokensMatch(queryTokens: string[], text: string): boolean {
  if (!queryTokens.length) return false
  const words = text.split(' ')
  return queryTokens.every((q) => words.some((w) => w === q || w.startsWith(q)))
}

/** [start, end) ranges of `text` that match the query words (accent/case-insensitive), for <mark> highlighting. */
export function highlightRanges(text: string, query: string): Array<[number, number]> {
  const qts = tokens(query)
  if (!qts.length || !text) return []
  let folded = ''
  const starts: number[] = []
  const ends: number[] = []
  let i = 0
  for (const ch of text) {
    const f = norm(ch) || (/[\p{L}\p{N}]/u.test(ch) ? '' : ' ')
    for (let k = 0; k < f.length; k++) {
      folded += f[k]
      starts.push(i)
      ends.push(i + ch.length)
    }
    i += ch.length
  }
  const ranges: Array<[number, number]> = []
  for (const q of qts) {
    for (let len = q.length; len >= Math.min(3, q.length); len--) {
      const t = q.slice(0, len)
      let pos = folded.indexOf(t)
      while (pos > 0 && folded[pos - 1] !== ' ') pos = folded.indexOf(t, pos + 1)
      if (pos >= 0) {
        ranges.push([starts[pos]!, ends[pos + t.length - 1]!])
        break
      }
    }
  }
  ranges.sort((a, b) => a[0] - b[0])
  const merged: Array<[number, number]> = []
  for (const r of ranges) {
    const last = merged[merged.length - 1]
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
    else merged.push([r[0], r[1]])
  }
  return merged
}
