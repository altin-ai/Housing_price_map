import type { MapController } from './controller'

let current: MapController | null = null
let waiting: ((c: MapController) => void) | null = null

/** The live map, for UI code that needs to move or query it. */
export const mapRef = {
  get: (): MapController | null => current,
  set: (c: MapController | null): void => {
    current = c
    if (c && waiting) {
      const run = waiting
      waiting = null
      run(c)
    }
  },
  /** Runs `fn` on the map now, or as soon as it exists (only the latest waiting call is kept). */
  when: (fn: (c: MapController) => void): void => {
    if (current) fn(current)
    else waiting = fn
  },
}
