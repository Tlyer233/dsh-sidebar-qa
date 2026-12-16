import { describe, expect, it } from 'vitest'
import {
  adjustRectForSidebar,
  clampContentScale,
  clampDialogRect,
  CONTENT_SCALE_STEP,
  DEFAULT_CONTENT_SCALE,
  DEFAULT_HEIGHT,
  DEFAULT_WIDTH_COMPACT,
  DEFAULT_WIDTH_WITH_SIDEBAR,
  defaultDialogRect,
  loadDialogFullscreen,
  loadDialogRect,
  loadDialogScale,
  loadHistorySidebarOpen,
  MAX_CONTENT_SCALE,
  MIN_CONTENT_SCALE,
  MIN_HEIGHT,
  MIN_WIDTH_COMPACT,
  MIN_WIDTH_WITH_SIDEBAR,
  moveDialogRect,
  resizeDialogRect,
  saveDialogFullscreen,
  saveDialogRect,
  saveDialogScale,
  saveHistorySidebarOpen,
  stepContentScale,
  type StorageLike,
  VIEWPORT_MARGIN,
} from '../src/client/dialog-geometry.ts'

const VIEWPORT = { width: 1280, height: 800 }

function memoryStorage(): StorageLike {
  const map = new Map<string, string>()
  return {
    getItem: key => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value) },
  }
}

describe('dialog-geometry', () => {
  it('computes compact centered defaults matching sidebar state', () => {
    const openRect = defaultDialogRect(VIEWPORT, true)
    expect(openRect.width).toBe(DEFAULT_WIDTH_WITH_SIDEBAR)
    expect(openRect.height).toBe(DEFAULT_HEIGHT)
    expect(openRect.x).toBe(Math.round((1280 - DEFAULT_WIDTH_WITH_SIDEBAR) / 2))
    expect(openRect.y).toBe(Math.round((800 - DEFAULT_HEIGHT) / 2))

    const compactRect = defaultDialogRect(VIEWPORT, false)
    expect(compactRect.width).toBe(DEFAULT_WIDTH_COMPACT)
    expect(compactRect.height).toBe(DEFAULT_HEIGHT)
  })

  it('clamps move operations inside viewport margins', () => {
    const start = { x: 100, y: 100, width: 540, height: 440 }
    expect(moveDialogRect(start, -500, -500, VIEWPORT, MIN_WIDTH_WITH_SIDEBAR)).toEqual({
      x: VIEWPORT_MARGIN,
      y: VIEWPORT_MARGIN,
      width: 540,
      height: 440,
    })
    expect(moveDialogRect(start, 2000, 2000, VIEWPORT, MIN_WIDTH_WITH_SIDEBAR)).toEqual({
      x: VIEWPORT.width - 540 - VIEWPORT_MARGIN,
      y: VIEWPORT.height - 440 - VIEWPORT_MARGIN,
      width: 540,
      height: 440,
    })
  })

  it('resizes south-east while enforcing minimums and viewport edges', () => {
    const start = { x: 200, y: 150, width: 540, height: 440 }
    expect(resizeDialogRect(start, 'se', 120, -60, VIEWPORT, MIN_WIDTH_WITH_SIDEBAR)).toEqual({
      x: 200,
      y: 150,
      width: 660,
      height: 380,
    })
    // Shrink past minWidth/minHeight stays clamped cleanly
    expect(resizeDialogRect(start, 'se', -400, -400, VIEWPORT, MIN_WIDTH_WITH_SIDEBAR)).toEqual({
      x: 200,
      y: 150,
      width: MIN_WIDTH_WITH_SIDEBAR,
      height: MIN_HEIGHT,
    })
  })

  it('resizes north-west while keeping opposite corner anchored', () => {
    const start = { x: 300, y: 200, width: 500, height: 400 }
    const grown = resizeDialogRect(start, 'nw', -50, -40, VIEWPORT, MIN_WIDTH_WITH_SIDEBAR)
    expect(grown).toEqual({ x: 250, y: 160, width: 550, height: 440 })
    expect(grown.x + grown.width).toBe(start.x + start.width)
    expect(grown.y + grown.height).toBe(start.y + start.height)

    // Shrinking past minWidth stops at anchorRight - minWidth (no jumping!)
    const shrunk = resizeDialogRect(start, 'nw', 400, 300, VIEWPORT, MIN_WIDTH_WITH_SIDEBAR)
    expect(shrunk.x + shrunk.width).toBe(start.x + start.width)
    expect(shrunk.y + shrunk.height).toBe(start.y + start.height)
    expect(shrunk.width).toBe(MIN_WIDTH_WITH_SIDEBAR)
    expect(shrunk.height).toBe(MIN_HEIGHT)
  })

  it('widens compact rect when expanding sidebar if narrower than sidebar minimum', () => {
    const narrow = clampDialogRect({ x: 920, y: 100, width: MIN_WIDTH_COMPACT, height: 400 }, VIEWPORT, MIN_WIDTH_COMPACT)
    const expanded = adjustRectForSidebar(narrow, true, VIEWPORT)
    expect(expanded.width).toBe(MIN_WIDTH_WITH_SIDEBAR)
    expect(expanded.x + expanded.width).toBeLessThanOrEqual(VIEWPORT.width - VIEWPORT_MARGIN)
  })

  it('persists and restores dialog rect and sidebar collapse flag safely', () => {
    const storage = memoryStorage()
    const rect = { x: 40, y: 60, width: 580, height: 460 }
    saveDialogRect(rect, storage)
    expect(loadDialogRect(VIEWPORT, true, storage)).toEqual(rect)

    saveHistorySidebarOpen(false, storage)
    expect(loadHistorySidebarOpen(storage)).toBe(false)
    saveHistorySidebarOpen(true, storage)
    expect(loadHistorySidebarOpen(storage)).toBe(true)
  })

  it('steps, clamps, persists, and restores conversation zoom scale cleanly', () => {
    const storage = memoryStorage()
    expect(loadDialogScale(storage)).toBe(DEFAULT_CONTENT_SCALE)

    let scale = stepContentScale(DEFAULT_CONTENT_SCALE, -1)
    expect(scale).toBe(Math.round((DEFAULT_CONTENT_SCALE - CONTENT_SCALE_STEP) * 100) / 100)
    scale = stepContentScale(scale, -1)
    expect(scale).toBe(0.8)

    saveDialogScale(scale, storage)
    expect(loadDialogScale(storage)).toBe(0.8)

    expect(stepContentScale(MIN_CONTENT_SCALE, -2)).toBe(MIN_CONTENT_SCALE)
    expect(stepContentScale(MAX_CONTENT_SCALE, 2)).toBe(MAX_CONTENT_SCALE)
    expect(clampContentScale(Number.NaN)).toBe(DEFAULT_CONTENT_SCALE)

    saveDialogScale(99, storage)
    expect(loadDialogScale(storage)).toBe(MAX_CONTENT_SCALE)

    expect(loadDialogFullscreen(storage)).toBe(false)
    saveDialogFullscreen(true, storage)
    expect(loadDialogFullscreen(storage)).toBe(true)
    saveDialogFullscreen(false, storage)
    expect(loadDialogFullscreen(storage)).toBe(false)
  })
})
