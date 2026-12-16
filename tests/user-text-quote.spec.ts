import { describe, expect, it } from 'vitest'
import { buildFirstMessage } from '../src/client/injection.ts'
import {
  adaptSessionEvents,
  matchSidebarqaQuotePrefix,
} from '../src/client/user-text-quote.ts'

describe('matchSidebarqaQuotePrefix', () => {
  it('strips zh intro + context and extracts XML-unescaped quote + label', () => {
    const selected = 'sunset <tag> & "quotes"\'s line'
    const full = buildFirstMessage(
      '【背景】主对话概览\n【近期对话】用户：hi\n助手：hello',
      { text: selected, role: 'assistant', messageId: 'm1' },
      '这张图在哪里？',
      'Agent 回复',
      'zh',
    )

    const match = matchSidebarqaQuotePrefix(full)
    expect(match).not.toBeNull()
    expect(match?.quote).toBe(selected)
    expect(match?.label).toBe('Agent 回复')
    expect(full.slice(match!.end)).toBe('这张图在哪里？')
  })

  it('strips en intro + context cleanly and preserves pure question text', () => {
    const selected = 'selected passage'
    const full = buildFirstMessage(
      '[Background] summary',
      { text: selected, role: 'user', messageId: 'u1' },
      'Why is this?',
      'user message',
      'en',
    )

    const match = matchSidebarqaQuotePrefix(full)
    expect(match).not.toBeNull()
    expect(match?.quote).toBe(selected)
    expect(match?.label).toBe('user message')
    expect(full.slice(match!.end)).toBe('Why is this?')
  })

  it('suppresses quote content when selected quote text is empty', () => {
    const full = buildFirstMessage(null, { text: '' }, '直接提问，无引文', 'Agent 回复', 'zh')
    const match = matchSidebarqaQuotePrefix(full)
    expect(match).not.toBeNull()
    expect(match?.quote).toBe('')
    expect(full.slice(match!.end)).toBe('直接提问，无引文')
  })

  it('leaves normal non-follow-up messages untouched even if they mention markers', () => {
    expect(matchSidebarqaQuotePrefix('问题：这不是追问首句')).toBeNull()
    expect(matchSidebarqaQuotePrefix('Question: regular follow-up turn')).toBeNull()
    expect(matchSidebarqaQuotePrefix('看看 <quoted_context label="x">foo</quoted_context>\n问题：hi')).toBeNull()
  })
})

describe('adaptSessionEvents', () => {
  it('filters malformed records and maps valid session events', () => {
    const e1 = { type: 'user/message', seq: 1, time: 100, data: { content: 'hi' } }
    const e2 = { type: 'turn/end', seq: 2, time: 200, data: {} }
    const adapted = adaptSessionEvents([
      { type: 'event', event: e1 },
      { type: 'note', event: { bad: true } },
      { type: 'event', event: e2 },
    ])
    expect(adapted).toEqual([{ event: e1 }, { event: e2 }])
  })
})
