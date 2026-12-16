/**
 * Pure parser and adapter helpers bridging sidebar-qa follow-up prompts and
 * DSH's native `Conversation` / `UserText` pipeline. Zero DOM or React imports
 * so unit tests run directly in Node.
 */
import type { SidebarqaHistoryEntry, SidebarqaSessionEvent } from '../context-types.ts'
import { PROMPTS, QUESTION_LABELS } from '../prompt-locale.ts'
import { unescapeXml } from './injection.ts'

/** Registered `UserTextRule` / `conversation.user.text.node` identifier. */
export const SIDEBARQA_QUOTE_RULE_ID = 'dsh-sidebar-qa:quote'

/** Matched follow-up preamble span and decoded quote metadata. */
export interface SidebarqaQuoteMatch {
  /** Exclusive UTF-16 offset where the user's actual question text begins. */
  readonly end: number
  /** Decoded selected passage (`''` when the follow-up carried no selected quote). */
  readonly quote: string
  /** Optional decoded speaker label from `<quoted_context label="...">`. */
  readonly label?: string
}

/** Structural input accepted by {@link adaptSessionEvents}. */
export interface SessionEventSourceEntry {
  readonly type?: unknown
  readonly event?: unknown
}

const INTROS: readonly string[] = [PROMPTS.zh.followUpIntro, PROMPTS.en.followUpIntro]
const QUOTED_CONTEXT_RE = /<quoted_context(?:\s+([^>]*))?>([\s\S]*?)<\/quoted_context>/u
const LABEL_ATTR_RE = /\blabel="([^"]*)"/u

function consumeLeadingQuestionLabel(text: string, start: number): number {
  let pos = start
  while (pos < text.length && (text[pos] === ' ' || text[pos] === '\t' || text[pos] === '\r' || text[pos] === '\n')) {
    pos += 1
  }
  for (const label of QUESTION_LABELS) {
    if (text.startsWith(label, pos)) return pos + label.length
  }
  return pos
}

function findQuestionMarkerEnd(text: string, from: number): number | null {
  let best: number | null = null
  for (const label of QUESTION_LABELS) {
    const atStart = text.startsWith(label, from) ? from : -1
    const afterNewline = text.indexOf(`\n${label}`, from)
    const hit = atStart !== -1
      ? atStart + label.length
      : (afterNewline !== -1 ? afterNewline + 1 + label.length : -1)
    if (hit !== -1 && (best === null || hit < best)) best = hit
  }
  return best
}

function isSessionEvent(value: unknown): value is SidebarqaSessionEvent {
  if (value === null || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return typeof record.type === 'string'
    && typeof record.seq === 'number'
    && typeof record.time === 'number'
    && record.data !== null
    && typeof record.data === 'object'
}

/**
 * Match the machine-injected follow-up preamble at offset 0 of a persisted
 * user message (`buildFirstMessage` output).
 *
 * Returns null for ordinary user prompts (never matches later turns or free
 * text that happens to mention `Question:` or `<quoted_context>`).
 */
export function matchSidebarqaQuotePrefix(text: string): SidebarqaQuoteMatch | null {
  const intro = INTROS.find(candidate => text.startsWith(candidate))
  if (intro === undefined) return null

  const cursor = intro.length
  const rest = text.slice(cursor)
  const tagMatch = QUOTED_CONTEXT_RE.exec(rest)

  if (tagMatch !== null) {
    const attrs = tagMatch[1] ?? ''
    const labelMatch = LABEL_ATTR_RE.exec(attrs)
    const label = labelMatch !== null ? unescapeXml(labelMatch[1] ?? '') : undefined
    const quote = unescapeXml(tagMatch[2] ?? '').trim()
    const afterTag = cursor + tagMatch.index + tagMatch[0].length
    const end = consumeLeadingQuestionLabel(text, afterTag)
    if (end <= 0) return null
    return {
      end,
      quote,
      ...(label !== undefined && label !== '' ? { label } : {}),
    }
  }

  const markerEnd = findQuestionMarkerEnd(text, cursor)
  if (markerEnd === null || markerEnd <= 0) return null
  return { end: markerEnd, quote: '' }
}

/**
 * Convert DSH `binding.eventSource.getSnapshot().entries` records into the
 * `SidebarqaHistoryEntry[]` shape consumed by `titleSideSessionOnce` / `answer.ts`.
 */
export function adaptSessionEvents(entries: readonly SessionEventSourceEntry[]): SidebarqaHistoryEntry[] {
  const out: SidebarqaHistoryEntry[] = []
  for (const entry of entries) {
    if (entry !== null && typeof entry === 'object' && isSessionEvent(entry.event)) {
      out.push({ event: entry.event })
    }
  }
  return out
}
