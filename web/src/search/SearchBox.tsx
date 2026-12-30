import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react'
import './search.css'
import { createSearch, type Search, type SearchHandle, type SearchOptions, type SearchState } from './createSearch'
import { Icon, type IconName } from './icons'
import { highlightRanges } from './normalize'
import { addRecent, clearRecents, loadRecents } from './recents'
import { fmt, withLabels, type SearchLabels } from './strings'
import type { SearchContext, Suggestion } from './types'

export const MAX_QUERY_LENGTH = 120
const LOCATE_ZOOM = 13

export interface SearchBoxProps {
  /** Read at the start of every search: map centre ([lon, lat]), zoom, ISO2 country hint, UI language. */
  getContext: () => SearchContext
  /** The user picked a place (also called for "Use my location", with `kind: 'here'`). */
  onSelect: (s: Suggestion) => void
  placeholder?: string
  /** Translated strings; anything missing falls back to English (`searchStrings`). */
  labels?: Partial<SearchLabels>
  autoFocus?: boolean
  /** Share one engine between boxes, or inject a fake in tests. Default: `createSearch(searchOptions)`. */
  search?: Search
  searchOptions?: SearchOptions
  className?: string
  /** Gives access to the <input> (for a "/" shortcut that focuses the box, for example). */
  inputRef?: Ref<HTMLInputElement>
}

type Row =
  | { type: 'place'; key: string; s: Suggestion }
  | { type: 'dym'; key: 'dym'; text: string }
  | { type: 'here'; key: 'here' }
  | { type: 'online'; key: 'online' }
  | { type: 'clear'; key: 'clear' }

type GeoStatus = 'idle' | 'locating' | 'denied' | 'unavailable'
type OnlineStatus = 'idle' | 'pending' | 'done'

const canLocate = (): boolean => typeof navigator !== 'undefined' && 'geolocation' in navigator && !!navigator.geolocation
const coarsePointer = (): boolean => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches

function Highlight({ text, query }: { text: string; query: string }) {
  const ranges = query ? highlightRanges(text, query) : []
  if (!ranges.length) return <>{text}</>
  const out: ReactNode[] = []
  let at = 0
  ranges.forEach(([a, b], i) => {
    if (a > at) out.push(text.slice(at, a))
    out.push(
      <mark key={i} className="hm-search-hit">
        {text.slice(a, b)}
      </mark>,
    )
    at = b
  })
  if (at < text.length) out.push(text.slice(at))
  return <>{out}</>
}

function DidYouMean({ template, text }: { template: string; text: string }) {
  const at = template.indexOf('{text}')
  if (at < 0) return <>{fmt(template, { text })}</>
  return (
    <>
      {template.slice(0, at)}
      <strong>{text}</strong>
      {template.slice(at + '{text}'.length)}
    </>
  )
}

export function SearchBox({
  getContext,
  onSelect,
  placeholder,
  labels,
  autoFocus,
  search,
  searchOptions,
  className,
  inputRef,
}: SearchBoxProps) {
  const L = useMemo(() => withLabels(labels), [labels])
  const uid = useId()
  const listId = `${uid}-list`
  const optionId = (key: string) => `${uid}-opt-${key.replace(/[^\w-]/g, '_')}`

  // Options are read once: the engine is meant to live as long as the box.
  const engine = useMemo(() => search ?? createSearch(searchOptions), [search]) // eslint-disable-line react-hooks/exhaustive-deps
  const fallbackOn = searchOptions?.nominatim !== false

  const [value, setValue] = useState('')
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<SearchState | null>(null)
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const [recents, setRecents] = useState<Suggestion[]>(() => loadRecents())
  const [geo, setGeo] = useState<GeoStatus>('idle')
  const [online, setOnline] = useState<OnlineStatus>('idle')
  const [onlineList, setOnlineList] = useState<Suggestion[] | null>(null)

  const input = useRef<HTMLInputElement>(null)
  useImperativeHandle(inputRef, () => input.current as HTMLInputElement, [])
  const wrap = useRef<HTMLDivElement>(null)
  const handle = useRef<SearchHandle | null>(null)
  const seq = useRef(0)
  const composing = useRef(false)
  const alive = useRef(true)
  const fresh = useRef({ getContext, onSelect })
  useEffect(() => {
    fresh.current = { getContext, onSelect }
  })

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      handle.current?.cancel()
    }
  }, [])

  useEffect(() => {
    if (autoFocus) input.current?.focus()
  }, [autoFocus])

  const run = useCallback(
    (text: string) => {
      handle.current?.cancel()
      handle.current = null
      const id = ++seq.current
      setOnline('idle')
      setOnlineList(null)
      if (!text.trim()) return setState(null)
      handle.current = engine.search(text, fresh.current.getContext(), (st) => {
        if (id === seq.current && alive.current) setState(st)
      })
    },
    [engine],
  )

  const query = value.trim()
  const places = onlineList ?? state?.results ?? []
  const locating = canLocate()

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = []
    if (!query) {
      if (locating) out.push({ type: 'here', key: 'here' })
      for (const s of recents) out.push({ type: 'place', key: `r:${s.id}`, s })
      if (recents.length) out.push({ type: 'clear', key: 'clear' })
      return out
    }
    if (!onlineList && state?.didYouMean) out.push({ type: 'dym', key: 'dym', text: state.didYouMean })
    for (const s of places) out.push({ type: 'place', key: s.id, s })
    if (fallbackOn && !onlineList && state?.done && !places.length && online !== 'done') out.push({ type: 'online', key: 'online' })
    return out
  }, [query, locating, recents, onlineList, state, places, fallbackOn, online])

  const placeCount = rows.reduce((n, r) => n + (r.type === 'place' ? 1 : 0), 0)
  const pending = !!query && (state?.pending === true || state?.local === 'loading' || online === 'pending')

  let message: string | null = null
  if (geo === 'denied') message = L.locationDenied
  else if (geo === 'unavailable') message = L.locationUnavailable
  else if (query && !placeCount) {
    if (state?.local === 'loading') message = L.preparing
    else if (state?.done || onlineList) message = fmt(L.noResults, { query })
    else message = L.searching
  }
  const hint = query.length >= 3 && state?.photon === 'error' && state.done ? L.offlineHint : null

  const showPopup = open && (rows.length > 0 || !!message)
  const showList = showPopup && rows.length > 0
  const activeRow = showList ? rows.find((r) => r.key === activeKey) : undefined

  useEffect(() => {
    if (activeRow) document.getElementById(optionId(activeRow.key))?.scrollIntoView?.({ block: 'nearest' })
  }, [activeRow?.key]) // eslint-disable-line react-hooks/exhaustive-deps

  let status = ''
  if (geo === 'locating') status = L.locating
  else if (geo === 'denied') status = L.locationDenied
  else if (geo === 'unavailable') status = L.locationUnavailable
  else if (query && open) {
    if (state?.local === 'loading' && !placeCount) status = L.preparing
    else if (placeCount) status = placeCount === 1 ? L.resultsOne : fmt(L.resultsMany, { n: placeCount })
    else if (state?.done || onlineList) status = fmt(L.noResults, { query })
    else status = L.searching
  }

  const finish = (s: Suggestion) => {
    handle.current?.cancel()
    handle.current = null
    seq.current++
    if (s.kind !== 'here') setRecents(addRecent(s))
    setValue(s.kind === 'here' ? '' : s.label)
    setState(null)
    setOnline('idle')
    setOnlineList(null)
    setActiveKey(null)
    setOpen(false)
    if (coarsePointer()) input.current?.blur()
    fresh.current.onSelect(s)
  }

  const locate = () => {
    if (!canLocate()) return setGeo('unavailable')
    setGeo('locating')
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (!alive.current) return
        setGeo('idle')
        finish({
          id: 'here',
          label: L.myLocation,
          kind: 'here',
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          zoom: LOCATE_ZOOM,
          source: 'geolocation',
        })
      },
      (err) => {
        if (alive.current) setGeo(err.code === 1 ? 'denied' : 'unavailable')
      },
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 300_000 },
    )
  }

  const searchOnline = () => {
    if (!query || online === 'pending') return
    const id = seq.current
    setOnline('pending')
    engine.fallback(query, fresh.current.getContext()).then(
      (list) => {
        if (id !== seq.current || !alive.current) return
        setOnline('done')
        setOnlineList(list)
        setActiveKey(list[0]?.id ?? null)
      },
      () => {
        if (id !== seq.current || !alive.current) return
        setOnline('done')
        setOnlineList([])
      },
    )
  }

  const choose = (row: Row) => {
    switch (row.type) {
      case 'place':
        return finish(row.s)
      case 'dym':
        setValue(row.text)
        setActiveKey(null)
        return run(row.text)
      case 'here':
        return locate()
      case 'online':
        return searchOnline()
      case 'clear':
        clearRecents()
        setRecents([])
        setActiveKey(null)
        return input.current?.focus()
    }
  }

  const move = (delta: 1 | -1) => {
    if (!rows.length) return
    const at = rows.findIndex((r) => r.key === activeKey)
    const next = at < 0 ? (delta > 0 ? 0 : rows.length - 1) : (at + delta + rows.length) % rows.length
    setActiveKey(rows[next]!.key)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || composing.current || e.keyCode === 229) return
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        e.preventDefault()
        if (!showList) {
          setOpen(true)
          if (!state && query) run(value)
          return
        }
        return move(e.key === 'ArrowDown' ? 1 : -1)
      case 'Home':
      case 'End':
        if (showList && activeRow) {
          e.preventDefault()
          setActiveKey(rows[e.key === 'Home' ? 0 : rows.length - 1]!.key)
        }
        return
      case 'Enter': {
        if (!showList && !query) return
        e.preventDefault()
        if (activeRow) return choose(activeRow)
        const first = showList ? rows.find((r) => r.type === 'place') : undefined
        if (first) return choose(first)
        const fix = showList ? rows.find((r) => r.type === 'dym') : undefined
        if (fix) return choose(fix)
        if (query && fallbackOn && state?.done && !onlineList) searchOnline()
        return
      }
      case 'Escape':
        if (showPopup) {
          e.preventDefault()
          setOpen(false)
          setActiveKey(null)
        } else if (value) {
          e.preventDefault()
          setValue('')
          run('')
        }
        return
      case 'Tab':
        setOpen(false)
        setActiveKey(null)
    }
  }

  const onChange = (e: ChangeEvent<HTMLInputElement>) => {
    const next = e.target.value
    setValue(next)
    setOpen(true)
    setActiveKey(null)
    setGeo('idle')
    if (!(e.nativeEvent as InputEvent).isComposing && !composing.current) run(next)
  }

  const clear = () => {
    setValue('')
    setGeo('idle')
    setActiveKey(null)
    run('')
    setOpen(true)
    input.current?.focus()
  }

  const rootClass = className ? `hm-search ${className}` : 'hm-search'
  const emptyQuery = !query
  const recentStart = emptyQuery ? rows.findIndex((r) => r.type === 'place') : -1

  return (
    <div
      ref={wrap}
      className={rootClass}
      onBlur={(e) => {
        if (!wrap.current?.contains(e.relatedTarget as Node | null)) {
          setOpen(false)
          setActiveKey(null)
        }
      }}
    >
      <div className="hm-search-field">
        <span className="hm-search-lead" aria-hidden="true">
          <Icon name="search" />
        </span>
        <input
          ref={input}
          className="hm-search-input"
          type="text"
          role="combobox"
          name="hm-place-search"
          aria-label={L.inputLabel}
          aria-autocomplete="list"
          aria-haspopup="listbox"
          aria-expanded={showList}
          aria-controls={showList ? listId : undefined}
          aria-activedescendant={activeRow ? optionId(activeRow.key) : undefined}
          placeholder={placeholder ?? L.placeholder}
          value={value}
          maxLength={MAX_QUERY_LENGTH}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          enterKeyHint="search"
          inputMode="search"
          onChange={onChange}
          onKeyDown={onKeyDown}
          onCompositionStart={() => {
            composing.current = true
          }}
          onCompositionEnd={(e) => {
            composing.current = false
            run(e.currentTarget.value)
          }}
          onFocus={() => {
            setOpen(true)
            setRecents(loadRecents())
            void engine.warmup()
            if (query && !state) run(value)
          }}
        />
        <span className="hm-search-tail">
          {(pending || geo === 'locating') && <span className="hm-search-spinner" aria-hidden="true" />}
          {value && (
            <button
              type="button"
              className="hm-search-clear"
              aria-label={L.clear}
              title={L.clear}
              onMouseDown={(e) => e.preventDefault()}
              onClick={clear}
            >
              <Icon name="clear" />
            </button>
          )}
        </span>
      </div>

      {showPopup && (
        <div className="hm-search-popup" onMouseDown={(e) => e.preventDefault()}>
          {message && <div className="hm-search-msg">{message}</div>}
          {showList && (
            <ul id={listId} className="hm-search-list" role="listbox" aria-label={L.listLabel} aria-busy={pending}>
              {rows.map((row, i) => {
                const active = row.key === activeRow?.key
                const common = {
                  id: optionId(row.key),
                  role: 'option' as const,
                  'aria-selected': active,
                  className: `hm-search-option hm-search-row-${row.type}${active ? ' is-active' : ''}`,
                  onMouseMove: () => {
                    if (!active) setActiveKey(row.key)
                  },
                  onClick: () => choose(row),
                }
                let icon: IconName
                let body: ReactNode
                let kind: string | undefined
                switch (row.type) {
                  case 'place': {
                    const { s } = row
                    icon = emptyQuery ? 'recent' : s.kind
                    kind = L.kind[s.kind]
                    const detail = s.approximate ? [s.detail, L.approximate].filter(Boolean).join(' · ') : s.detail
                    body = (
                      <>
                        <span className="hm-search-label">
                          <Highlight text={s.label} query={emptyQuery ? '' : query} />
                        </span>
                        {detail && (
                          <span className="hm-search-detail">
                            <Highlight text={detail} query={emptyQuery ? '' : query} />
                          </span>
                        )}
                      </>
                    )
                    break
                  }
                  case 'dym':
                    icon = 'search'
                    body = (
                      <span className="hm-search-label">
                        <DidYouMean template={L.didYouMean} text={row.text} />
                      </span>
                    )
                    break
                  case 'here':
                    icon = 'here'
                    body = (
                      <span className="hm-search-label">{geo === 'locating' ? L.locating : L.useMyLocation}</span>
                    )
                    break
                  case 'online':
                    icon = 'search'
                    body = (
                      <span className="hm-search-label">
                        {online === 'pending' ? L.searchingOnline : fmt(L.searchAnyway, { query })}
                      </span>
                    )
                    break
                  case 'clear':
                    icon = 'clear'
                    body = <span className="hm-search-label">{L.clearRecent}</span>
                    break
                }
                return (
                  <Fragment key={row.key}>
                    {i === recentStart && (
                      <li role="presentation" className="hm-search-heading">
                        {L.recent}
                      </li>
                    )}
                    <li {...common}>
                      <span className="hm-search-icon" aria-hidden="true">
                        <Icon name={icon} />
                      </span>
                      <span className="hm-search-text">{body}</span>
                      {kind && <span className="hm-search-kind">{kind}</span>}
                    </li>
                  </Fragment>
                )
              })}
            </ul>
          )}
          {hint && <div className="hm-search-hint">{hint}</div>}
        </div>
      )}

      <div className="hm-search-sr" role="status" aria-live="polite" aria-atomic="true">
        {status}
      </div>
    </div>
  )
}

export default SearchBox
