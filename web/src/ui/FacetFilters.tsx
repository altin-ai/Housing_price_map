import { useT } from '../i18n'
import { FACETABLE } from '../lib/metrics'
import { typeSupport } from '../lib/keys'
import { useStore } from '../state/store'
import { useSupportedFacets } from './hooks'

const TYPES = ['', 'A', 'H', 'D', 'S', 'T'] as const
const BEDS = [null, 0, 1, 2, 3, 4, 5] as const

export function FacetFilters() {
  const t = useT()
  const type = useStore((s) => s.type)
  const beds = useStore((s) => s.beds)
  const metric = useStore((s) => s.metric)
  const setType = useStore((s) => s.setType)
  const setBeds = useStore((s) => s.setBeds)
  const supported = useSupportedFacets()
  const applies = FACETABLE.has(metric)

  return (
    <div className={applies ? '' : 'hm-muted'}>
      <div className="hm-field-label" id="hm-type-l">{t('filters.type')}</div>
      <div className="hm-chips" role="group" aria-labelledby="hm-type-l">
        {TYPES.map((code) => {
          const sup = code === '' ? 'exact' : typeSupport(supported.types, code)
          return (
            <button
              key={code || 'any'}
              type="button"
              className={`hm-chip${type === code ? ' is-on' : ''}${sup === 'approx' ? ' is-approx' : ''}`}
              aria-pressed={type === code}
              disabled={sup === 'none' && type !== code}
              title={sup === 'approx' ? t('type.approx') : sup === 'none' ? t('type.none') : undefined}
              onClick={() => setType(code)}
            >
              {t(`type.${code || 'any'}` as 'type.any')}
            </button>
          )
        })}
      </div>

      <div className="hm-field-label" id="hm-beds-l">{t('filters.beds')}</div>
      <div className="hm-chips" role="group" aria-labelledby="hm-beds-l">
        {BEDS.map((b) => {
          const sup = b === null || supported.beds.has(b)
          return (
            <button
              key={b ?? 'any'}
              type="button"
              className={`hm-chip hm-chip-sm${beds === b ? ' is-on' : ''}`}
              aria-pressed={beds === b}
              disabled={!sup && beds !== b}
              title={sup ? undefined : t('type.none')}
              onClick={() => setBeds(b)}
            >
              {t(`beds.${b ?? 'any'}` as 'beds.any')}
            </button>
          )
        })}
      </div>
      {!applies && <p className="hm-hint">{t('filters.notApplicable')}</p>}
    </div>
  )
}
