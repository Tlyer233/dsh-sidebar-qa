import { describe, expect, it } from 'vitest'
import type { Context, SidebarqaSlotsService } from '../src/context-types.ts'
import {
  HEADER_ASK_ID,
  HEADER_ASK_ORDER,
  HEADER_UTILITIES_SLOT,
  installHeaderAskTab,
} from '../src/client/header-slot.ts'

function fakeHarness(withSlots: boolean) {
  const effects: Array<() => void> = []
  const listeners: Array<() => void> = []
  const registered: Array<{ opts: Record<string, unknown>; component: unknown }> = []
  const injectedSlots: string[] = []
  let slotsPresent = withSlots

  const slots = {
    inject(name: string, contribute: () => () => void) {
      injectedSlots.push(name)
      return contribute()
    },
    register(opts: Record<string, unknown>, component: unknown) {
      registered.push({ opts, component })
      return () => {
        const idx = registered.findIndex(r => r.opts === opts)
        if (idx !== -1) registered.splice(idx, 1)
      }
    },
  } as unknown as SidebarqaSlotsService

  const ctx = {
    get(name: string) {
      return name === 'slots' && slotsPresent ? slots : undefined
    },
    effect(fn: () => (() => void) | void) {
      const cleanup = fn()
      if (typeof cleanup === 'function') effects.push(cleanup)
      return () => {
        if (typeof cleanup === 'function') cleanup()
      }
    },
    on(event: string, listener: () => void) {
      if (event === 'internal/service') listeners.push(listener)
      return () => {
        const idx = listeners.indexOf(listener)
        if (idx !== -1) listeners.splice(idx, 1)
      }
    },
  } as unknown as Context

  return {
    ctx,
    registered,
    injectedSlots,
    publishSlots() {
      slotsPresent = true
      for (const fn of [...listeners]) fn()
    },
    disposeAll() {
      for (const fn of [...effects].reverse()) fn()
    },
  }
}

describe('installHeaderAskTab', () => {
  it('registers into conversation.session.header.utilities with a reactive label thunk', () => {
    const h = fakeHarness(true)
    const FakeHeaderTab = () => null
    let lang: 'zh' | 'en' = 'zh'
    installHeaderAskTab(h.ctx, {
      label: () => (lang === 'zh' ? '提问' : 'Ask'),
      component: FakeHeaderTab,
    })

    expect(h.injectedSlots).toEqual([HEADER_UTILITIES_SLOT])
    expect(h.registered).toHaveLength(1)
    expect(h.registered[0]?.opts.name).toBe(HEADER_UTILITIES_SLOT)
    expect(h.registered[0]?.opts.id).toBe(HEADER_ASK_ID)
    expect(h.registered[0]?.opts.order).toBe(HEADER_ASK_ORDER)
    expect((h.registered[0]?.opts.label as () => string)()).toBe('提问')
    lang = 'en'
    expect((h.registered[0]?.opts.label as () => string)()).toBe('Ask')
    expect(h.registered[0]?.component).toBe(FakeHeaderTab)
  })

  it('defers registration until slots arrives via internal/service and unregisters cleanly', () => {
    const h = fakeHarness(false)
    installHeaderAskTab(h.ctx, { label: () => '提问', component: () => null })
    expect(h.registered).toHaveLength(0)

    h.publishSlots()
    expect(h.registered).toHaveLength(1)

    h.disposeAll()
    expect(h.registered).toHaveLength(0)
  })
})
