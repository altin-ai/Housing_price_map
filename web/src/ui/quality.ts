import type { Quality } from '../data/manifest'
import type { Key } from '../i18n'

/** Per-feature quality `q` (2 = modelled) wins over the dataset's overall quality. */
export const qualityKey = (quality: Quality, q: number | null): Key =>
  q === 2 ? 'quality.modeled' : (`quality.${quality}` as Key)
