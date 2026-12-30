import { analyticsConfigured } from '../lib/analytics'
import { datasetName, useT } from '../i18n'
import { useStore } from '../state/store'
import { Modal } from './Modal'
import { qualityKey } from './quality'

const REPO_URL = 'https://github.com/altin-ai/Housing_price_map'

const CREDITS: readonly { name: string; url: string; what: 'basemap' | 'search' | 'places' | 'fx' | 'tools' }[] = [
  { name: 'OpenFreeMap · © OpenMapTiles · © OpenStreetMap contributors (ODbL)', url: 'https://openfreemap.org/', what: 'basemap' },
  { name: 'Photon by komoot · Nominatim · © OpenStreetMap contributors (ODbL)', url: 'https://photon.komoot.io/', what: 'search' },
  { name: 'GeoNames (CC BY 4.0) · Natural Earth (public domain)', url: 'https://www.geonames.org/', what: 'places' },
  { name: 'Exchange rates: fawazahmed0/currency-api · open.er-api.com', url: 'https://github.com/fawazahmed0/exchange-api', what: 'fx' },
  { name: 'MapLibre GL JS · PMTiles · H3 · DuckDB · tippecanoe', url: 'https://maplibre.org/', what: 'tools' },
]

export function AboutDialog() {
  const t = useT()
  const open = useStore((s) => s.aboutOpen)
  const close = useStore((s) => s.setAboutOpen)
  const manifest = useStore((s) => s.manifest)
  if (!open) return null

  return (
    <Modal title={t('about.title')} onClose={() => close(false)} wide>
      <div className="hm-prose">
        <p>{t('about.intro')}</p>

        <h3>{t('about.how')}</h3>
        <ul>
          <li>{t('about.how.scale')}</li>
          <li>{t('about.how.faded')}</li>
          <li>{t('about.how.zoom')}</li>
          <li>{t('about.how.compare')}</li>
        </ul>

        <h3>{t('about.data')}</h3>
        <p>{t('about.data.intro')}</p>
        <div className="hm-compare-scroll">
          <table className="hm-table hm-sources">
            <thead>
              <tr>
                <th scope="col">{t('about.col.area')}</th>
                <th scope="col">{t('about.col.data')}</th>
                <th scope="col">{t('about.col.source')}</th>
              </tr>
            </thead>
            <tbody>
              {(manifest?.datasets ?? []).map((d) => (
                <tr key={d.id}>
                  <th scope="row">{datasetName(t, d)}</th>
                  <td>
                    {d.measure} · {d.period}
                    <br />
                    <span className={`hm-q hm-q-${d.quality}`}>{t(qualityKey(d.quality, null))}</span>
                    {d.notes && <small className="hm-block">{d.notes}</small>}
                  </td>
                  <td>
                    <a href={d.source.url} target="_blank" rel="noopener noreferrer">{d.source.name}</a>
                    <small className="hm-block">{d.source.license}</small>
                    <small className="hm-block">{d.source.attribution}</small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h3>{t('about.credits')}</h3>
        <ul>
          {CREDITS.map((c) => (
            <li key={c.url}><a href={c.url} target="_blank" rel="noopener noreferrer">{c.name}</a></li>
          ))}
        </ul>

        <h3>{t('about.privacy')}</h3>
        <p>{t('about.privacy.text')}</p>
        <p>{analyticsConfigured() ? t('about.privacy.analyticsOn') : t('about.privacy.analyticsOff')}</p>

        <h3>{t('about.disclaimer')}</h3>
        <p>{t('about.disclaimer.text')}</p>
        <p>
          <a href={REPO_URL} target="_blank" rel="noopener noreferrer">{t('about.source')}</a>
        </p>
      </div>
    </Modal>
  )
}
