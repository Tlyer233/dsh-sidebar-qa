/**
 * Conversation-stream extraction from a side session's history feed. The panel
 * follows `ctx.remote.session` (see `session-wire.ts`) and folds the raw events
 * into an ordered message transcript: user messages, settled assistant messages,
 * failed/aborted attempts, plus the in-flight stream of the running answer.
 * Pure helpers here are unit-testable without a runtime.
 *
 * Since DSH 0.2.x the agent loop no longer writes durable `assistant/chunk`
 * events: a successful attempt commits `assistant/message`, a failed/aborted one
 * commits `assistant/attempt` (whose `stream` holds the compact record list),
 * and the live deltas are process-local presentation frames delivered only when
 * the follow opts in with `assistantStream: true`. The transcript therefore
 * folds BOTH generations: the old chunk events (still present in older session
 * logs) and the new attempt events / live frames.
 */
import type {
  SidebarqaAssistantStreamBaseline,
  SidebarqaAssistantStreamFrame,
  SidebarqaHistoryEntry,
  SidebarqaSessionEvent,
} from '../context-types.ts'

/** Extract the text blocks of an assistant/message event (reasoning excluded). */
export function textOfAssistantMessage(event: SidebarqaSessionEvent): string {
  if (event.type !== 'assistant/message') return ''
  const data = event.data as { message?: { content?: unknown } }
  return textOfContent(data.message?.content)
}

/** Extract the text blocks of a user/message event. */
export function textOfUserMessage(event: SidebarqaSessionEvent): string {
  if (event.type !== 'user/message') return ''
  const data = event.data as { content?: unknown; source?: { kind?: unknown } }
  const kind = data.source?.kind
  // Only genuine human prompts are shown. DSH-injected context rides the surface
  // as user/message with source.kind 'plugin' (the "Current runtime context"
  // snapshot, agent notices) or 'skill-catalog' (the <system-reminder> skills
  // block) — skip every non-'user' kind. `undefined` (test fixtures) is kept.
  if (kind !== undefined && kind !== 'user') return ''
  return textOfContent(data.content)
}

/** Plain text blocks of one content array (shared by user/assistant/tool messages). */
function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    const record = block as { type?: unknown; text?: unknown }
    if (record.type === 'text' && typeof record.text === 'string') parts.push(record.text)
  }
  return parts.join('\n')
}

/** Reasoning blocks of one assistant content array. */
function reasoningOfContent(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    const record = block as { type?: unknown; text?: unknown }
    if (record.type === 'reasoning' && typeof record.text === 'string' && record.text !== '') {
      parts.push(record.text)
    }
  }
  return parts.join('\n')
}

/** Tool call blocks of one assistant content array. */
function toolCallsOfContent(content: unknown): TranscriptToolCall[] {
  if (!Array.isArray(content)) return []
  const calls: TranscriptToolCall[] = []
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue
    const record = block as { type?: unknown; id?: unknown; name?: unknown; arguments?: unknown }
    if (record.type === 'tool-call' && typeof record.id === 'string' && typeof record.name === 'string') {
      calls.push({
        id: record.id,
        name: record.name,
        arguments: typeof record.arguments === 'string' ? record.arguments : '',
        status: 'running',
      })
    }
  }
  return calls
}

/** Tool result text extracted from a `tool/result` event payload. */
function resultOfToolEvent(data: Record<string, unknown>): {
  callId: string
  isError: boolean
  result: string
} | null {
  const message = data.message as {
    toolCallId?: unknown
    source?: { callId?: unknown }
    content?: unknown
    isError?: unknown
  } | undefined
  if (message === undefined || message === null) return null
  const callId = typeof message.toolCallId === 'string'
    ? message.toolCallId
    : typeof message.source?.callId === 'string'
      ? message.source.callId
      : ''
  if (callId === '') return null
  const isError = message.isError === true
  let result = textOfContent(message.content)
  if (result === '' && isError && data.error !== null && typeof data.error === 'object') {
    const err = data.error as { reason?: unknown; code?: unknown; name?: unknown }
    if (typeof err.reason === 'string' && err.reason !== '') result = err.reason
    else if (typeof err.code === 'string' && err.code !== '') result = err.code
    else if (typeof err.name === 'string' && err.name !== '') result = err.name
  }
  return { callId, isError, result }
}

/** Upsert one streamed tool call delta into an ordered mutable list. */
function upsertLiveToolCall(
  list: TranscriptToolCall[],
  id: string,
  name: string | undefined,
  args: string,
  replaceArgs = false,
): void {
  const existing = list.find(item => item.id === id)
  if (existing !== undefined) {
    if (name !== undefined && name !== '') existing.name = name
    existing.arguments = replaceArgs ? args : existing.arguments + args
    return
  }
  list.push({
    id,
    name: name !== undefined && name !== '' ? name : 'tool',
    arguments: args,
    status: 'running',
  })
}

/** Answer text carried by one live `StreamChunk` (only text deltas count). */
export function textOfStreamChunk(chunk: unknown): string {
  if (chunk === null || typeof chunk !== 'object') return ''
  const record = chunk as { type?: unknown; text?: unknown }
  return record.type === 'text-delta' && typeof record.text === 'string' ? record.text : ''
}

/** Reasoning text carried by one live `StreamChunk`. */
export function reasoningOfStreamChunk(chunk: unknown): string {
  if (chunk === null || typeof chunk !== 'object') return ''
  const record = chunk as { type?: unknown; text?: unknown }
  return record.type === 'reasoning-delta' && typeof record.text === 'string' ? record.text : ''
}

/**
 * The human-readable failure carried by a terminal `finish` stream chunk, or
 * undefined when the attempt finished normally. Upstream's `FinishReason` is
 * `error` / `aborted` with an `LlmFailure { message, code? }`.
 */
export function failureOfStreamChunk(chunk: unknown): string | undefined {
  if (chunk === null || typeof chunk !== 'object') return undefined
  const record = chunk as { type?: unknown; reason?: unknown }
  if (record.type !== 'finish' || record.reason === null || typeof record.reason !== 'object') return undefined
  const reason = record.reason as { kind?: unknown; failure?: unknown }
  if (reason.kind !== 'error' && reason.kind !== 'aborted') return undefined
  const failure = reason.failure
  if (failure !== null && typeof failure === 'object') {
    const facts = failure as { message?: unknown; code?: unknown }
    if (typeof facts.message === 'string' && facts.message !== '') return facts.message
    if (typeof facts.code === 'string' && facts.code !== '') return facts.code
  }
  return reason.kind === 'aborted' ? 'aborted' : 'error'
}

/** One tool invocation rendered inside an assistant step. */
export interface TranscriptToolCall {
  id: string
  name: string
  arguments: string
  status: 'running' | 'done' | 'error'
  result?: string
}

/** One folded stream: its visible text, reasoning, tool calls, and optional failure. */
export interface FoldedStream {
  text: string
  reasoning?: string
  toolCalls?: TranscriptToolCall[]
  failure?: string
}

/**
 * Fold one compact assistant stream (`AssistantStreamRecord[]`) into visible
 * text + reasoning + tool calls + an optional failure.
 */
export function foldAssistantStreamRecords(records: unknown): FoldedStream {
  if (!Array.isArray(records)) return { text: '' }
  let text = ''
  let reasoning = ''
  const toolCalls: TranscriptToolCall[] = []
  let failure: string | undefined
  for (const record of records) {
    if (record === null || typeof record !== 'object') continue
    const item = record as {
      type?: unknown
      texts?: unknown
      id?: unknown
      name?: unknown
      args?: unknown
      chunk?: unknown
    }
    if (item.type === 'text-chunks' && Array.isArray(item.texts)) {
      text += item.texts.filter((part): part is string => typeof part === 'string').join('')
    } else if (item.type === 'reasoning-chunks' && Array.isArray(item.texts)) {
      reasoning += item.texts.filter((part): part is string => typeof part === 'string').join('')
    } else if (item.type === 'tool-call-chunks' && typeof item.id === 'string') {
      const args = Array.isArray(item.args)
        ? item.args.filter((part): part is string => typeof part === 'string').join('')
        : ''
      upsertLiveToolCall(
        toolCalls,
        item.id,
        typeof item.name === 'string' ? item.name : undefined,
        args,
      )
    } else if (item.type === 'chunk' && item.chunk !== null && typeof item.chunk === 'object') {
      const c = item.chunk as {
        type?: unknown
        id?: unknown
        name?: unknown
        argumentsDelta?: unknown
        block?: unknown
      }
      text += textOfStreamChunk(c)
      reasoning += reasoningOfStreamChunk(c)
      if (c.type === 'tool-call-delta' && typeof c.id === 'string') {
        upsertLiveToolCall(
          toolCalls,
          c.id,
          typeof c.name === 'string' ? c.name : undefined,
          typeof c.argumentsDelta === 'string' ? c.argumentsDelta : '',
        )
      } else if (c.type === 'block-end' && c.block !== null && typeof c.block === 'object') {
        const blk = c.block as { type?: unknown; id?: unknown; name?: unknown; arguments?: unknown; text?: unknown }
        if (blk.type === 'tool-call' && typeof blk.id === 'string') {
          upsertLiveToolCall(
            toolCalls,
            blk.id,
            typeof blk.name === 'string' ? blk.name : undefined,
            typeof blk.arguments === 'string' ? blk.arguments : '',
            true,
          )
        } else if (blk.type === 'text' && text === '' && typeof blk.text === 'string') {
          text = blk.text
        } else if (blk.type === 'reasoning' && reasoning === '' && typeof blk.text === 'string') {
          reasoning = blk.text
        }
      }
      failure ??= failureOfStreamChunk(c)
    }
  }
  return {
    text,
    ...reasoning === '' ? {} : { reasoning },
    ...toolCalls.length === 0 ? {} : { toolCalls },
    ...failure === undefined ? {} : { failure },
  }
}

/**
 * Fold one durable `assistant/attempt` event into visible text + failure.
 * @param event - a session event (returns empty for any other type).
 */
export function assistantAttemptOf(event: SidebarqaSessionEvent): FoldedStream {
  if (event.type !== 'assistant/attempt') return { text: '' }
  const data = event.data as { stream?: unknown }
  return foldAssistantStreamRecords(data.stream)
}

/** One transcript message (user or assistant). */
export interface TranscriptMessage {
  role: 'user' | 'assistant'
  text: string
  reasoning?: string
  toolCalls?: TranscriptToolCall[]
  /** Why the attempt failed; absent on a normal message. */
  failure?: string
}

/** One transcript row plus the seq of its last event (anchoring + pagination). */
export interface TranscriptRow extends TranscriptMessage {
  seq: number
  /** True for the live (not yet durable) streaming row. */
  live?: boolean
}

/** In-flight assistant stream state held by AskPanel. */
export interface LiveStreamState {
  startedAfterSeq: number
  text: string
  reasoning?: string
  toolCalls?: TranscriptToolCall[]
  failure?: string
}

/**
 * Locate the LAST `session/end-seed` event in a history page. A fork child's
 * log is `[seed…, session/end-seed, live…]`; the end-seed marks where the
 * inherited parent history ends and the child's own messages begin. Nested
 * forks can carry several markers, so the LAST one is the child's own
 * boundary (mirror of the core session contract's rule for stored history).
 * @returns the index of the last marker, or -1 when the page has none.
 */
export function lastEndSeedIndex(events: readonly SidebarqaHistoryEntry[]): number {
  let index = -1
  for (let i = 0; i < events.length; i++) {
    if (events[i]?.event.type === 'session/end-seed') index = i
  }
  return index
}

/** Whether the page contains a fork-seed boundary (i.e. inherited history). */
export function hasSeedHistory(events: readonly SidebarqaHistoryEntry[]): boolean {
  return lastEndSeedIndex(events) !== -1
}

/**
 * Fold one history page into an ordered message transcript. A failed/aborted
 * attempt becomes an assistant row carrying `failure`; old in-flight chunk
 * events past the last settled row append as a trailing assistant message.
 */
export function transcriptOf(events: readonly SidebarqaHistoryEntry[]): TranscriptMessage[] {
  const rows = transcriptRowsOf(events)
  return rows.map(({ role, text, reasoning, toolCalls, failure }) => ({
    role,
    text,
    ...reasoning === undefined ? {} : { reasoning },
    ...toolCalls === undefined ? {} : { toolCalls },
    ...failure === undefined ? {} : { failure },
  }))
}

/**
 * Like {@link transcriptOf}, but each row also carries the seq of its last
 * event: settled messages use their event seq, the legacy in-flight chunk
 * aggregate uses the last chunk's seq. Also folds thinking/reasoning blocks
 * and correlates `tool/call` + `tool/result` pairs by `callId`.
 */
export function transcriptRowsOf(events: readonly SidebarqaHistoryEntry[]): TranscriptRow[] {
  const rows: TranscriptRow[] = []
  const toolIndex = new Map<string, TranscriptToolCall>()
  let lastAssistantSeq = -1
  let lastTurnEndSeq = -1

  for (const entry of events) {
    const event = entry.event
    if (event.type === 'user/message') {
      const text = textOfUserMessage(event)
      if (text !== '') rows.push({ role: 'user', text, seq: event.seq })
    } else if (event.type === 'assistant/message') {
      const content = (event.data as { message?: { content?: unknown } }).message?.content
      const text = textOfContent(content)
      const reasoning = reasoningOfContent(content)
      const toolCalls = toolCallsOfContent(content)
      for (const call of toolCalls) toolIndex.set(call.id, call)
      lastAssistantSeq = event.seq
      if (text !== '' || reasoning !== '' || toolCalls.length > 0) {
        rows.push({
          role: 'assistant',
          text,
          seq: event.seq,
          ...reasoning === '' ? {} : { reasoning },
          ...toolCalls.length === 0 ? {} : { toolCalls },
        })
      }
    } else if (event.type === 'tool/call') {
      const data = event.data as { callId?: unknown; name?: unknown; arguments?: unknown }
      if (typeof data.callId === 'string' && data.callId !== '') {
        const existing = toolIndex.get(data.callId)
        if (existing !== undefined) {
          if (typeof data.name === 'string' && data.name !== '') existing.name = data.name
          if (typeof data.arguments === 'string' && data.arguments !== '') existing.arguments = data.arguments
        } else {
          const call: TranscriptToolCall = {
            id: data.callId,
            name: typeof data.name === 'string' && data.name !== '' ? data.name : 'tool',
            arguments: typeof data.arguments === 'string' ? data.arguments : '',
            status: 'running',
          }
          toolIndex.set(call.id, call)
          rows.push({ role: 'assistant', text: '', seq: event.seq, toolCalls: [call] })
        }
      }
    } else if (event.type === 'tool/result') {
      const parsed = resultOfToolEvent(event.data)
      if (parsed !== null) {
        const target = toolIndex.get(parsed.callId)
        if (target !== undefined) {
          target.status = parsed.isError ? 'error' : 'done'
          if (parsed.result !== '') target.result = parsed.result
        }
      }
    } else if (event.type === 'assistant/attempt') {
      const { text, reasoning, toolCalls, failure } = assistantAttemptOf(event)
      if (toolCalls !== undefined) {
        for (const call of toolCalls) {
          call.status = 'error'
          toolIndex.set(call.id, call)
        }
      }
      lastAssistantSeq = event.seq
      if (text !== '' || (reasoning ?? '') !== '' || (toolCalls?.length ?? 0) > 0 || failure !== undefined) {
        rows.push({
          role: 'assistant',
          text,
          seq: event.seq,
          ...reasoning === undefined ? {} : { reasoning },
          ...toolCalls === undefined ? {} : { toolCalls },
          ...failure === undefined ? {} : { failure },
        })
      }
    } else if (event.type === 'turn/end') {
      lastTurnEndSeq = Math.max(lastTurnEndSeq, event.seq)
    }
  }

  // If a turn already ended past a row whose tool call never saw a durable
  // `tool/result` (e.g. cancelled mid-tool), do not leave it spinning forever.
  if (lastTurnEndSeq >= 0) {
    for (const row of rows) {
      if (row.seq < lastTurnEndSeq && row.toolCalls !== undefined) {
        for (const call of row.toolCalls) {
          if (call.status === 'running') call.status = 'error'
        }
      }
    }
  }

  // Legacy in-flight chunks (pre-0.2 durable logs) append to a trailing row.
  let inFlight = ''
  let inFlightSeq = -1
  for (const entry of events) {
    const event = entry.event
    if (event.type === 'assistant/chunk' && event.seq > lastAssistantSeq) {
      inFlight += textOfStreamChunk((event.data as { chunk?: unknown }).chunk)
      inFlightSeq = event.seq
    }
  }
  if (inFlight !== '') rows.push({ role: 'assistant', text: inFlight, seq: inFlightSeq })

  return rows
}

/**
 * Fold the live stream baseline a reconnect opening snapshot carries into the
 * in-flight row's initial text (empty when no attempt is running).
 * @param baseline - the snapshot's `assistantStream` (absent on older hosts).
 * @returns the live row state, or null when there is no active attempt.
 */
export function liveStreamOf(
  baseline: SidebarqaAssistantStreamBaseline | undefined,
): LiveStreamState | null {
  const attempt = baseline?.activeAttempt
  if (attempt === undefined) return null
  const folded = foldAssistantStreamRecords(attempt.stream)
  return {
    startedAfterSeq: attempt.startedAfterSeq,
    text: folded.text,
    ...folded.reasoning === undefined ? {} : { reasoning: folded.reasoning },
    ...folded.toolCalls === undefined ? {} : { toolCalls: folded.toolCalls },
    ...folded.failure === undefined ? {} : { failure: folded.failure },
  }
}

/**
 * Apply one live assistant frame to the in-flight row state.
 * @param state - the current row state (null before `start`).
 * @param frame - one `assistant-stream` frame.
 * @returns the next state (null after a terminal/abandoned frame).
 */
export function applyAssistantStreamFrame(
  state: LiveStreamState | null,
  frame: SidebarqaAssistantStreamFrame,
): LiveStreamState | null {
  if (frame.type === 'start') {
    return { startedAfterSeq: frame.startedAfterSeq, text: '' }
  }
  if (frame.type === 'chunk') {
    if (state === null) return null
    const chunk = frame.chunk as {
      type?: unknown
      id?: unknown
      name?: unknown
      argumentsDelta?: unknown
      block?: unknown
    } | null
    let text = state.text + textOfStreamChunk(chunk)
    let reasoning = (state.reasoning ?? '') + reasoningOfStreamChunk(chunk)
    let toolCalls = state.toolCalls !== undefined ? state.toolCalls.map(item => ({ ...item })) : undefined

    if (chunk !== null && typeof chunk === 'object') {
      if (chunk.type === 'tool-call-delta' && typeof chunk.id === 'string') {
        toolCalls ??= []
        upsertLiveToolCall(
          toolCalls,
          chunk.id,
          typeof chunk.name === 'string' ? chunk.name : undefined,
          typeof chunk.argumentsDelta === 'string' ? chunk.argumentsDelta : '',
        )
      } else if (chunk.type === 'block-end' && chunk.block !== null && typeof chunk.block === 'object') {
        const blk = chunk.block as { type?: unknown; id?: unknown; name?: unknown; arguments?: unknown; text?: unknown }
        if (blk.type === 'tool-call' && typeof blk.id === 'string') {
          toolCalls ??= []
          upsertLiveToolCall(
            toolCalls,
            blk.id,
            typeof blk.name === 'string' ? blk.name : undefined,
            typeof blk.arguments === 'string' ? blk.arguments : '',
            true,
          )
        } else if (blk.type === 'text' && text === '' && typeof blk.text === 'string') {
          text = blk.text
        } else if (blk.type === 'reasoning' && reasoning === '' && typeof blk.text === 'string') {
          reasoning = blk.text
        }
      }
    }

    const failure = state.failure ?? failureOfStreamChunk(chunk)
    return {
      startedAfterSeq: state.startedAfterSeq,
      text,
      ...reasoning === '' ? {} : { reasoning },
      ...toolCalls === undefined || toolCalls.length === 0 ? {} : { toolCalls },
      ...failure === undefined ? {} : { failure },
    }
  }
  // `end`: a committed attempt is followed by its durable message/attempt event,
  // which will replace the live row; an abandoned one never gets one.
  return frame.outcome.kind === 'abandoned' ? null : state
}

/**
 * Fold one history page into the current answer text: every settled assistant
 * message (in order) plus the in-flight chunk deltas that follow the last
 * settled message. (Legacy single-string form; transcriptOf is preferred.)
 */
export function answerTextOf(events: readonly SidebarqaHistoryEntry[]): string {
  return transcriptOf(events)
    .filter(message => message.role === 'assistant' && message.failure === undefined)
    .map(message => message.text)
    .filter(text => text !== '')
    .join('\n\n')
}

/** Whether the history feed contains a finished answering turn. */
export function hasTurnEnded(events: readonly SidebarqaHistoryEntry[]): boolean {
  return events.some(entry => entry.event.type === 'turn/end')
}

/** Whether a turn finished strictly after `minSeq` (used for live turn tracking). */
export function hasTurnEndedAfter(events: readonly SidebarqaHistoryEntry[], minSeq: number): boolean {
  return events.some(entry => entry.event.type === 'turn/end' && entry.event.seq > minSeq)
}

/** Whether a human user message landed strictly after `minSeq` (clears optimistic prompt). */
export function hasUserMessageAfter(events: readonly SidebarqaHistoryEntry[], minSeq: number): boolean {
  return events.some(entry =>
    entry.event.type === 'user/message'
    && entry.event.seq > minSeq
    && textOfUserMessage(entry.event).trim() !== '',
  )
}

/**
 * Extract a concise 1-line summary of reasoning text for collapsed display
 * (latest completed paragraph first line while streaming, else first line).
 */
export function reasoningPreviewLine(reasoning: string, streaming: boolean): string {
  const cleaned = reasoning.trim()
  if (cleaned === '') return ''
  let summary = ''
  if (streaming) {
    let start = 0
    const sep = /\r?\n(?:[\t ]*\r?\n)+/g
    while (true) {
      const next = sep.exec(cleaned)
      const end = next === null ? cleaned.length : next.index + next[0].indexOf('\n')
      const nl = cleaned.indexOf('\n', start)
      if (nl !== -1 && nl <= end) {
        const line = cleaned.slice(start, nl).trim()
        if (line !== '') summary = line
      }
      if (next === null) break
      start = next.index + next[0].length
    }
  }
  if (summary === '') {
    const nl = cleaned.indexOf('\n')
    summary = (nl === -1 ? cleaned : cleaned.slice(0, nl)).trim()
  }
  return summary.replaceAll('**', '')
}
