/**
 * Client-side DSH `UserText` integration + host-capability probe for native
 * embedded Conversation rendering inside the AskDialog.
 */
import type { Context } from '../context-types.ts'
import { slotsServiceOf } from './slots.ts'
import {
  matchSidebarqaQuotePrefix,
  SIDEBARQA_QUOTE_RULE_ID,
} from './user-text-quote.ts'
import css from './user-text-bridge.module.css'

/** DSH keyed slot rendering custom business nodes inside user message bubbles. */
export const USER_TEXT_NODE_SLOT = 'conversation.user.text.node'

const QUOTE_RULE_ORDER = 50

export interface SidebarqaQuoteNodeData {
  readonly quote?: unknown
  readonly label?: unknown
}

export interface SidebarqaQuoteSlotProps {
  readonly node: {
    readonly id: string
    readonly start: number
    readonly end: number
    readonly data?: SidebarqaQuoteNodeData
  }
}

/**
 * Inline keyed renderer for stripped sidebar-qa follow-up quote blocks inside
 * native DSH `UserMessageBubble` surfaces. Renders nothing for empty quotes so
 * only the user's actual question remains visible.
 */
export function SidebarqaUserTextQuoteNode({ node }: SidebarqaQuoteSlotProps) {
  const quote = typeof node?.data?.quote === 'string' ? node.data.quote : ''
  const label = typeof node?.data?.label === 'string' && node.data.label !== ''
    ? node.data.label
    : undefined
  if (quote.trim() === '') return null

  return (
    <span className={css.quoteBlock}>
      {label !== undefined && <span className={css.quoteLabel}>{label}</span>}
      <span className={css.quoteText}>{quote}</span>
    </span>
  )
}

/**
 * Check whether the host DSH runtime provides all services required to retain a
 * secondary session and mount DSH's native embedded Conversation UI cleanly.
 */
export function canEmbedNativeConversation(ctx: Context): boolean {
  if (slotsServiceOf(ctx) === undefined) return false
  const sessions = ctx.get('sessions') ?? ctx.sessions
  if (
    sessions === undefined
    || typeof sessions.retain !== 'function'
    || typeof sessions.binding !== 'function'
  ) {
    return false
  }
  const uiConversation = ctx.get('uiConversation')
  if (typeof uiConversation?.userText?.register !== 'function') return false
  const conversation = ctx.get('conversation')
  if (typeof conversation?.input?.for !== 'function') return false
  return true
}

/**
 * Register both halves of the `dsh-sidebar-qa:quote` user-text rule:
 * 1) the `uiConversation.userText` forward matcher stripping machine context
 * 2) the keyed `conversation.user.text.node` renderer displaying clean quotes
 */
export function installUserTextQuote(ctx: Context): void {
  let ruleInstalled = false
  let nodeInstalled = false

  const installIfPossible = (): void => {
    if (!ruleInstalled) {
      const userText = ctx.get('uiConversation')?.userText
      if (typeof userText?.register === 'function') {
        ruleInstalled = true
        ctx.effect(() => userText.register({
          id: SIDEBARQA_QUOTE_RULE_ID,
          order: QUOTE_RULE_ORDER,
          match(text, from) {
            if (from > 0) return undefined
            const matched = matchSidebarqaQuotePrefix(text)
            if (matched === null) return undefined
            return {
              id: SIDEBARQA_QUOTE_RULE_ID,
              start: 0,
              end: matched.end,
              data: {
                quote: matched.quote,
                ...(matched.label !== undefined ? { label: matched.label } : {}),
              },
            }
          },
        }), 'dsh-sidebar-qa: user-text quote rule')
      }
    }

    if (!nodeInstalled) {
      const slots = slotsServiceOf(ctx)
      if (slots !== undefined) {
        nodeInstalled = true
        ctx.effect(() => slots.inject(USER_TEXT_NODE_SLOT, () => slots.register({
          name: USER_TEXT_NODE_SLOT,
          key: SIDEBARQA_QUOTE_RULE_ID,
        }, SidebarqaUserTextQuoteNode)), 'dsh-sidebar-qa: user-text quote node')
      }
    }
  }

  ctx.effect(() => {
    const off = ctx.on('internal/service', () => { installIfPossible() })
    installIfPossible()
    return off
  }, 'dsh-sidebar-qa: user-text quote watch')
}
