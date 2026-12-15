import { describe, expect, it } from 'vitest'
import type { Context, SidebarqaSlotsService } from '../src/context-types.ts'
import {
  installAskOverlay,
  OVERLAY_DIALOG_ID,
  OVERLAY_DIALOG_ORDER,
  OVERLAY_SLOT,
} from '../src/client/overlay-slot.ts'

function fakeHarness(withSlots: boolean) {
  const effects: Array<() => void> = []
  const listeners: Array<() => void> = []
  const registered: Array<{ opts: Record<string, unknown>; component: unknown }> = []
  const injectedSlots: string[] = []
  let slotsPresent = withSlots

  const slots = {
    inject(name: string, contribute: () => () => void) {
      injectedSlots.push(name)
      const dispose = contribute()
      return dispose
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

describe('installAskOverlay', () => {
  it('registers into shell.overlay immediately when slots already exists', () => {
    const h = fakeHarness(true)
    const FakeOverlay = () => null
    installAskOverlay(h.ctx, { component: FakeOverlay })

    expect(h.injectedSlots).toEqual([OVERLAY_SLOT])
    expect(h.registered).toHaveLength(1)
    expect(h.registered[0]?.opts).toEqual({
      name: OVERLAY_SLOT,
      id: OVERLAY_DIALOG_ID,
      order: OVERLAY_DIALOG_ORDER,
    })
    expect(h.registered[0]?.component).toBe(FakeOverlay)
  })

  it('waits for slots via internal/service when composed later, then registers once', () => {
    const h = fakeHarness(false)
    const FakeOverlay = () => null
    installAskOverlay(h.ctx, { component: FakeOverlay })

    expect(h.registered).toHaveLength(0)
    h.publishSlots()
    expect(h.registered).toHaveLength(1)
    h.publishSlots()
    expect(h.registered).toHaveLength(1)
  })

  it('cleans up its registration on effect disposal', () => {
    const h = fakeHarness(true)
    installAskOverlay(h.ctx, { component: () => null })
    expect(h.registered).toHaveLength(1)
    h.disposeAll()
    expect(h.registered).toHaveLength(0)
  })
})
