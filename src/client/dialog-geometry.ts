/**
 * Pure geometry and persistence helpers for the draggable, resizable floating
 * Q&A panel (`AskDialog`). Kept DOM/CSS-free for direct `node` Vitest coverage.
 */

export interface DialogRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface ViewportSize {
  readonly width: number
  readonly height: number
}

export type ResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

export const DIALOG_RECT_STORAGE_KEY = 'dsh-sidebar-qa:dialog-rect'
export const DIALOG_SIDEBAR_STORAGE_KEY = 'dsh-sidebar-qa:dialog-sidebar-open'
export const DIALOG_SCALE_STORAGE_KEY = 'dsh-sidebar-qa:dialog-scale'
export const DIALOG_FULLSCREEN_STORAGE_KEY = 'dsh-sidebar-qa:dialog-fullscreen'

/** Compact defaults so the floating panel leaves the main conversation visible. */
export const DEFAULT_WIDTH_WITH_SIDEBAR = 540
export const DEFAULT_WIDTH_COMPACT = 410
export const DEFAULT_HEIGHT = 440
export const MIN_WIDTH_WITH_SIDEBAR = 380
export const MIN_WIDTH_COMPACT = 260
export const MIN_HEIGHT = 240
export const VIEWPORT_MARGIN = 12
export const HISTORY_SIDEBAR_WIDTH = 172

export const DEFAULT_CONTENT_SCALE = 1
export const MIN_CONTENT_SCALE = 0.6
export const MAX_CONTENT_SCALE = 1.4
export const CONTENT_SCALE_STEP = 0.1

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min
  return Math.min(Math.max(value, min), max)
}

/** Minimum dialog width allowed for the current sidebar visibility state. */
export function minDialogWidth(sidebarOpen: boolean): number {
  return sidebarOpen ? MIN_WIDTH_WITH_SIDEBAR : MIN_WIDTH_COMPACT
}

/**
 * Clamp `rect` so the dialog stays comfortably inside `viewport` with all
 * edges and controls reachable.
 */
export function clampDialogRect(
  rect: DialogRect,
  viewport: ViewportSize,
  minWidth: number,
  minHeight: number = MIN_HEIGHT,
): DialogRect {
  const maxAvailW = Math.max(240, viewport.width - VIEWPORT_MARGIN * 2)
  const maxAvailH = Math.max(200, viewport.height - VIEWPORT_MARGIN * 2)
  const effectiveMinW = Math.min(minWidth, maxAvailW)
  const effectiveMinH = Math.min(minHeight, maxAvailH)

  const width = clamp(Math.round(rect.width), effectiveMinW, maxAvailW)
  const height = clamp(Math.round(rect.height), effectiveMinH, maxAvailH)
  const maxX = Math.max(VIEWPORT_MARGIN, viewport.width - width - VIEWPORT_MARGIN)
  const maxY = Math.max(VIEWPORT_MARGIN, viewport.height - height - VIEWPORT_MARGIN)

  return {
    x: clamp(Math.round(rect.x), VIEWPORT_MARGIN, maxX),
    y: clamp(Math.round(rect.y), VIEWPORT_MARGIN, maxY),
    width,
    height,
  }
}

/** Compute the centered default compact geometry inside `viewport`. */
export function defaultDialogRect(viewport: ViewportSize, sidebarOpen: boolean): DialogRect {
  const width = sidebarOpen ? DEFAULT_WIDTH_WITH_SIDEBAR : DEFAULT_WIDTH_COMPACT
  const height = DEFAULT_HEIGHT
  return clampDialogRect(
    {
      x: Math.round((viewport.width - width) / 2),
      y: Math.round((viewport.height - height) / 2),
      width,
      height,
    },
    viewport,
    minDialogWidth(sidebarOpen),
    MIN_HEIGHT,
  )
}

/** Apply a pointer drag delta to `start`, keeping the window inside `viewport`. */
export function moveDialogRect(
  start: DialogRect,
  dx: number,
  dy: number,
  viewport: ViewportSize,
  minWidth: number,
  minHeight: number = MIN_HEIGHT,
): DialogRect {
  return clampDialogRect(
    {
      x: start.x + dx,
      y: start.y + dy,
      width: start.width,
      height: start.height,
    },
    viewport,
    minWidth,
    minHeight,
  )
}

/**
 * Resize from any edge or corner while anchoring the opposite edge so hitting
 * `minWidth`/`minHeight` or a viewport boundary never shifts the anchored side.
 */
export function resizeDialogRect(
  start: DialogRect,
  direction: ResizeDirection,
  dx: number,
  dy: number,
  viewport: ViewportSize,
  minWidth: number,
  minHeight: number = MIN_HEIGHT,
): DialogRect {
  const maxAvailW = Math.max(240, viewport.width - VIEWPORT_MARGIN * 2)
  const maxAvailH = Math.max(200, viewport.height - VIEWPORT_MARGIN * 2)
  const effectiveMinW = Math.min(minWidth, maxAvailW)
  const effectiveMinH = Math.min(minHeight, maxAvailH)

  let x = start.x
  let y = start.y
  let width = start.width
  let height = start.height

  if (direction.includes('e')) {
    const maxRight = viewport.width - VIEWPORT_MARGIN
    const nextRight = clamp(start.x + start.width + dx, start.x + effectiveMinW, maxRight)
    width = Math.round(nextRight - start.x)
  } else if (direction.includes('w')) {
    const anchorRight = start.x + start.width
    const maxLeft = anchorRight - effectiveMinW
    const nextLeft = clamp(start.x + dx, VIEWPORT_MARGIN, maxLeft)
    x = Math.round(nextLeft)
    width = Math.round(anchorRight - x)
  }

  if (direction.includes('s')) {
    const maxBottom = viewport.height - VIEWPORT_MARGIN
    const nextBottom = clamp(start.y + start.height + dy, start.y + effectiveMinH, maxBottom)
    height = Math.round(nextBottom - start.y)
  } else if (direction.includes('n')) {
    const anchorBottom = start.y + start.height
    const maxTop = anchorBottom - effectiveMinH
    const nextTop = clamp(start.y + dy, VIEWPORT_MARGIN, maxTop)
    y = Math.round(nextTop)
    height = Math.round(anchorBottom - y)
  }

  return clampDialogRect({ x, y, width, height }, viewport, minWidth, minHeight)
}

/**
 * Ensure toggling the left history sidebar never crushes the panel below
 * `minDialogWidth(nextSidebarOpen)`.
 */
export function adjustRectForSidebar(
  current: DialogRect,
  nextSidebarOpen: boolean,
  viewport: ViewportSize,
): DialogRect {
  return clampDialogRect(
    current,
    viewport,
    minDialogWidth(nextSidebarOpen),
    MIN_HEIGHT,
  )
}

/** Read a stored dialog rect if valid, else return the centered default. */
export function loadDialogRect(
  viewport: ViewportSize,
  sidebarOpen: boolean,
  storage: StorageLike | undefined = globalThis.localStorage,
): DialogRect {
  try {
    const raw = storage?.getItem(DIALOG_RECT_STORAGE_KEY)
    if (raw === null || raw === undefined || raw === '') {
      return defaultDialogRect(viewport, sidebarOpen)
    }
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return defaultDialogRect(viewport, sidebarOpen)
    }
    const rec = parsed as Record<string, unknown>
    if (
      typeof rec.x === 'number' && Number.isFinite(rec.x)
      && typeof rec.y === 'number' && Number.isFinite(rec.y)
      && typeof rec.width === 'number' && Number.isFinite(rec.width)
      && typeof rec.height === 'number' && Number.isFinite(rec.height)
    ) {
      return clampDialogRect(
        { x: rec.x, y: rec.y, width: rec.width, height: rec.height },
        viewport,
        minDialogWidth(sidebarOpen),
        MIN_HEIGHT,
      )
    }
  } catch {
    // ignore storage errors
  }
  return defaultDialogRect(viewport, sidebarOpen)
}

/** Persist the floating dialog rect best-effort. */
export function saveDialogRect(
  rect: DialogRect,
  storage: StorageLike | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(DIALOG_RECT_STORAGE_KEY, JSON.stringify(rect))
  } catch {
    // ignore storage errors
  }
}

/** Load persisted history-sidebar collapse state (defaults to expanded `true`). */
export function loadHistorySidebarOpen(
  storage: StorageLike | undefined = globalThis.localStorage,
): boolean {
  try {
    const raw = storage?.getItem(DIALOG_SIDEBAR_STORAGE_KEY)
    if (raw === '0' || raw === 'false') return false
    if (raw === '1' || raw === 'true') return true
  } catch {
    // ignore
  }
  return true
}

/** Persist history-sidebar collapse state best-effort. */
export function saveHistorySidebarOpen(
  open: boolean,
  storage: StorageLike | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(DIALOG_SIDEBAR_STORAGE_KEY, open ? '1' : '0')
  } catch {
    // ignore
  }
}

/** Clamp conversation zoom scale to supported bounds and two decimal places. */
export function clampContentScale(scale: number): number {
  if (!Number.isFinite(scale)) return DEFAULT_CONTENT_SCALE
  const clamped = clamp(scale, MIN_CONTENT_SCALE, MAX_CONTENT_SCALE)
  return Math.round(clamped * 100) / 100
}

/** Step conversation zoom scale by whole `CONTENT_SCALE_STEP` increments. */
export function stepContentScale(scale: number, deltaSteps: number): number {
  return clampContentScale(scale + deltaSteps * CONTENT_SCALE_STEP)
}

/** Read persisted conversation zoom scale, falling back to `DEFAULT_CONTENT_SCALE`. */
export function loadDialogScale(
  storage: StorageLike | undefined = globalThis.localStorage,
): number {
  try {
    const raw = storage?.getItem(DIALOG_SCALE_STORAGE_KEY)
    if (raw === null || raw === undefined || raw === '') return DEFAULT_CONTENT_SCALE
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed > 0) {
      return clampContentScale(parsed)
    }
  } catch {
    // ignore
  }
  return DEFAULT_CONTENT_SCALE
}

/** Persist conversation zoom scale best-effort. */
export function saveDialogScale(
  scale: number,
  storage: StorageLike | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(DIALOG_SCALE_STORAGE_KEY, String(clampContentScale(scale)))
  } catch {
    // ignore
  }
}

/** Load persisted fullscreen toggle state (defaults to `false`). */
export function loadDialogFullscreen(
  storage: StorageLike | undefined = globalThis.localStorage,
): boolean {
  try {
    const raw = storage?.getItem(DIALOG_FULLSCREEN_STORAGE_KEY)
    if (raw === '1' || raw === 'true') return true
    if (raw === '0' || raw === 'false') return false
  } catch {
    // ignore
  }
  return false
}

/** Persist fullscreen toggle state best-effort. */
export function saveDialogFullscreen(
  fullscreen: boolean,
  storage: StorageLike | undefined = globalThis.localStorage,
): void {
  try {
    storage?.setItem(DIALOG_FULLSCREEN_STORAGE_KEY, fullscreen ? '1' : '0')
  } catch {
    // ignore
  }
}
