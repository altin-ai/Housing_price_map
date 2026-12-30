import type { ReactElement } from 'react'
import type { PlaceKind } from './types'

export type IconName = PlaceKind | 'recent' | 'search' | 'clear'

const PATHS: Record<IconName, ReactElement> = {
  country: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M2 8h12M8 2c2.2 2.2 2.2 9.8 0 12M8 2c-2.2 2.2-2.2 9.8 0 12" />
    </>
  ),
  region: <path d="M3.5 14.5V2M3.5 3h8.5l-2 2.7L12 8.5H3.5" />,
  city: <path d="M2 14V6.5h5V14M7 14V2.5h7V14M1 14h14M4 9h1M4 11.5h1M9.2 5h1.2M11.8 5H13M9.2 8h1.2M11.8 8H13M9.2 11h1.2M11.8 11H13" />,
  neighbourhood: (
    <>
      <rect x="2" y="2" width="5" height="5" rx="1" />
      <rect x="9" y="2" width="5" height="5" rx="1" />
      <rect x="2" y="9" width="5" height="5" rx="1" />
      <rect x="9" y="9" width="5" height="5" rx="1" />
    </>
  ),
  postcode: (
    <>
      <rect x="1.5" y="3.5" width="13" height="9" rx="1.5" />
      <path d="M2 4.5l6 4.5 6-4.5" />
    </>
  ),
  street: <path d="M5.5 14.5L7 1.5M10.5 14.5L9 1.5M8 3.5V5M8 7.2v1.6M8 11v1.6" />,
  address: <path d="M1.8 8L8 2.4 14.2 8M3.6 6.8v7h8.8v-7M6.6 13.8V10h2.8v3.8" />,
  poi: (
    <>
      <path d="M8 14.6s4.6-4.3 4.6-7.8a4.6 4.6 0 0 0-9.2 0c0 3.5 4.6 7.8 4.6 7.8z" />
      <circle cx="8" cy="6.8" r="1.6" />
    </>
  ),
  here: (
    <>
      <circle cx="8" cy="8" r="3.2" />
      <path d="M8 1v3M8 12v3M1 8h3M12 8h3" />
    </>
  ),
  recent: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.5V8l2.5 1.5" />
    </>
  ),
  search: (
    <>
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.4 10.4L14 14" />
    </>
  ),
  clear: <path d="M3.8 3.8l8.4 8.4M12.2 3.8l-8.4 8.4" />,
}

/** 16 px line icons that follow the text colour; always decorative (the row text says what it is). */
export function Icon({ name }: { name: IconName }) {
  return (
    <svg
      className="hm-search-svg"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  )
}
