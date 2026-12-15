/**
 * The 「提问」 action contributed into DSH's `conversation.chat.selection-actions`
 * slot inside the native 「引用文本」 floating pill.
 */
import type { PointerEvent, MouseEvent } from 'react'
import { t } from './locales.ts'
import { useLocaleRevision } from './use-locale.ts'
import { quoteMetaFromSelection, type SelectionActionSlotProps } from './selection-slot.ts'
import type { PendingQuote } from './store.ts'
import css from './selection-ask-action.module.css'

/** Keep the DOM selection intact across pointer/mouse press until click runs. */
function keepSelection(event: PointerEvent<HTMLButtonElement> | MouseEvent<HTMLButtonElement>): void {
  event.preventDefault()
}

/**
 * Create the slot-registered button component bound to this activation's opener.
 * @param onAsk - parks the quote and opens the sidebar ask tab.
 * @param getFallbackSessionId - fallback current session resolver if slot omits sessionId.
 * @returns a React component suitable for `slots.register`.
 */
export function createSelectionAskAction(
  onAsk: (quote: PendingQuote, sessionId: string) => void,
  getFallbackSessionId: () => string,
) {
  return function SelectionAskAction({
    readText,
    clearSelection,
    dismiss,
    sessionId,
  }: SelectionActionSlotProps) {
    useLocaleRevision()
    const label = t('askPopoverButton')

    const onClick = (event: MouseEvent<HTMLButtonElement>): void => {
      event.preventDefault()
      event.stopPropagation()
      const text = readText()
      if (text === null || text.trim() === '') {
        dismiss()
        return
      }
      const meta = quoteMetaFromSelection(typeof window !== 'undefined' ? window.getSelection() : null)
      clearSelection()
      dismiss()
      const targetSessionId = typeof sessionId === 'string' && sessionId !== ''
        ? sessionId
        : getFallbackSessionId()
      if (targetSessionId !== '') {
        onAsk({ text, ...meta }, targetSessionId)
      }
    }

    return (
      <button
        type="button"
        className={css.action}
        aria-label={label}
        onPointerDown={keepSelection}
        onMouseDown={keepSelection}
        onMouseUp={keepSelection}
        onClick={onClick}
      >
        {label}
      </button>
    )
  }
}
