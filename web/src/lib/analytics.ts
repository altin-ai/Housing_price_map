/**
 * Optional, privacy-friendly usage statistics.
 *
 * Nothing is sent unless the site was built with `VITE_GOATCOUNTER` (a GoatCounter site code, free for
 * non-commercial use) and/or `VITE_CF_BEACON` (a Cloudflare Web Analytics token). No cookies are set, the
 * URL hash (which holds the map position) and search text are never sent, and "Do Not Track" or the in-app
 * opt-out disables everything.
 */

const GC_CODE = (import.meta.env.VITE_GOATCOUNTER as string | undefined)?.trim() || ''
const CF_TOKEN = (import.meta.env.VITE_CF_BEACON as string | undefined)?.trim() || ''
const OPT_OUT_KEY = 'hm.analytics.optout'

interface GoatCounterApi {
  count?: (v: { path: string; title?: string; event?: boolean }) => void
}

declare global {
  interface Window {
    goatcounter?: GoatCounterApi
  }
}

export const analyticsConfigured = (): boolean => GC_CODE !== '' || CF_TOKEN !== ''

export function analyticsOptedOut(): boolean {
  try {
    if (localStorage.getItem(OPT_OUT_KEY) === '1') return true
  } catch {
    /* storage unavailable */
  }
  const dnt = navigator.doNotTrack ?? (window as unknown as { doNotTrack?: string }).doNotTrack
  return dnt === '1' || dnt === 'yes'
}

export function setAnalyticsOptOut(out: boolean): void {
  try {
    if (out) localStorage.setItem(OPT_OUT_KEY, '1')
    else localStorage.removeItem(OPT_OUT_KEY)
  } catch {
    /* ignore */
  }
}

let started = false

function addScript(src: string, attrs: Record<string, string>): void {
  const s = document.createElement('script')
  s.async = true
  s.src = src
  for (const [k, v] of Object.entries(attrs)) s.setAttribute(k, v)
  document.head.appendChild(s)
}

/** Load the analytics scripts (once). GoatCounter counts the page view itself when its script loads. */
export function startAnalytics(): void {
  if (started || !analyticsConfigured() || analyticsOptedOut()) return
  started = true
  if (GC_CODE) {
    addScript('https://gc.zgo.at/count.js', { 'data-goatcounter': `https://${GC_CODE}.goatcounter.com/count` })
  }
  if (CF_TOKEN) {
    addScript('https://static.cloudflareinsights.com/beacon.min.js', {
      'data-cf-beacon': JSON.stringify({ token: CF_TOKEN, spa: true }),
    })
  }
}

const sent = new Set<string>()

/** Count a named action (e.g. "metric:walk"). Repeats within a minute are dropped. */
export function track(event: string): void {
  if (!started || analyticsOptedOut() || !window.goatcounter?.count) return
  const stamp = `${event}@${Math.floor(Date.now() / 60_000)}`
  if (sent.has(stamp)) return
  sent.add(stamp)
  window.goatcounter.count({ path: `app/${event}`, title: event, event: true })
}
