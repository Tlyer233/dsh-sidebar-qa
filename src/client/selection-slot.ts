/**
 * Selection-action registration seam: injects the plugin's 「提问」 button into
 * DSH's native `conversation.chat.selection-actions` child slot inside the
 * 「引用文本」 floating pill (`@deepseek-ai/dsh-message-quotes`).
 *
 * Split out of `SelectionAskAction.tsx` for the same reason `settings-slot.ts`
 * is split from `settings-section.tsx`: keeping CSS module imports out of this
 * module lets `tests/selection-slot.spec.ts` exercise it under vitest's `node`
 * environment.
 */
import type { Context } from '../context-types.ts'
import type { PendingQuote } from './store.ts'
import { slotsServiceOf } from './slots.ts'

/** DSH list slot inside the native 「引用文本」 selection pill (`scope: 'session'`). */
export const SELECTION_ACTIONS_SLOT = 'conversation.chat.selection-actions'

/** Unique cell key for this plugin's 「提问」 entry in the selection pill. */
export const SELECTION_ACTION_ID = 'dsh-sidebar-qa:ask'

/** Position after 「引用文本」 inside the selection pill. */
export const SELECTION_ACTION_ORDER = 100

/** Owner + standard session props received by `conversation.chat.selection-actions` entries. */
export interface SelectionActionSlotProps {
  /** Extract the current valid selection text, or null when the DOM selection moved or cleared. */
  readonly readText: () => string | null
  /** Clear the active browser selection after an action consumes it. */
  readonly clearSelection: () => void
  /** Dismiss the floating text-interaction surface. */
  readonly dismiss: () => void
  /** Session owning the text-interaction area (standard `scope: 'session'` prop). */
  readonly sessionId?: string
}

/** Derive the quoted_context role from a chat-flow node's kind attribute. */
export function roleOfKind(kind: string): 'user' | 'assistant' {
  const normalized = kind.toLowerCase()
  return normalized.includes('user') || normalized.includes('steering') ? 'user' : 'assistant'
}

/** Resolve the closest chat-anchor element owning a DOM node (text nodes → parent). */
function chatAnchorOf(node: Node | null | undefined): HTMLElement | null {
  if (node == null) return null
  const candidate = typeof (node as Partial<Element>).closest === 'function'
    ? (node as Element)
    : node.parentElement
  if (candidate === null || typeof candidate.closest !== 'function') return null
  return candidate.closest<HTMLElement>('[data-chat-anchor-key]')
}

/**
 * Best-effort extraction of `messageId` and `role` from the active DOM selection
 * before `clearSelection()` wipes it. Omits fields cleanly when unavailable.
 */
export function quoteMetaFromSelection(
  selection: Selection | null | undefined,
): Pick<PendingQuote, 'messageId' | 'role'> {
  if (selection == null || selection.isCollapsed || selection.rangeCount === 0) return {}
  const range = selection.getRangeAt(0)
  const startAnchor = chatAnchorOf(range.startContainer)
  const endAnchor = chatAnchorOf(range.endContainer)
  if (startAnchor === null || startAnchor !== endAnchor) return {}
  const kind = startAnchor.dataset?.chatFlowKind ?? ''
  const anchorKey = startAnchor.dataset?.chatAnchorKey
  return {
    role: roleOfKind(kind),
    ...(anchorKey !== undefined && anchorKey !== '' ? { messageId: anchorKey } : {}),
  }
}

/**
 * Contribute the 「提问」 button into DSH's `conversation.chat.selection-actions`
 * slot as soon as the slot registry is available.
 *
 * Owned by this plugin's effect, so it unregisters cleanly with the fiber (HMR-safe).
 * @param ctx - the client plugin context.
 * @param opts - optional localized label thunk and the action button component.
 */
export function installSelectionAction(
  ctx: Context,
  opts: { label?: () => string; component: unknown },
): void {
  /** Set once contributed, so later service arrivals do not duplicate the registration. */
  let installed = false

  const installIfPossible = (): void => {
    if (installed) return
    const slots = slotsServiceOf(ctx)
    if (slots === undefined) return
    installed = true
    ctx.effect(() => slots.inject(SELECTION_ACTIONS_SLOT, () => slots.register({
      name: SELECTION_ACTIONS_SLOT,
      id: SELECTION_ACTION_ID,
      order: SELECTION_ACTION_ORDER,
      ...(opts.label !== undefined ? { label: opts.label } : {}),
    }, opts.component)), 'dsh-sidebar-qa: selection action')
  }

  ctx.effect(() => {
    const off = ctx.on('internal/service', () => { installIfPossible() })
    installIfPossible()
    return off
  }, 'dsh-sidebar-qa: selection action slot watch')
}
