const DEFAULT_SITE_URL = 'https://altin-ai.github.io/Housing_price_map/'

/**
 * The address search engines should list, ending in "/". Copies on other hosts keep pointing here, so that they
 * count as one site instead of competing with each other. Set SITE_URL to change it.
 */
export function siteUrl(): string {
  const url = process.env.SITE_URL?.trim() || DEFAULT_SITE_URL
  return url.endsWith('/') ? url : `${url}/`
}
