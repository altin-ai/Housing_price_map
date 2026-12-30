import type { ExpressionSpecification } from 'maplibre-gl'
import type { MetricDef, RampId } from '../lib/metrics'

export type Palette = 'standard' | 'colorblind'

const RAMPS: Record<Palette, Record<RampId, string[]>> = {
  standard: {
    heat: ['#3b6fb6', '#2fa6c4', '#8fd3a8', '#f4f09a', '#fdc35a', '#f5803e', '#d73a2f', '#7a1f6b'],
    good: ['#d73027', '#f46d43', '#fdae61', '#fee08b', '#d9ef8b', '#a6d96a', '#66bd63', '#1a9850'],
    change: ['#2166ac', '#67a9cf', '#d1e5f0', '#f2f2f2', '#fddbc7', '#ef8a62', '#b2182b'],
  },
  colorblind: {
    heat: ['#440154', '#482878', '#3e4989', '#31688e', '#26828e', '#1f9e89', '#35b779', '#6ece58', '#b5de2b', '#fde725'],
    good: ['#440154', '#482878', '#3e4989', '#31688e', '#26828e', '#1f9e89', '#35b779', '#6ece58', '#b5de2b', '#fde725'],
    change: ['#b35806', '#f1a340', '#fee0b6', '#f7f7f7', '#d8daeb', '#998ec3', '#542788'],
  },
}

export interface Scale {
  min: number
  max: number
}

export const rampStops = (def: MetricDef, palette: Palette): string[] => RAMPS[palette][def.ramp]

const EPS = 1e-3

/** Position of `v` on the metric's colour scale, 0..1 (log or linear), clamped. */
export function scalePosition(def: MetricDef, v: number, scale: Scale = def): number {
  const f = def.log ? (x: number) => Math.log(Math.max(x, EPS)) : (x: number) => x
  const lo = f(scale.min)
  const hi = f(scale.max)
  if (!(hi > lo)) return 0
  return Math.min(1, Math.max(0, (f(v) - lo) / (hi - lo)))
}

/** Inverse of scalePosition. */
export function valueAt(def: MetricDef, t: number, scale: Scale = def): number {
  if (def.log) {
    const lo = Math.log(Math.max(scale.min, EPS))
    const hi = Math.log(Math.max(scale.max, EPS))
    return Math.exp(lo + t * (hi - lo))
  }
  return scale.min + t * (scale.max - scale.min)
}

const hex = (c: string): [number, number, number] => [
  parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16),
]

export function colorAt(def: MetricDef, v: number, palette: Palette, scale: Scale = def): string {
  const stops = rampStops(def, palette)
  const x = scalePosition(def, v, scale) * (stops.length - 1)
  const i = Math.min(stops.length - 2, Math.floor(x))
  const f = x - i
  const a = hex(stops[i]!)
  const b = hex(stops[i + 1]!)
  const ch = (k: 0 | 1 | 2) => Math.round(a[k] + (b[k] - a[k]) * f)
  return `rgb(${ch(0)},${ch(1)},${ch(2)})`
}

/** CSS gradient that matches the map colours (stops are evenly spaced on the scale). */
export function gradientCss(def: MetricDef, palette: Palette, dir = 'to right'): string {
  const stops = rampStops(def, palette)
  return `linear-gradient(${dir}, ${stops.map((c, i) => `${c} ${((i / (stops.length - 1)) * 100).toFixed(1)}%`).join(', ')})`
}

/** MapLibre expression colouring a feature by `key` on the fixed (or overridden) scale. */
export function colorExpression(def: MetricDef, key: string, palette: Palette, scale: Scale = def): ExpressionSpecification {
  const stops = rampStops(def, palette)
  const n = stops.length - 1
  const lo = def.log ? Math.log(Math.max(scale.min, EPS)) : scale.min
  const hi = def.log ? Math.log(Math.max(scale.max, EPS)) : scale.max
  const input = def.log
    ? ['ln', ['max', ['to-number', ['get', key]], EPS]]
    : ['to-number', ['get', key]]
  const out: unknown[] = ['interpolate', ['linear'], input]
  stops.forEach((c, i) => out.push(lo + ((hi - lo) * i) / n, c))
  return out as unknown as ExpressionSpecification
}
