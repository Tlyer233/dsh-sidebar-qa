/**
 * Compact, draggable, resizable floating Q&A window rendered in DSH's
 * frame-wide `shell.overlay` layer.
 *
 * Layout:
 * - Non-blocking floating card (`pointer-events: none` wrapper, `auto` card)
 *   so the user can still scroll/read/select text in the main conversation.
 * - Draggable compact titlebar with a left-sidebar toggle for 「追问记录」.
 * - Collapsible left history rail + main Q&A pane wrapped in `PanelBoundary`.
 * - 8 edge/corner resize handles with persisted size/position & sidebar state.
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Context } from '../context-types.ts'
import type { NativeHostSlots } from './EmbeddedConversation.tsx'
import { AskPanel } from './AskPanel.tsx'
import { HistoryPanel } from './HistoryPanel.tsx'
import { resolveCurrentSessionId } from './current-session.ts'
import {
  adjustRectForSidebar,
  clampDialogRect,
  defaultDialogRect,
  loadDialogFullscreen,
  loadDialogRect,
  loadDialogScale,
  loadHistorySidebarOpen,
  MAX_CONTENT_SCALE,
  MIN_CONTENT_SCALE,
  MIN_HEIGHT,
  minDialogWidth,
  moveDialogRect,
  resizeDialogRect,
  saveDialogFullscreen,
  saveDialogRect,
  saveDialogScale,
  saveHistorySidebarOpen,
  stepContentScale,
  type DialogRect,
  type ResizeDirection,
  type ViewportSize,
} from './dialog-geometry.ts'
import { iconOf } from './host-primitives.ts'
import { t } from './locales.ts'
import { containPanel } from './panel-boundary.tsx'
import { Glyph } from './primitives.ts'
import { showSessionFirst } from './show-session.ts'
import type { SidebarqaStore } from './store.ts'
import { useLocaleRevision } from './use-locale.ts'
import css from './ask-dialog.module.css'

const QuestionGlyph = iconOf('IconQuestionOutline', 14)
const HostSidebarGlyph = iconOf('IconPanelLeftOutline', 14)

export interface AskOverlaySlotProps {
  readonly useDocumentPortal?: () => ComponentType<{ readonly children?: ReactNode }>
  readonly SessionProvider?: ComponentType<{ readonly session: unknown; readonly children?: ReactNode }>
  readonly renderSlot?: (name: string, owner: Record<string, unknown>) => ReactNode
}

const RESIZE_HANDLES: readonly { dir: ResizeDirection; className: string }[] = [
  { dir: 'n', className: css.edgeN ?? '' },
  { dir: 's', className: css.edgeS ?? '' },
  { dir: 'e', className: css.edgeE ?? '' },
  { dir: 'w', className: css.edgeW ?? '' },
  { dir: 'nw', className: css.cornerNW ?? '' },
  { dir: 'ne', className: css.cornerNE ?? '' },
  { dir: 'sw', className: css.cornerSW ?? '' },
  { dir: 'se', className: css.cornerSE ?? '' },
]

function currentViewport(): ViewportSize {
  if (typeof window === 'undefined') return { width: 1280, height: 800 }
  return { width: window.innerWidth, height: window.innerHeight }
}

/** Resolve a readable conversation title for the dialog header chip. */
function sessionTitleOf(ctx: Context, sessionId: string): string {
  const summary = ctx.sessions.list.getSnapshot().byId[sessionId]
  const title = summary?.displayTitle ?? summary?.title
  return title !== undefined && title !== '' ? title : sessionId
}

/** Whether any inner popover/dropdown is currently expanded inside the card. */
function hasExpandedPopup(card: HTMLElement | null): boolean {
  if (card === null) return false
  return card.querySelector('[aria-expanded="true"], [role="listbox"], [role="menu"]') !== null
}

/** Whether a DSH modal/lightbox/dialog overlay is mounted outside our floating card. */
function hasForegroundOverlay(card: HTMLElement | null): boolean {
  if (typeof document === 'undefined') return false
  const dialogs = document.querySelectorAll('[role="dialog"], [role="alertdialog"]')
  for (const el of dialogs) {
    if (card !== null && (el === card || card.contains(el))) continue
    const box = el.getBoundingClientRect()
    if (box.width > 0 && box.height > 0) return true
  }
  return false
}

function SidebarToggleIcon(): ReactNode {
  if (HostSidebarGlyph !== undefined) return <Glyph icon={HostSidebarGlyph} />
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2" y="2.5" width="12" height="11" rx="2" stroke="currentColor" strokeWidth="1.35" />
      <path d="M6.2 2.5V13.5" stroke="currentColor" strokeWidth="1.35" />
    </svg>
  )
}

function CollapseChevronIcon(): ReactNode {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M9.5 4L5.5 8L9.5 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function ZoomOutIcon(): ReactNode {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.5 8H12.5" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
    </svg>
  )
}

function ZoomInIcon(): ReactNode {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M8 3.5V12.5M3.5 8H12.5" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
    </svg>
  )
}

function FullscreenIcon(): ReactNode {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M6 3.5H3.5V6M10 3.5H12.5V6M12.5 10V12.5H10M6 12.5H3.5V10"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function ExitFullscreenIcon(): ReactNode {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3.5 6H6V3.5M12.5 6H10V3.5M10 12.5V10H12.5M3.5 10H6V12.5"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function CloseIcon(): ReactNode {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M4 4L12 12M12 4L4 12"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
      />
    </svg>
  )
}

/**
 * Bind `ctx` and `store` to the `shell.overlay` floating dialog component.
 */
export function createAskDialog(ctx: Context, store: SidebarqaStore) {
  return function AskDialog(props: AskOverlaySlotProps) {
    useLocaleRevision()
    const snapshot = useSyncExternalStore(
      (cb: () => void) => store.subscribe(cb),
      () => store.getSnapshot(),
    )
    const sessionList = useSyncExternalStore(
      (cb: () => void) => ctx.sessions.list.subscribe(cb),
      () => ctx.sessions.list.getSnapshot(),
    )

    const { open, sessionId, childSessionId, revision } = snapshot.dialog
    const activeMain = resolveCurrentSessionId(sessionList) ?? null
    const prevActiveMainRef = useRef<string | null>(activeMain)
    const cardRef = useRef<HTMLDivElement | null>(null)

    const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => loadHistorySidebarOpen())
    const [rect, setRect] = useState<DialogRect>(() => loadDialogRect(currentViewport(), loadHistorySidebarOpen()))
    const [scale, setScale] = useState<number>(() => loadDialogScale())
    const [fullscreen, setFullscreen] = useState<boolean>(() => loadDialogFullscreen())
    const [interacting, setInteracting] = useState(false)
    const [activeChildId, setActiveChildId] = useState<string | null>(null)

    const rectRef = useRef(rect)
    rectRef.current = rect
    const sidebarOpenRef = useRef(sidebarOpen)
    sidebarOpenRef.current = sidebarOpen
    const fullscreenRef = useRef(fullscreen)
    fullscreenRef.current = fullscreen

    // Re-clamp persisted geometry cleanly on open and window resize.
    useEffect(() => {
      if (!open) return
      const clampNow = (): void => {
        setRect((prev) => {
          const next = clampDialogRect(prev, currentViewport(), minDialogWidth(sidebarOpenRef.current), MIN_HEIGHT)
          if (next.x === prev.x && next.y === prev.y && next.width === prev.width && next.height === prev.height) {
            return prev
          }
          saveDialogRect(next)
          return next
        })
      }
      clampNow()
      window.addEventListener('resize', clampNow)
      return () => { window.removeEventListener('resize', clampNow) }
    }, [open])

    // Auto-close if the user navigates to another main conversation in the left sidebar.
    useEffect(() => {
      const prev = prevActiveMainRef.current
      prevActiveMainRef.current = activeMain
      if (!open || sessionId === null) return
      if (prev !== null && activeMain !== null && activeMain !== prev && activeMain !== sessionId) {
        store.closeAskDialog()
      }
    }, [activeMain, open, sessionId])

    // Close on Escape when focus is inside the dialog (or no inner dropdown handled it).
    useEffect(() => {
      if (!open) return
      const onKeyDown = (event: KeyboardEvent): void => {
        if (event.key !== 'Escape') return
        if (event.defaultPrevented || hasExpandedPopup(cardRef.current) || hasForegroundOverlay(cardRef.current)) return
        const active = document.activeElement
        if (cardRef.current !== null && active !== null && active !== document.body && !cardRef.current.contains(active)) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        store.closeAskDialog()
      }
      window.addEventListener('keydown', onKeyDown)
      return () => { window.removeEventListener('keydown', onKeyDown) }
    }, [open])

    const toggleSidebar = useCallback((): void => {
      setSidebarOpen((prevOpen) => {
        const nextOpen = !prevOpen
        saveHistorySidebarOpen(nextOpen)
        setRect((prevRect) => {
          const nextRect = adjustRectForSidebar(prevRect, nextOpen, currentViewport())
          rectRef.current = nextRect
          saveDialogRect(nextRect)
          return nextRect
        })
        return nextOpen
      })
    }, [])

    const adjustScale = useCallback((deltaSteps: number): void => {
      setScale((prev) => {
        const next = stepContentScale(prev, deltaSteps)
        saveDialogScale(next)
        return next
      })
    }, [])

    const toggleFullscreen = useCallback((): void => {
      setFullscreen((prev) => {
        const next = !prev
        fullscreenRef.current = next
        saveDialogFullscreen(next)
        return next
      })
    }, [])

    const startPointerTrack = useCallback((
      onMoveDelta: (dx: number, dy: number, viewport: ViewportSize) => DialogRect,
      event: ReactPointerEvent<HTMLElement>,
    ): void => {
      if (event.button !== 0) return
      event.preventDefault()
      const target = event.currentTarget
      const pointerId = event.pointerId
      try {
        target.setPointerCapture?.(pointerId)
      } catch {
        // ignore if unsupported
      }
      const startX = event.clientX
      const startY = event.clientY
      setInteracting(true)
      let finished = false

      const onMove = (moveEvent: PointerEvent): void => {
        const next = onMoveDelta(moveEvent.clientX - startX, moveEvent.clientY - startY, currentViewport())
        rectRef.current = next
        setRect(next)
      }
      const onEnd = (): void => {
        if (finished) return
        finished = true
        setInteracting(false)
        saveDialogRect(rectRef.current)
        try {
          if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId)
        } catch {
          // ignore
        }
        document.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onEnd)
        window.removeEventListener('pointercancel', onEnd)
        target.removeEventListener('lostpointercapture', onEnd)
      }
      document.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onEnd)
      window.addEventListener('pointercancel', onEnd)
      target.addEventListener('lostpointercapture', onEnd)
    }, [])

    const onHeaderPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
      if (fullscreenRef.current) return
      const target = event.target as HTMLElement | null
      if (target?.closest('button, input, textarea, a, [data-no-drag="true"]') !== null) return
      const startRect = rectRef.current
      const minW = minDialogWidth(sidebarOpenRef.current)
      startPointerTrack((dx, dy, vp) => moveDialogRect(startRect, dx, dy, vp, minW, MIN_HEIGHT), event)
    }, [startPointerTrack])

    const onHeaderDoubleClick = useCallback((event: { target: EventTarget | null }): void => {
      const target = event.target as HTMLElement | null
      if (target?.closest('button, input, textarea, a, [data-no-drag="true"]') !== null) return
      if (fullscreenRef.current) {
        toggleFullscreen()
        return
      }
      const next = defaultDialogRect(currentViewport(), sidebarOpenRef.current)
      setRect(next)
      saveDialogRect(next)
    }, [toggleFullscreen])

    const onResizePointerDown = useCallback((dir: ResizeDirection, event: ReactPointerEvent<HTMLDivElement>): void => {
      if (fullscreenRef.current) return
      event.stopPropagation()
      const startRect = rectRef.current
      const minW = minDialogWidth(sidebarOpenRef.current)
      startPointerTrack((dx, dy, vp) => resizeDialogRect(startRect, dir, dx, dy, vp, minW, MIN_HEIGHT), event)
    }, [startPointerTrack])

    if (!open || sessionId === null) return null

    const Portal = typeof props.useDocumentPortal === 'function' ? props.useDocumentPortal() : undefined
    const sessionTitle = sessionTitleOf(ctx, sessionId)
    const dialogLabel = t('askTabTitle')

    const handleSelectHistorySession = (selectedId: string): void => {
      const parent = store.parentOf(selectedId)
      if (parent === undefined) {
        showSessionFirst(ctx, selectedId)
        store.openAskDialog(selectedId)
      } else {
        showSessionFirst(ctx, store.rootOf(selectedId))
        store.openAskDialog(parent, selectedId)
      }
    }

    const nativeHost: NativeHostSlots | undefined =
      typeof props.SessionProvider === 'function' && typeof props.renderSlot === 'function'
        ? { SessionProvider: props.SessionProvider, renderSlot: props.renderSlot }
        : undefined

    const askBody = containPanel(sessionId, AskPanel, {
      ctx,
      scope: { sessionId },
      tab: { id: 'dsh-sidebar-qa:dialog' },
      visible: true,
      store,
      requestedChildId: childSessionId,
      dialogRevision: revision,
      onActiveSessionChange: setActiveChildId,
      nativeHost,
    })

    const historyBody = sidebarOpen
      ? containPanel(`${sessionId}:history`, HistoryPanel, {
          ctx,
          scope: { sessionId },
          tab: { id: 'dsh-sidebar-qa:history' },
          visible: true,
          store,
          onSelectSession: handleSelectHistorySession,
          activeSessionId: activeChildId ?? sessionId,
          compact: true,
        })
      : null

    const cardStyle: CSSProperties | undefined = fullscreen
      ? undefined
      : {
          left: `${String(rect.x)}px`,
          top: `${String(rect.y)}px`,
          width: `${String(rect.width)}px`,
          height: `${String(rect.height)}px`,
        }

    const toggleLabel = sidebarOpen ? t('dialogCollapseHistory') : t('dialogExpandHistory')
    const scalePercent = Math.round(scale * 100)
    const zoomOutLabel = t('dialogZoomOut', { percent: scalePercent })
    const zoomInLabel = t('dialogZoomIn', { percent: scalePercent })
    const fullscreenLabel = fullscreen ? t('dialogExitFullscreen') : t('dialogFullscreen')
    const askPaneStyle: CSSProperties | undefined = scale !== 1 ? { zoom: scale } : undefined

    const overlay = (
      <div className={css.overlayLayer} role="presentation">
        <div
          ref={cardRef}
          className={css.card}
          style={cardStyle}
          tabIndex={-1}
          role="dialog"
          aria-modal="false"
          aria-label={dialogLabel}
          data-fullscreen={fullscreen ? 'true' : 'false'}
          data-interacting={interacting ? 'true' : 'false'}
        >
          {!fullscreen && RESIZE_HANDLES.map(handle => (
            <div
              key={handle.dir}
              className={handle.className}
              data-resize-dir={handle.dir}
              aria-hidden="true"
              onPointerDown={(event) => { onResizePointerDown(handle.dir, event) }}
            />
          ))}
          <div
            className={css.header}
            onPointerDown={onHeaderPointerDown}
            onDoubleClick={onHeaderDoubleClick}
          >
            <div className={css.headerTitle}>
              <Tooltip label={toggleLabel} side="bottom" delayMs={300}>
                <button
                  type="button"
                  data-no-drag="true"
                  className={sidebarOpen ? `${css.iconBtn} ${css.iconBtnActive}` : css.iconBtn}
                  aria-label={toggleLabel}
                  aria-expanded={sidebarOpen}
                  onClick={toggleSidebar}
                >
                  <SidebarToggleIcon />
                </button>
              </Tooltip>
              <Glyph icon={QuestionGlyph} className={css.headerIcon} />
              <span className={css.headerName}>{dialogLabel}</span>
              {sessionTitle !== '' && (
                <>
                  <span className={css.headerSep} aria-hidden="true">·</span>
                  <span className={css.headerSession} title={sessionTitle}>{sessionTitle}</span>
                </>
              )}
            </div>
            <div className={css.headerActions}>
              <Tooltip label={zoomOutLabel} side="bottom" delayMs={300}>
                <button
                  type="button"
                  data-no-drag="true"
                  className={css.iconBtn}
                  aria-label={zoomOutLabel}
                  disabled={scale <= MIN_CONTENT_SCALE}
                  onClick={() => { adjustScale(-1) }}
                >
                  <ZoomOutIcon />
                </button>
              </Tooltip>
              <Tooltip label={zoomInLabel} side="bottom" delayMs={300}>
                <button
                  type="button"
                  data-no-drag="true"
                  className={css.iconBtn}
                  aria-label={zoomInLabel}
                  disabled={scale >= MAX_CONTENT_SCALE}
                  onClick={() => { adjustScale(1) }}
                >
                  <ZoomInIcon />
                </button>
              </Tooltip>
              <Tooltip label={fullscreenLabel} side="bottom" delayMs={300}>
                <button
                  type="button"
                  data-no-drag="true"
                  className={fullscreen ? `${css.iconBtn} ${css.iconBtnActive}` : css.iconBtn}
                  aria-label={fullscreenLabel}
                  aria-pressed={fullscreen}
                  onClick={toggleFullscreen}
                >
                  {fullscreen ? <ExitFullscreenIcon /> : <FullscreenIcon />}
                </button>
              </Tooltip>
              <Tooltip label={t('dialogClose')} side="bottom" delayMs={300}>
                <button
                  type="button"
                  data-no-drag="true"
                  className={css.iconBtn}
                  aria-label={t('dialogClose')}
                  onClick={() => { store.closeAskDialog() }}
                >
                  <CloseIcon />
                </button>
              </Tooltip>
            </div>
          </div>
          <div className={css.bodySplit}>
            {sidebarOpen && (
              <aside className={css.historyRail} aria-label={t('dialogHistory')}>
                <div className={css.railHeader}>
                  <span className={css.railTitle}>{t('dialogHistory')}</span>
                  <button
                    type="button"
                    className={css.railCollapseBtn}
                    aria-label={t('dialogCollapseHistory')}
                    title={t('dialogCollapseHistory')}
                    onClick={toggleSidebar}
                  >
                    <CollapseChevronIcon />
                  </button>
                </div>
                <div className={css.railBody}>
                  {historyBody}
                </div>
              </aside>
            )}
            <div className={css.askPane} style={askPaneStyle}>
              {askBody}
            </div>
          </div>
          {!fullscreen && <div className={css.resizeGrip} aria-hidden="true" />}
        </div>
      </div>
    )

    return Portal !== undefined ? <Portal>{overlay}</Portal> : overlay
  }
}
