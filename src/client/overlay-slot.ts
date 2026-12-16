/**
 * Registration half of the floating Q&A dialog (`shell.overlay` slot).
 *
 * Kept free of React/CSS module imports so Node-environment Vitest tests can
 * verify slot registration behavior directly, matching `selection-slot.ts` and
 * `settings-slot.ts`.
 */
import type { Context } from '../context-types.ts'
import { slotsServiceOf } from './slots.ts'

/** DSH slot carrying frame-wide overlays above every column. */
export const OVERLAY_SLOT = 'shell.overlay'

/** Stable overlay entry id for this plugin's floating Q&A dialog. */
export const OVERLAY_DIALOG_ID = 'dsh-sidebar-qa:dialog'

/** Layer ordering among `shell.overlay` siblings. */
export const OVERLAY_DIALOG_ORDER = 100

/**
 * Mount the floating Q&A dialog into DSH's `shell.overlay` slot once the slot
 * registry service is present.
 * @param ctx - client plugin context.
 * @param opts - React component rendered by the overlay slot.
 */
/** Child single-session slot declared by the floating overlay for native ChatView embedding. */
export const CONVERSATION_CHILD_SLOT = 'dsh-sidebar-qa:conversation'

export function installAskOverlay(
  ctx: Context,
  opts: { component: unknown; conversationSlot?: unknown },
): void {
  let installed = false

  const installIfPossible = (): void => {
    if (installed) return
    const slots = slotsServiceOf(ctx)
    if (slots === undefined) return
    installed = true
    ctx.effect(() => slots.inject(OVERLAY_SLOT, () => {
      const disposeOverlay = slots.register({
        name: OVERLAY_SLOT,
        id: OVERLAY_DIALOG_ID,
        order: OVERLAY_DIALOG_ORDER,
        ...(opts.conversationSlot !== undefined
          ? { children: { [CONVERSATION_CHILD_SLOT]: { kind: 'single', scope: 'session' } } }
          : {}),
      }, opts.component)
      if (opts.conversationSlot === undefined) return disposeOverlay
      const disposeChild = slots.inject(CONVERSATION_CHILD_SLOT, () => slots.register({
        name: CONVERSATION_CHILD_SLOT,
      }, opts.conversationSlot))
      return () => {
        disposeChild()
        disposeOverlay()
      }
    }), 'dsh-sidebar-qa: ask dialog overlay')
  }

  ctx.effect(() => {
    const off = ctx.on('internal/service', () => { installIfPossible() })
    installIfPossible()
    return off
  }, 'dsh-sidebar-qa: overlay slot watch')
}
