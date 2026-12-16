/**
 * Native DSH Conversation embedding inside AskDialog (`variant: 'embedded'`)
 * with per-session direct steer (`mode: 'queue' -> 'steer'` when running) and
 * automatic post-turn retitle.
 */
import { useEffect, useState, type ComponentType, type ReactNode } from 'react'
import type { Context, SidebarqaSessionReference } from '../context-types.ts'
import { hasTurnEnded, lastEndSeedIndex } from './answer.ts'
import { t } from './locales.ts'
import { titleSideSessionOnce } from './orchestrate.ts'
import { CONVERSATION_CHILD_SLOT } from './overlay-slot.ts'
import type { SidebarqaStore } from './store.ts'
import { useLocaleRevision } from './use-locale.ts'
import { adaptSessionEvents } from './user-text-quote.ts'
import css from './embedded-conversation.module.css'

export interface NativeHostSlots {
  readonly SessionProvider: ComponentType<{ readonly session: unknown; readonly children?: ReactNode }>
  readonly renderSlot: (name: string, owner: Record<string, unknown>) => ReactNode
}

interface EmbeddedSessionSnapshot {
  readonly openState?: string
  readonly blank?: boolean
  readonly awaitingFirstTurn?: boolean
  readonly promptAttempted?: boolean
  readonly running?: boolean
}

interface EmbeddedConversationSnapshot {
  readonly activeTargets: ReadonlySet<string>
}

export interface EmbeddedConversationSlotProps {
  readonly sessionId?: string
  readonly useSession?: <T>(selector: (snap: EmbeddedSessionSnapshot) => T) => T
  readonly useSessions?: <T>(
    selector: (snap: { readonly byId: Readonly<Record<string, { readonly blank?: boolean } | undefined>> }) => T,
  ) => T
  readonly useConversation?: <T>(selector: (snap: EmbeddedConversationSnapshot) => T) => T
  readonly renderFactorySlot?: (
    name: string,
    props: Record<string, unknown>,
    options?: { slots?: Record<string, unknown>; fallback?: ReactNode },
  ) => ReactNode
  readonly openWorkspace?: () => void
}

interface SubmitLikeShell {
  submit: (
    mode?: 'queue' | 'steer',
    source?: 'click' | 'enter',
    allowEmpty?: boolean,
    ...rest: unknown[]
  ) => unknown
}

const NOOP = (): void => {}

function FixedChatConversationView(props: {
  readonly renderSlot?: (name: string, owner: { view?: string }) => ReactNode
}) {
  if (typeof props.renderSlot !== 'function') return null
  return <>{props.renderSlot('conversation.session', { view: 'chat' })}</>
}

const EMBEDDED_CONTENT_SLOTS = { views: FixedChatConversationView }

/**
 * Intercept `SessionInputShell.submit` for an embedded follow-up session so
 * pressing Enter or clicking Send while a turn is running immediately steers
 * instead of entering DSH's `排队消息` queue. Global DSH preferences are untouched.
 */
export function patchSubmitToDirectSteer(
  shell: SubmitLikeShell,
  isRunning: () => boolean,
): () => void {
  const original = shell.submit
  const wrapped: SubmitLikeShell['submit'] = function (
    this: unknown,
    mode,
    source,
    allowEmpty,
    ...rest
  ) {
    const nextMode = isRunning() && allowEmpty !== true && (mode === 'queue' || mode === undefined)
      ? 'steer'
      : mode
    const receiver = this !== undefined ? this : shell
    return original.call(receiver, nextMode, source, allowEmpty, ...rest)
  }
  shell.submit = wrapped
  return () => {
    if (shell.submit === wrapped) shell.submit = original
  }
}

/**
 * Child slot body rendered inside `<SessionProvider session={reference}>` by
 * `AskDialog`'s declared `dsh-sidebar-qa:conversation` seat. Mirrors DSH's
 * first-party `FixedChatConversationView` + `conversation.content` (`embedded`).
 */
export function EmbeddedConversationSlot({
  sessionId,
  useSession,
  useSessions,
  useConversation,
  renderFactorySlot,
  openWorkspace,
}: EmbeddedConversationSlotProps) {
  useLocaleRevision()
  const session = useSession?.(s => s)
  const conversation = useConversation?.(s => s)
  const summaryBlank = useSessions?.(s => (sessionId === undefined ? undefined : s.byId[sessionId]?.blank))

  if (typeof renderFactorySlot !== 'function') {
    return <div className={css.preparing}>{t('askPreparing')}</div>
  }

  const active = (conversation !== undefined && conversation.activeTargets.size > 0)
    || (session !== undefined && ((!session.blank && !session.awaitingFirstTurn) || session.running === true))
  const shellPhase = session === undefined || conversation === undefined
    ? 'blank'
    : active
      ? 'active'
      : session.promptAttempted === true
        ? 'engaging'
        : 'blank'
  const openState = session?.openState
  const settling = sessionId !== undefined
    && shellPhase === 'blank'
    && openState === 'loading'
    && summaryBlank !== true
  const hero = sessionId === undefined
    || (shellPhase === 'blank' && (openState === 'open' || summaryBlank === true))
  const phase = settling ? 'settling' : hero ? 'hero' : 'active'

  return (
    <div className={css.embeddedHost} data-phase={phase}>
      {renderFactorySlot('conversation.content', {
        variant: 'embedded',
        phase,
        hero,
        onWorkspaceSelected: openWorkspace ?? NOOP,
      }, {
        slots: EMBEDDED_CONTENT_SLOTS,
      })}
    </div>
  )
}

export interface RetainedConversationProps {
  readonly ctx: Context
  readonly store: SidebarqaStore
  readonly sessionId: string
  readonly parentSessionId: string
  readonly nativeHost: NativeHostSlots
  readonly strategyNote?: string | null
  readonly onDismissStrategyNote?: () => void
}

/**
 * Retains `sessionId` independently (`source: 'dshSidebarQa'`, `{ conversation: true }`),
 * hosts DSH's native embedded ChatView + InputBar inside the floating dialog,
 * switches busy submissions to direct steer, and retitles once on first `turn/end`.
 */
export function RetainedConversation({
  ctx,
  store,
  sessionId,
  parentSessionId,
  nativeHost,
  strategyNote,
  onDismissStrategyNote,
}: RetainedConversationProps) {
  useLocaleRevision()
  const [reference, setReference] = useState<SidebarqaSessionReference | null>(null)
  const [retainError, setRetainError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    const ac = new AbortController()
    const sessions = ctx.get('sessions') ?? ctx.sessions
    if (typeof sessions?.retain !== 'function') {
      setReference(null)
      return
    }

    let ref: SidebarqaSessionReference
    try {
      ref = sessions.retain(sessionId, {
        source: 'dshSidebarQa',
        facets: { conversation: true },
        signal: ac.signal,
      })
    } catch (error) {
      setRetainError(error instanceof Error ? error.message : String(error))
      return
    }
    setRetainError(null)

    const cleanups: Array<() => void> = []
    let patched = false

    const tryPatchSubmit = (): boolean => {
      if (patched || cancelled) return true
      try {
        const input = ctx.get('conversation')?.input
        if (typeof input?.for !== 'function') return false
        const shell = input.for(ref.binding.ctx) as SubmitLikeShell | undefined
        if (shell === undefined || typeof shell.submit !== 'function') return false
        patched = true
        cleanups.push(patchSubmitToDirectSteer(shell, () => ref.binding.session.getSnapshot().running))
        return true
      } catch {
        return false
      }
    }

    if (!tryPatchSubmit()) {
      void ref.ready.then(() => {
        if (!cancelled) tryPatchSubmit()
      }).catch(() => {})
    }

    const checkRetitle = (): void => {
      if (cancelled || store.isTitled(sessionId)) return
      const adapted = adaptSessionEvents(ref.binding.eventSource.getSnapshot().entries)
      const seedIdx = lastEndSeedIndex(adapted)
      const postSeed = seedIdx === -1 ? adapted : adapted.slice(seedIdx + 1)
      if (postSeed.length > 0 && hasTurnEnded(postSeed)) {
        void titleSideSessionOnce(ctx, store, {
          sideSessionId: sessionId,
          parentSessionId,
          events: postSeed,
        })
      }
    }

    cleanups.push(ref.binding.eventSource.subscribe(checkRetitle))
    checkRetitle()
    setReference(ref)

    return () => {
      cancelled = true
      setReference(prev => (prev === ref ? null : prev))
      for (const cleanup of cleanups.splice(0).reverse()) cleanup()
      ac.abort()
      ref.release()
    }
  }, [ctx, store, sessionId, parentSessionId])

  const { SessionProvider, renderSlot } = nativeHost

  return (
    <div className={css.retainedRoot}>
      {strategyNote !== undefined && strategyNote !== null && (
        <div className={css.strategyBanner} role="status">
          <span>{strategyNote}</span>
          {onDismissStrategyNote !== undefined && (
            <button
              type="button"
              className={css.strategyDismiss}
              onClick={onDismissStrategyNote}
              aria-label={t('dialogClose')}
            >
              ×
            </button>
          )}
        </div>
      )}
      {retainError !== null ? (
        <div className={css.errorBanner} role="alert">{t('errAskFailed', { detail: retainError })}</div>
      ) : reference === null || reference.sessionId !== sessionId ? (
        <div className={css.preparing}>{t('askPreparing')}</div>
      ) : (
        <SessionProvider session={reference}>
          {renderSlot(CONVERSATION_CHILD_SLOT, {})}
        </SessionProvider>
      )}
    </div>
  )
}
