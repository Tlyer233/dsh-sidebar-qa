/**
 * Registration half of the conversation header's 「提问」 trigger tab
 * (`conversation.session.header.utilities` slot).
 *
 * Kept free of React/CSS imports so Vitest in `node` environment can test it
 * directly, matching `selection-slot.ts` and `settings-slot.ts`.
 */
import type { Context } from '../context-types.ts'
import { slotsServiceOf } from './slots.ts'

/** DSH per-session header utilities slot present on every active conversation. */
export const HEADER_UTILITIES_SLOT = 'conversation.session.header.utilities'

/** Entry id in the header utilities slot. */
export const HEADER_ASK_ID = 'dsh-sidebar-qa:header-ask'

/** Lead utility controls so fallback layout stays beside view controls. */
export const HEADER_ASK_ORDER = -100

/**
 * Contribute the 「提问」 tab/button component for each mounted session header.
 * @param ctx - client plugin context.
 * @param opts - localized label thunk and React component.
 */
export function installHeaderAskTab(
  ctx: Context,
  opts: { label: () => string; component: unknown },
): void {
  let installed = false

  const installIfPossible = (): void => {
    if (installed) return
    const slots = slotsServiceOf(ctx)
    if (slots === undefined) return
    installed = true
    ctx.effect(() => slots.inject(HEADER_UTILITIES_SLOT, () => slots.register({
      name: HEADER_UTILITIES_SLOT,
      id: HEADER_ASK_ID,
      order: HEADER_ASK_ORDER,
      label: opts.label,
    }, opts.component)), 'dsh-sidebar-qa: header ask tab')
  }

  ctx.effect(() => {
    const off = ctx.on('internal/service', () => { installIfPossible() })
    installIfPossible()
    return off
  }, 'dsh-sidebar-qa: header ask slot watch')
}
