/**
 * Header 「提问」 tab trigger aligned beside DSH's native view tabs (「对话」「轨迹」).
 *
 * Mounted inside `conversation.session.header.utilities` so each active session
 * owns its own lifecycle and receives its own `sessionId`. When the session
 * header displays the `[data-conversation-tabs]` strip (both in stock DSH and in
 * modified themes like `dsh-claude-style` that lift view tabs into the top row),
 * the button portals directly before `[data-conversation-tabs]` inside its `.tabs`
 * strip wrapper so it visually aligns as the leftmost underlined tab beside
 * 「对话」 and 「轨迹」 and participates in container width measurements.
 *
 * If `[data-conversation-tabs]` is absent (for instance when extra view tabs are
 * hidden and DSH collapses the tab strip), it gracefully renders inline inside
 * `.headerUtilities` instead.
 */
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { Context } from '../context-types.ts'
import { resolveCurrentSessionId } from './current-session.ts'
import { t } from './locales.ts'
import { useLocaleRevision } from './use-locale.ts'
import type { SidebarqaStore } from './store.ts'
import css from './header-ask-tab.module.css'

export interface HeaderAskSlotProps {
  readonly sessionId?: string
}

/**
 * Bind `ctx` and `store` to the component registered in
 * `conversation.session.header.utilities`.
 */
export function createHeaderAskTab(ctx: Context, store: SidebarqaStore) {
  return function HeaderAskTab(props: HeaderAskSlotProps) {
    useLocaleRevision()
    const snapshot = useSyncExternalStore(
      (cb: () => void) => store.subscribe(cb),
      () => store.getSnapshot(),
    )
    const sessionList = useSyncExternalStore(
      (cb: () => void) => ctx.sessions.list.subscribe(cb),
      () => ctx.sessions.list.getSnapshot(),
    )

    const effectiveSessionId = props.sessionId ?? resolveCurrentSessionId(sessionList) ?? ''
    const isOpen = effectiveSessionId !== ''
      && snapshot.dialog.open
      && snapshot.dialog.sessionId === effectiveSessionId

    const anchorRef = useRef<HTMLSpanElement | null>(null)
    const hostRef = useRef<HTMLSpanElement | null>(null)
    const [portalHost, setPortalHost] = useState<HTMLSpanElement | null>(null)

    useLayoutEffect(() => {
      const anchor = anchorRef.current
      if (anchor === null) return
      const header = anchor.closest('header')
      if (header === null) return

      const ensureHost = (): HTMLSpanElement => {
        if (hostRef.current === null) {
          const el = document.createElement('span')
          el.className = css.stripHost ?? ''
          el.setAttribute('data-dsh-sidebar-qa-tab-host', 'true')
          hostRef.current = el
        }
        return hostRef.current
      }

      const detachHost = (): void => {
        if (hostRef.current !== null && hostRef.current.parentNode !== null) {
          hostRef.current.parentNode.removeChild(hostRef.current)
        }
      }

      const sync = (): void => {
        const tabsList = header.querySelector<HTMLElement>('[data-conversation-tabs]')
        const strip = tabsList?.parentElement ?? null
        if (tabsList !== null && strip !== null) {
          const host = ensureHost()
          if (host.parentElement !== strip || host.nextElementSibling !== tabsList) {
            strip.insertBefore(host, tabsList)
          }
          setPortalHost(prev => (prev === host ? prev : host))
          return
        }
        detachHost()
        setPortalHost(prev => (prev === null ? prev : null))
      }

      sync()
      const observer = typeof MutationObserver === 'function'
        ? new MutationObserver(() => { sync() })
        : null
      observer?.observe(header, { childList: true, subtree: true })

      return () => {
        observer?.disconnect()
        detachHost()
        setPortalHost(null)
      }
    }, [effectiveSessionId])

    const label = t('askPopoverButton')
    const button = (
      <button
        type="button"
        className={portalHost !== null ? css.tabButton : css.fallbackButton}
        data-active={isOpen ? 'true' : 'false'}
        data-dsh-sidebar-qa-ask-tab=""
        aria-pressed={isOpen}
        aria-label={label}
        disabled={effectiveSessionId === ''}
        onClick={() => {
          if (effectiveSessionId !== '') store.toggleAskDialog(effectiveSessionId)
        }}
      >
        <span className={css.tabLabel}>{label}</span>
      </button>
    )

    return (
      <>
        <span ref={anchorRef} className={css.anchor} aria-hidden="true" />
        {portalHost !== null ? createPortal(button, portalHost) : button}
      </>
    )
  }
}
