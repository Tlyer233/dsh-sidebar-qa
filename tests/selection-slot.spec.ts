import { describe, expect, it } from 'vitest'
import type { Context, SidebarqaSlotsService } from '../src/context-types.ts'
import {
  installSelectionAction,
  quoteMetaFromSelection,
  roleOfKind,
  SELECTION_ACTION_ID,
  SELECTION_ACTION_ORDER,
  SELECTION_ACTIONS_SLOT,
} from '../src/client/selection-slot.ts'

/** A recording double for the slot registry. */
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

/** A cordis context double exposing what the selection installer touches. */
function fakeCtx(services: Record<string, unknown> = {}) {
  const cleanups: Array<() => void> = []
  const serviceListeners: Array<() => void> = []
  const ctx = {
    get: (name: string) => services[name],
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
    },
    serviceArrived(): void {
      for (const listener of [...serviceListeners]) listener()
    },
    dispose(): void {
      for (const cleanup of cleanups.splice(0).reverse()) cleanup()
    },
  }
}

const label = (): string => '提问'
const component = (): unknown => null

describe('installSelectionAction', () => {
  it('contributes the action into conversation.chat.selection-actions', () => {
    const native = fakeSlots()
    const h = fakeCtx({ slots: native.slots })
    installSelectionAction(h.ctx, { label, component })

    expect(native.injected).toEqual([SELECTION_ACTIONS_SLOT])
    expect(native.seats).toHaveLength(1)
    const seat = native.seats[0]
    expect(seat?.name).toBe(SELECTION_ACTIONS_SLOT)
    expect(seat?.options.id).toBe(SELECTION_ACTION_ID)
    expect(seat?.options.order).toBe(SELECTION_ACTION_ORDER)
    expect(seat?.options.label).toBe(label)
    expect(seat?.component).toBe(component)
  })

  it('waits for slots via internal/service, then registers exactly once', () => {
    const native = fakeSlots()
    const h = fakeCtx({})
    installSelectionAction(h.ctx, { label, component })
    expect(native.seats).toHaveLength(0)

    h.provide({ slots: native.slots })
    h.serviceArrived()
    expect(native.seats).toHaveLength(1)

    h.serviceArrived()
    h.serviceArrived()
    expect(native.seats).toHaveLength(1)
  })

  it('ignores an incomplete slots service', () => {
    const h = fakeCtx({ slots: {} })
    installSelectionAction(h.ctx, { label, component })
    expect(() => { h.serviceArrived() }).not.toThrow()
  })

  it('unregisters cleanly when the plugin disposes', () => {
    const native = fakeSlots()
    const h = fakeCtx({ slots: native.slots })
    installSelectionAction(h.ctx, { label, component })

    h.dispose()

    expect(native.disposed).toEqual([SELECTION_ACTIONS_SLOT])
    h.serviceArrived()
    expect(native.seats).toHaveLength(1)
  })
})

describe('roleOfKind', () => {
  it('maps user and steering kinds to user, everything else to assistant', () => {
    expect(roleOfKind('user')).toBe('user')
    expect(roleOfKind('UserMessage')).toBe('user')
    expect(roleOfKind('steering')).toBe('user')
    expect(roleOfKind('response')).toBe('assistant')
    expect(roleOfKind('')).toBe('assistant')
  })
})

describe('quoteMetaFromSelection', () => {
  function anchorEl(anchorKey: string, flowKind: string): HTMLElement {
    const el = {
      dataset: { chatAnchorKey: anchorKey, chatFlowKind: flowKind },
      closest(selector: string) {
        return selector === '[data-chat-anchor-key]' ? el : null
      },
    } as unknown as HTMLElement
    return el
  }

  function textNodeInside(parent: HTMLElement | null): Node {
    return { parentElement: parent } as unknown as Node
  }

  function fakeSelection(startContainer: Node, endContainer: Node, collapsed = false): Selection {
    return {
      isCollapsed: collapsed,
      rangeCount: 1,
      getRangeAt: () => ({ startContainer, endContainer }) as unknown as Range,
    } as unknown as Selection
  }

  it('returns empty metadata for absent or collapsed selections', () => {
    expect(quoteMetaFromSelection(null)).toEqual({})
    expect(quoteMetaFromSelection(undefined)).toEqual({})
    expect(quoteMetaFromSelection({ isCollapsed: true, rangeCount: 1 } as Selection)).toEqual({})
    expect(quoteMetaFromSelection({ isCollapsed: false, rangeCount: 0 } as Selection)).toEqual({})
  })

  it('extracts messageId and role when selection stays within one chat anchor', () => {
    const anchor = anchorEl('msg-42', 'response')
    const sel = fakeSelection(textNodeInside(anchor), anchor)
    expect(quoteMetaFromSelection(sel)).toEqual({ messageId: 'msg-42', role: 'assistant' })

    const userAnchor = anchorEl('msg-43', 'user')
    expect(quoteMetaFromSelection(fakeSelection(textNodeInside(userAnchor), textNodeInside(userAnchor))))
      .toEqual({ messageId: 'msg-43', role: 'user' })
  })

  it('returns empty metadata when selection spans multiple anchors or lacks one', () => {
    const a1 = anchorEl('m1', 'user')
    const a2 = anchorEl('m2', 'response')
    expect(quoteMetaFromSelection(fakeSelection(textNodeInside(a1), textNodeInside(a2)))).toEqual({})
    expect(quoteMetaFromSelection(fakeSelection(textNodeInside(null), textNodeInside(a2)))).toEqual({})
  })
})
