/**
 * Floating Q&A dialog rendered in DSH's frame-wide `shell.overlay` layer.
 *
 * Replaces the old right-sidebar drawer tabs (`追问` / `追问记录`) with a
 * floating dialog centered over the current conversation page. Reuses `AskPanel`
 * (and `HistoryPanel` behind an in-dialog toggle) wrapped in `PanelBoundary` via
 * `containPanel`.
 */
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type MouseEvent,
  type ReactNode,
} from 'react'
import type { Context } from '../context-types.ts'
import { AskPanel } from './AskPanel.tsx'
import { HistoryPanel } from './HistoryPanel.tsx'
import { resolveCurrentSessionId } from './current-session.ts'
import { iconOf } from './host-primitives.ts'
import { t } from './locales.ts'
import { containPanel } from './panel-boundary.tsx'
import { Glyph } from './primitives.ts'
import { showSessionFirst } from './show-session.ts'
import type { SidebarqaStore } from './store.ts'
import { useLocaleRevision } from './use-locale.ts'
import css from './ask-dialog.module.css'

const QuestionGlyph = iconOf('IconQuestionOutline', 16)
const CloseGlyph = iconOf('IconCloseOutline', 16)
const HistoryGlyph = iconOf('IconQueueOutline', 14)

export interface AskOverlaySlotProps {
  readonly useDocumentPortal?: () => ComponentType<{ readonly children?: ReactNode }>
}

type DialogMode = 'ask' | 'history'

/** Resolve a readable conversation title for the dialog header chip. */
function sessionTitleOf(ctx: Context, sessionId: string): string {
  const summary = ctx.sessions.list.getSnapshot().byId[sessionId]
  const title = summary?.displayTitle ?? summary?.title
  return title !== undefined && title !== '' ? title : sessionId
}

/** Whether any inner popover/dropdown is currently expanded inside the card. */
function hasExpandedPopup(card: HTMLElement | null): boolean {
  if (card === null) return false
  return card.querySelector('[aria-expanded="true"]') !== null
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
    const [mode, setMode] = useState<DialogMode>('ask')

    // Every fresh open (e.g. clicking 提问 in header or selection popover) starts on the Q&A view.
    useEffect(() => {
      if (open) setMode('ask')
    }, [open, revision])

    // Auto-close if the user navigates to another main conversation in the left sidebar.
    useEffect(() => {
      const prev = prevActiveMainRef.current
      prevActiveMainRef.current = activeMain
      if (!open || sessionId === null) return
      if (prev !== null && activeMain !== null && activeMain !== prev && activeMain !== sessionId) {
        store.closeAskDialog()
      }
    }, [activeMain, open, sessionId])

    // Close on Escape when no inner dropdown menu handled it first.
    useEffect(() => {
      if (!open) return
      const onKeyDown = (event: KeyboardEvent): void => {
        if (event.key !== 'Escape') return
        if (event.defaultPrevented || hasExpandedPopup(cardRef.current)) return
        event.preventDefault()
        event.stopPropagation()
        store.closeAskDialog()
      }
      window.addEventListener('keydown', onKeyDown)
      return () => { window.removeEventListener('keydown', onKeyDown) }
    }, [open])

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
      setMode('ask')
    }

    const body = mode === 'ask'
      ? containPanel(sessionId, AskPanel, {
          ctx,
          scope: { sessionId },
          tab: { id: 'dsh-sidebar-qa:dialog' },
          visible: true,
          store,
          requestedChildId: childSessionId,
          dialogRevision: revision,
        })
      : containPanel(`${sessionId}:history`, HistoryPanel, {
          ctx,
          scope: { sessionId },
          tab: { id: 'dsh-sidebar-qa:history' },
          visible: true,
          store,
          onSelectSession: handleSelectHistorySession,
        })

    const onBackdropMouseDown = (event: MouseEvent<HTMLDivElement>): void => {
      if (event.target === event.currentTarget) {
        store.closeAskDialog()
      }
    }

    const overlay = (
      <div
        className={css.backdrop}
        role="presentation"
        onMouseDown={onBackdropMouseDown}
      >
        <div
          ref={cardRef}
          className={css.card}
          role="dialog"
          aria-modal="true"
          aria-label={dialogLabel}
        >
          <div className={css.header}>
            <div className={css.headerTitle}>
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
              <button
                type="button"
                className={mode === 'history' ? `${css.modeBtn} ${css.modeBtnActive}` : css.modeBtn}
                onClick={() => { setMode(prev => (prev === 'ask' ? 'history' : 'ask')) }}
              >
                <Glyph icon={HistoryGlyph} className={css.modeIcon} />
                <span>{mode === 'history' ? t('dialogBackToAsk') : t('dialogHistory')}</span>
              </button>
              <button
                type="button"
                className={css.closeBtn}
                aria-label={t('dialogClose')}
                title={t('dialogClose')}
                onClick={() => { store.closeAskDialog() }}
              >
                {CloseGlyph !== undefined ? <Glyph icon={CloseGlyph} /> : <span aria-hidden="true">×</span>}
              </button>
            </div>
          </div>
          <div className={css.body}>
            {body}
          </div>
        </div>
      </div>
    )

    return Portal !== undefined ? <Portal>{overlay}</Portal> : overlay
  }
}
