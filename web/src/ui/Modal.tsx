import { useEffect, useRef, type ReactNode } from 'react'
import { useT } from '../i18n'
import { IconClose } from './icons'

interface Props {
  title: string
  onClose: () => void
  children: ReactNode
  wide?: boolean
}

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea,[tabindex]:not([tabindex="-1"])'

/** Accessible dialog: Esc and backdrop close it, focus stays inside while it is open and returns afterwards. */
export function Modal({ title, onClose, children, wide }: Props) {
  const t = useT()
  const box = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  })

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    box.current?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        closeRef.current()
      } else if (e.key === 'Tab' && box.current) {
        const items = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)]
        if (!items.length) return
        const first = items[0]!
        const last = items[items.length - 1]!
        if (e.shiftKey && (document.activeElement === first || document.activeElement === box.current)) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault()
          first.focus()
        }
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      prev?.focus?.()
    }
  }, [])

  return (
    <div className="hm-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} tabIndex={-1} className={`hm-modal${wide ? ' hm-modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <header className="hm-modal-head">
          <h2>{title}</h2>
          <button type="button" className="hm-icon-btn" onClick={onClose} aria-label={t('common.close')}>
            <IconClose />
          </button>
        </header>
        <div className="hm-modal-body">{children}</div>
      </div>
    </div>
  )
}
