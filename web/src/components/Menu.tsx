// A small drop-down menu (a "More" button or a row's "…" button). The list is placed with position: fixed beside its
// button, so a table that scrolls inside its own box does not cut it off. It follows its button when the page scrolls,
// and closes on a pick, a click outside or Escape.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

export interface MenuItem { label: string; onClick: () => void; disabled?: boolean; danger?: boolean; title?: string }

export function Menu({ label, text, items, className = 'btn small' }: {
  /** The button's accessible name (e.g. "More actions for Rate sheet Oct 2026"). */
  label: string
  /** What the button shows (e.g. "More ▾" or "⋯"). */
  text: ReactNode
  items: MenuItem[]
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState<{ top: number; right: number } | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)

  const place = () => {
    if (!btn.current) return
    const r = btn.current.getBoundingClientRect()
    const h = list.current?.offsetHeight ?? 0
    // Below the button, or above it when there is no room below.
    const top = r.bottom + 6 + h > window.innerHeight && r.top - 6 - h > 0 ? r.top - 6 - h : r.bottom + 6
    setAt({ top, right: Math.max(8, window.innerWidth - r.right) })
  }
  useLayoutEffect(() => { if (open) place() }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    const click = (e: MouseEvent) => {
      if (!list.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) close()
    }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { close(); btn.current?.focus() } }
    document.addEventListener('mousedown', click)
    document.addEventListener('keydown', key)
    // Scrolling or resizing moves the list with its button (it is placed with position: fixed).
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    // Focus the first item, so the menu works from the keyboard.
    list.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
    return () => {
      document.removeEventListener('mousedown', click)
      document.removeEventListener('keydown', key)
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open])

  function move(e: React.KeyboardEvent) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const all = [...(list.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
    const i = all.indexOf(document.activeElement as HTMLButtonElement)
    all[(i + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus()
  }

  return (
    <>
      <button ref={btn} type="button" className={className} aria-label={label} aria-haspopup="menu" aria-expanded={open}
        onClick={() => { setAt(null); setOpen((o) => !o) }}>{text}</button>
      {open && (
        <div ref={list} className="dropdown menu-pop" role="menu" aria-label={label} onKeyDown={move}
          style={{ position: 'fixed', top: at?.top ?? -9999, right: at?.right ?? 0, left: 'auto', visibility: at ? 'visible' : 'hidden' }}>
          {items.map((it) => (
            <button key={it.label} type="button" role="menuitem" disabled={it.disabled} title={it.title}
              className={it.danger ? 'danger' : undefined}
              onClick={() => { setOpen(false); it.onClick() }}>{it.label}</button>
          ))}
        </div>
      )}
    </>
  )
}
