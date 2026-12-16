import { describe, expect, it } from 'vitest'
import type { Context, SidebarqaSlotsService } from '../src/context-types.ts'
import { buildFirstMessage } from '../src/client/injection.ts'
import {
  CONVERSATION_CHILD_SLOT,
  installAskOverlay,
  OVERLAY_DIALOG_ID,
  OVERLAY_SLOT,
} from '../src/client/overlay-slot.ts'
import {
  canEmbedNativeConversation,
  installUserTextQuote,
  SidebarqaUserTextQuoteNode,
  USER_TEXT_NODE_SLOT,
} from '../src/client/user-text-bridge.tsx'
import { SIDEBARQA_QUOTE_RULE_ID } from '../src/client/user-text-quote.ts'

function fakeSlots() {
  const seats: Array<{ name: string; options: Record<string, unknown>; component: unknown }> = []
  const disposed: string[] = []
  const injected: string[] = []
  const slots = {
    inject(name: string, contribute: () => () => void): () => void {
      injected.push(name)
      return contribute()
    },
    register(options: { name: string } & Record<string, unknown>, component: unknown): () => void {
      seats.push({ name: options.name, options, component })
      return () => { disposed.push(options.name) }
    },
  } as unknown as SidebarqaSlotsService
  return { seats, disposed, injected, slots }
}

function fakeCtx(services: Record<string, unknown> = {}) {
  const cleanups: Array<() => void> = []
  const serviceListeners: Array<() => void> = []
  const ctx = {
    get: (name: string) => services[name],
    sessions: services.sessions,
    effect: (fn: () => void | (() => void)) => {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    },
    on: (name: string, listener: () => void) => {
      if (name === 'internal/service') serviceListeners.push(listener)
      return () => {
        const at = serviceListeners.indexOf(listener)
        if (at >= 0) serviceListeners.splice(at, 1)
      }
    },
  } as unknown as Context
  return {
    ctx,
    provide(provided: Record<string, unknown>): void {
      Object.assign(services, provided)
      if ('sessions' in provided) (ctx as unknown as { sessions: unknown }).sessions = provided.sessions
    },
    serviceArrived(): void {
      for (const listener of [...serviceListeners]) listener()
    },
    dispose(): void {
      for (const cleanup of cleanups.splice(0).reverse()) cleanup()
    },
  }
}

describe('installAskOverlay with conversationSlot', () => {
  it('declares CONVERSATION_CHILD_SLOT on overlay registration and registers child when provided', () => {
    const native = fakeSlots()
    const h = fakeCtx({ slots: native.slots })
    const Overlay = () => null
    const ChildSlot = () => null

    installAskOverlay(h.ctx, { component: Overlay, conversationSlot: ChildSlot })

    expect(native.injected).toEqual([OVERLAY_SLOT, CONVERSATION_CHILD_SLOT])
    expect(native.seats).toHaveLength(2)
    expect(native.seats[0]?.name).toBe(OVERLAY_SLOT)
    expect(native.seats[0]?.options.id).toBe(OVERLAY_DIALOG_ID)
    expect(native.seats[0]?.options.children).toEqual({
      [CONVERSATION_CHILD_SLOT]: { kind: 'single', scope: 'session' },
    })
    expect(native.seats[1]?.name).toBe(CONVERSATION_CHILD_SLOT)
    expect(native.seats[1]?.component).toBe(ChildSlot)

    h.dispose()
    expect(native.disposed).toEqual([CONVERSATION_CHILD_SLOT, OVERLAY_SLOT])
  })
})

describe('canEmbedNativeConversation', () => {
  it('requires slots, sessions.retain/binding, uiConversation.userText, and conversation.input.for', () => {
    const native = fakeSlots()
    const h = fakeCtx({ slots: native.slots })
    expect(canEmbedNativeConversation(h.ctx)).toBe(false)

    h.provide({
      sessions: { retain: () => ({}), binding: () => undefined },
      uiConversation: { userText: { register: () => () => {} } },
      conversation: { input: { for: () => ({ submit: () => {} }) } },
    })
    expect(canEmbedNativeConversation(h.ctx)).toBe(true)
  })
})

describe('installUserTextQuote', () => {
  it('registers rule on uiConversation.userText and renderer on conversation.user.text.node', () => {
    const native = fakeSlots()
    const registeredRules: Array<{
      id: string
      order: number
      match(text: string, from: number): unknown
    }> = []
    let ruleDisposed = false
    const h = fakeCtx({})

    installUserTextQuote(h.ctx)
    expect(registeredRules).toHaveLength(0)
    expect(native.seats).toHaveLength(0)

    h.provide({
      slots: native.slots,
      uiConversation: {
        userText: {
          register(rule: { id: string; order: number; match(text: string, from: number): unknown }) {
            registeredRules.push(rule)
            return () => { ruleDisposed = true }
          },
        },
      },
    })
    h.serviceArrived()

    expect(registeredRules).toHaveLength(1)
    expect(registeredRules[0]?.id).toBe(SIDEBARQA_QUOTE_RULE_ID)

    const full = buildFirstMessage('【背景】x', { text: 'selected' }, '问题内容', 'Agent 回复', 'zh')
    const node = registeredRules[0]!.match(full, 0) as {
      id: string
      start: number
      end: number
      data: { quote: string; label?: string }
    }
    expect(node.id).toBe(SIDEBARQA_QUOTE_RULE_ID)
    expect(node.start).toBe(0)
    expect(full.slice(node.end)).toBe('问题内容')
    expect(node.data).toEqual({ quote: 'selected', label: 'Agent 回复' })
    expect(registeredRules[0]!.match(full, 5)).toBeUndefined()

    expect(native.seats).toHaveLength(1)
    expect(native.seats[0]?.name).toBe(USER_TEXT_NODE_SLOT)
    expect(native.seats[0]?.options.key).toBe(SIDEBARQA_QUOTE_RULE_ID)
    expect(native.seats[0]?.component).toBe(SidebarqaUserTextQuoteNode)

    h.dispose()
    expect(ruleDisposed).toBe(true)
    expect(native.disposed).toEqual([USER_TEXT_NODE_SLOT])
  })
})
