import { create } from 'zustand'
import { useCallback } from 'react'
import { en } from './en'

export type Key = keyof typeof en
type Dict = Partial<Record<Key, string>>

export const LANGUAGES: readonly { code: string; name: string }[] = [
  { code: 'en', name: 'English' },
  { code: 'fr', name: 'Français' },
  { code: 'es', name: 'Español' },
  { code: 'de', name: 'Deutsch' },
  { code: 'pt', name: 'Português' },
  { code: 'it', name: 'Italiano' },
]

export const SUPPORTED_LANGS: readonly string[] = LANGUAGES.map((l) => l.code)

const loaders: Record<string, () => Promise<{ default: Dict }>> = {
  fr: () => import('./fr'),
  es: () => import('./es'),
  de: () => import('./de'),
  pt: () => import('./pt'),
  it: () => import('./it'),
}

interface I18nState {
  lang: string
  dict: Dict
}

export const useI18n = create<I18nState>(() => ({ lang: 'en', dict: {} }))

let requested = ''

/** Switch the UI language (loads the dictionary on demand; English is always the fallback). */
export async function setLanguage(code: string): Promise<void> {
  const lang = SUPPORTED_LANGS.includes(code) ? code : 'en'
  requested = lang
  let dict: Dict = {}
  const load = loaders[lang]
  if (load) {
    try {
      dict = (await load()).default
    } catch {
      dict = {}
    }
  }
  if (requested !== lang) return
  useI18n.setState({ lang, dict })
  document.documentElement.lang = lang
}

const interpolate = (s: string, params?: Record<string, string | number>): string =>
  params ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m)) : s

export function translate(dict: Dict, key: Key, params?: Record<string, string | number>): string {
  return interpolate(dict[key] ?? (en as Record<string, string>)[key] ?? key, params)
}

export type TFn = (key: Key, params?: Record<string, string | number>) => string

/** Translation function bound to the current language (re-renders the component when it changes). */
export function useT(): TFn {
  const dict = useI18n((s) => s.dict)
  return useCallback((key, params) => translate(dict, key, params), [dict])
}

/** Non-hook access for code outside React. */
export const t: TFn = (key, params) => translate(useI18n.getState().dict, key, params)

/**
 * A dataset's name in the UI language. A language without a translation for it (English included) shows the name the
 * manifest gives, so a renamed dataset is never masked by a stale string here.
 */
export function datasetName(tr: TFn, d: { id: string; name: string }): string {
  const key = `dataset.${d.id}`
  if (!(key in en)) return d.name
  const text = tr(key as Key)
  return text === (en as Record<string, string>)[key] ? d.name : text
}
