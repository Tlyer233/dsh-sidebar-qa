/**
 * Host-side durable follow-up lineage store + automatic recovery of orphaned
 * `❓` follow-up sessions from DSH's session corpus (`ctx.sessionQuery`).
 *
 * Storing `parent -> children` only in browser `localStorage` loses follow-up
 * history across ports, origins, WebViews (e.g. DSH Review vs browser tabs), or
 * cleared storage, even though every `❓` session remains on the DSH host.
 *
 * This module persists the authoritative lineage graph under
 * `$DSH_HOME/plugins/dsh-sidebar-qa/lineage.json` (with `removedIds` tombstones
 * so deleted entries stay hidden) and reconstructs any legacy unlinked `❓`
 * sessions by matching their `<quoted_context>` and `【近期对话】` context
 * against candidate sessions in the same working directory.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type {
  SidebarqaSessionQueryService,
  SidebarqaSessionRecord,
  SidebarqaSurfaceEvent,
} from './context-types.ts'
import {
  PROMPTS,
} from './prompt-locale.ts'
import { extractSegments } from './summarize.ts'

/** Follow-up session title prefix produced by `followUpTitle`. */
export const FOLLOWUP_TITLE_PREFIX = '❓'

const INTRO_PREFIXES = [
  PROMPTS.zh.followUpIntro.split('\n')[0] ?? '',
  PROMPTS.en.followUpIntro.split('\n')[0] ?? '',
].filter(Boolean)

const RECENT_MARKERS = [PROMPTS.zh.sectionRecent, PROMPTS.en.sectionRecent]

const ROLE_PREFIXES = [
  PROMPTS.zh.roleUser,
  PROMPTS.zh.roleAssistant,
  PROMPTS.en.roleUser,
  PROMPTS.en.roleAssistant,
]

/** Durable host file shape. */
export interface PersistedLineageState {
  version: 1
  parentToChildren: Record<string, string[]>
  removedIds: string[]
}

/** Parsed follow-up prompt clues used to recover unlinked parent sessions. */
export interface FollowUpPromptClues {
  quote: string
  turns: string[]
}

export interface RecoverOptions {
  hintChildIds?: readonly string[]
  inspectedNonFollowUps?: Set<string>
}

/** Resolve the DSH data root directory (`$DSH_HOME` or `~/.dsh`). */
export function dshHomeDir(): string {
  const env = process.env.DSH_HOME?.trim()
  return env !== undefined && env !== '' ? env : join(homedir(), '.dsh')
}

/** Default on-disk path for the persisted follow-up lineage graph. */
export function defaultLineagePath(): string {
  return join(dshHomeDir(), 'plugins', 'dsh-sidebar-qa', 'lineage.json')
}

function emptyState(): PersistedLineageState {
  return { version: 1, parentToChildren: {}, removedIds: [] }
}

/** Reverse map `child -> parent` built defensively. */
export function reverseParentMap(map: Readonly<Record<string, readonly string[]>>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [parentId, children] of Object.entries(map)) {
    for (const childId of children) {
      if (out[childId] === undefined) out[childId] = parentId
    }
  }
  return out
}

/** True when linking `parentId -> childId` would create a cycle. */
function wouldCycle(
  reverse: Readonly<Record<string, string>>,
  parentId: string,
  childId: string,
): boolean {
  let current: string | undefined = parentId
  const seen = new Set<string>()
  while (current !== undefined && !seen.has(current)) {
    if (current === childId) return true
    seen.add(current)
    current = reverse[current]
  }
  return false
}

/** Normalize a raw map record (drop non-arrays, non-strings, dupes, self-edges). */
export function sanitizeParentMap(raw: unknown): Record<string, string[]> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return mergeParentMaps({}, raw as Record<string, unknown>)
}

/**
 * Merge `incoming` parent→children edges into `base` without overwriting
 * existing parent assignments, duplicating child ids, creating cycles, or
 * resurrecting tombstoned `removedIds`.
 */
export function mergeParentMaps(
  base: Readonly<Record<string, readonly string[]>>,
  incoming: Readonly<Record<string, unknown>>,
  removedIds: ReadonlySet<string> = new Set(),
): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const [parentId, children] of Object.entries(base)) {
    if (parentId === '' || !Array.isArray(children)) continue
    out[parentId] = children.filter((id): id is string => typeof id === 'string' && id !== '' && id !== parentId)
  }
  const reverse = reverseParentMap(out)

  for (const [parentId, rawChildren] of Object.entries(incoming)) {
    if (parentId === '' || !Array.isArray(rawChildren)) continue
    for (const rawChild of rawChildren) {
      if (typeof rawChild !== 'string' || rawChild === '' || rawChild === parentId) continue
      if (removedIds.has(rawChild)) continue
      if (reverse[rawChild] !== undefined) continue
      if (wouldCycle(reverse, parentId, rawChild)) continue
      const existing = out[parentId] ?? []
      out[parentId] = [...existing, rawChild]
      reverse[rawChild] = parentId
    }
  }
  return out
}

/**
 * Collect `root` and every reachable descendant in `map` (cycle-safe).
 */
function collectSubtreeIds(map: Readonly<Record<string, readonly string[]>>, root: string): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  const queue = [root]
  while (queue.length > 0) {
    const id = queue.shift() as string
    if (seen.has(id)) continue
    seen.add(id)
    result.push(id)
    for (const child of map[id] ?? []) {
      if (!seen.has(child)) queue.push(child)
    }
  }
  return result
}

/** Record `parentId -> childId` in memory, clearing any tombstone on `childId`. */
export function addEdgeToState(
  state: PersistedLineageState,
  parentId: string,
  childId: string,
): { state: PersistedLineageState; changed: boolean } {
  if (parentId === '' || childId === '' || parentId === childId) {
    return { state, changed: false }
  }
  const removedSet = new Set(state.removedIds)
  const hadTombstone = removedSet.delete(childId)
  const merged = mergeParentMaps(state.parentToChildren, { [parentId]: [childId] }, removedSet)
  const changed = hadTombstone || (merged[parentId]?.length ?? 0) !== (state.parentToChildren[parentId]?.length ?? 0)
  if (!changed) return { state, changed: false }
  return {
    state: { version: 1, parentToChildren: merged, removedIds: [...removedSet] },
    changed: true,
  }
}

/** Remove `sessionId` and its whole subtree, recording removed child ids as tombstones. */
export function removeSessionFromState(
  state: PersistedLineageState,
  sessionId: string,
): { state: PersistedLineageState; changed: boolean } {
  if (sessionId === '') return { state, changed: false }
  const reverse = reverseParentMap(state.parentToChildren)
  const known = state.parentToChildren[sessionId] !== undefined || reverse[sessionId] !== undefined
  if (!known) return { state, changed: false }

  const subtree = collectSubtreeIds(state.parentToChildren, sessionId)
  const dropped = new Set(subtree)
  const nextMap: Record<string, string[]> = {}
  for (const [parentId, children] of Object.entries(state.parentToChildren)) {
    if (dropped.has(parentId)) continue
    nextMap[parentId] = children.filter(child => !dropped.has(child))
  }
  const nextRemoved = new Set(state.removedIds)
  for (const id of subtree) {
    if (reverse[id] !== undefined || id === sessionId) nextRemoved.add(id)
  }
  return {
    state: { version: 1, parentToChildren: nextMap, removedIds: [...nextRemoved] },
    changed: true,
  }
}

/** Load the persisted lineage state from disk, tolerating missing or invalid files. */
export function loadLineageState(filePath: string = defaultLineagePath()): PersistedLineageState {
  try {
    if (!existsSync(filePath)) return emptyState()
    const raw = readFileSync(filePath, 'utf8')
    if (raw.trim() === '') return emptyState()
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return emptyState()
    const record = parsed as { parentToChildren?: unknown; removedIds?: unknown }
    const removedIds = Array.isArray(record.removedIds)
      ? record.removedIds.filter((item): item is string => typeof item === 'string' && item !== '')
      : []
    const parentToChildren = mergeParentMaps({}, (record.parentToChildren ?? {}) as Record<string, unknown>, new Set(removedIds))
    return { version: 1, parentToChildren, removedIds }
  } catch {
    return emptyState()
  }
}

/** Persist lineage state atomically (best-effort; directory created on demand). */
export function saveLineageState(state: PersistedLineageState, filePath: string = defaultLineagePath()): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  writeFileSync(tmpPath, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  renameSync(tmpPath, filePath)
}

function unescapeXmlSimple(input: string): string {
  return input
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

/**
 * Strip lightweight inline markdown delimiters and collapse whitespace so quotes
 * copied from rendered DOM match the raw markdown stored on the parent surface.
 */
export function normalizeForMatch(input: string): string {
  return input
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Extract `<quoted_context>` and `【近期对话】` / `[Recent turns]` snippets from
 * a follow-up session's opening user prompt, or return `null` if the message is
 * not a `dsh-sidebar-qa` follow-up prompt.
 */
export function parseFollowUpPromptClues(text: string): FollowUpPromptClues | null {
  const isIntro = INTRO_PREFIXES.some(prefix => text.startsWith(prefix))
  // Anchor `<quoted_context>` to start-of-line so the mention inside `followUpIntro`
  // ("见 <quoted_context> 块" / "see the <quoted_context> block") is never matched.
  const quoteMatch = text.match(/^<quoted_context\b[^>]*>\r?\n?([\s\S]*?)\r?\n?<\/quoted_context>/m)
  if (!isIntro && quoteMatch === null) return null

  let quote = quoteMatch?.[1] !== undefined ? unescapeXmlSimple(quoteMatch[1]).trim() : ''
  if (quote.endsWith('…') && quote.length >= 1900) quote = quote.slice(0, -1)

  const marker = RECENT_MARKERS.find(m => text.includes(m))
  const turns: string[] = []
  if (marker !== undefined) {
    const start = text.indexOf(marker) + marker.length
    const endTag = quoteMatch?.index !== undefined && quoteMatch.index > start ? quoteMatch.index : text.length
    const section = text.slice(start, endTag)
    for (const rawLine of section.split('\n')) {
      let line = rawLine.trim()
      for (const prefix of ROLE_PREFIXES) {
        if (line.startsWith(prefix)) {
          line = line.slice(prefix.length).trim()
          break
        }
      }
      const clean = line.endsWith('…') && line.length >= 380 ? line.slice(0, -1) : line
      if (clean.length >= 8) turns.push(clean)
    }
  }

  return { quote, turns }
}

/** Extract the user's question text from a follow-up prompt (empty when none). */
function questionPartOfFollowUpPrompt(text: string): string {
  for (const label of [PROMPTS.zh.questionLabel, PROMPTS.en.questionLabel]) {
    const idx = text.lastIndexOf(`\n${label}`)
    if (idx >= 0) return text.slice(idx + 1 + label.length).trim()
    if (text.startsWith(label)) return text.slice(label.length).trim()
  }
  return ''
}

/**
 * Genuine conversation segments of a candidate parent session: keeps all
 * assistant replies and plain user questions, while stripping any echoed
 * `【主对话上下文】` / `<quoted_context>` wrapper from a side session's opening
 * prompt so sibling follow-ups cannot falsely steal each other's children.
 */
export function genuineParentSegments(events: readonly SidebarqaSurfaceEvent[]): string[] {
  const out: string[] = []
  for (const seg of extractSegments(events)) {
    if (seg.role === 'user' && parseFollowUpPromptClues(seg.text) !== null) {
      const q = questionPartOfFollowUpPrompt(seg.text)
      if (q !== '') out.push(q)
      continue
    }
    out.push(seg.text)
  }
  return out
}

/** Find a follow-up session's OWN opening prompt clues from its surface events. */
export function extractFollowUpCluesFromEvents(events: readonly SidebarqaSurfaceEvent[]): FollowUpPromptClues | null {
  let latest: FollowUpPromptClues | null = null
  for (const segment of extractSegments(events)) {
    if (segment.role !== 'user') continue
    const clues = parseFollowUpPromptClues(segment.text)
    if (clues !== null) latest = clues
  }
  return latest
}

/**
 * Score how strongly a candidate parent's surface segments match the child's
 * follow-up prompt clues. Higher scores indicate a tighter match.
 */
export function scoreParentCandidate(
  parentSegments: readonly string[],
  clues: FollowUpPromptClues,
): { matched: boolean; score: number } {
  const normSegments = parentSegments.map(normalizeForMatch).filter(s => s !== '')
  if (normSegments.length === 0) return { matched: false, score: 0 }

  const normQuote = normalizeForMatch(clues.quote)
  const quoteMatched = normQuote !== '' && normSegments.some(seg => seg.includes(normQuote))

  let turnMatches = 0
  for (const turn of clues.turns) {
    const normTurn = normalizeForMatch(turn)
    if (normTurn.length < 8) continue
    const probe = normTurn.slice(0, 120)
    if (normSegments.some(seg => seg.includes(probe))) {
      turnMatches += 1
    }
  }

  // Strong corroboration rules:
  // - Non-empty quote matched + either recent turn confirmation or long quote
  //   (or child had no turns recorded, e.g. blank context) -> match.
  // - Empty quote (direct question from panel) + >=1 recent turn match -> match.
  if (quoteMatched) {
    if (clues.turns.length === 0 || turnMatches > 0 || normQuote.length >= 10) {
      return { matched: true, score: 1000 + turnMatches * 100 + Math.min(normQuote.length, 200) }
    }
  }
  if (normQuote === '' && turnMatches >= 1) {
    return { matched: true, score: 500 + turnMatches * 100 }
  }
  return { matched: false, score: 0 }
}

/**
 * Best-effort host recovery for orphaned `❓` follow-up sessions created before
 * host persistence existed (or from another browser/origin).
 */
export async function recoverOrphanedFollowUps(
  sessionQuery: SidebarqaSessionQueryService | undefined,
  state: PersistedLineageState,
  options: RecoverOptions = {},
): Promise<{ state: PersistedLineageState; recovered: boolean }> {
  if (
    sessionQuery === undefined
    || typeof sessionQuery.listSessions !== 'function'
    || typeof sessionQuery.readSurface !== 'function'
  ) {
    return { state, recovered: false }
  }

  let records: SidebarqaSessionRecord[]
  try {
    records = await sessionQuery.listSessions()
  } catch {
    return { state, recovered: false }
  }

  const byId = new Map<string, SidebarqaSessionRecord>()
  for (const record of records) {
    byId.set(record.header.id, record)
  }

  const existingChildren = new Set(Object.keys(reverseParentMap(state.parentToChildren)))
  const removed = new Set(state.removedIds)
  const inspectedNonFollowUps = options.inspectedNonFollowUps ?? new Set<string>()
  const hintSet = new Set(options.hintChildIds ?? [])

  const candidateIds: string[] = []
  const needsTitleScan: string[] = []
  for (const record of records) {
    const id = record.header.id
    if (existingChildren.has(id) || removed.has(id) || inspectedNonFollowUps.has(id)) continue
    if (record.formatStatus === 'migration-required') continue
    if (hintSet.has(id) || record.header.origin === 'side') {
      candidateIds.push(id)
    } else if (options.hintChildIds === undefined) {
      needsTitleScan.push(id)
    }
  }

  // Only fall back to scanning all session titles when caller omitted hints AND
  // the corpus is small (e.g. unit tests); on large corpora the client passes
  // `candidateChildIds` derived in-memory from `ctx.sessions.list`.
  if (
    options.hintChildIds === undefined
    && needsTitleScan.length > 0
    && needsTitleScan.length <= 50
    && typeof sessionQuery.readTitleSnapshots === 'function'
  ) {
    try {
      const titles = await sessionQuery.readTitleSnapshots(needsTitleScan)
      for (const item of titles) {
        if (item.status !== 'fulfilled') continue
        const id = item.value.session.id
        const title = item.value.title?.title ?? ''
        if (title.startsWith(FOLLOWUP_TITLE_PREFIX)) {
          candidateIds.push(id)
        } else {
          inspectedNonFollowUps.add(id)
        }
      }
    } catch {
      // Ignore title snapshot failures; hint-based recovery still proceeds.
    }
  }

  if (candidateIds.length === 0) return { state, recovered: false }

  // Sort ascending by creation time so restored children preserve creation order.
  candidateIds.sort((a, b) => (byId.get(a)?.header.createdAt ?? 0) - (byId.get(b)?.header.createdAt ?? 0))

  const parentSegmentsCache = new Map<string, string[]>()
  const loadSegments = async (sessionId: string): Promise<string[]> => {
    const cached = parentSegmentsCache.get(sessionId)
    if (cached !== undefined) return cached
    try {
      const surface = await sessionQuery.readSurface(sessionId)
      const segments = genuineParentSegments(surface.events)
      parentSegmentsCache.set(sessionId, segments)
      return segments
    } catch {
      parentSegmentsCache.set(sessionId, [])
      return []
    }
  }

  let nextState = state
  let recoveredAny = false

  for (const childId of candidateIds) {
    const childRecord = byId.get(childId)
    if (childRecord === undefined) continue

    let childEvents: SidebarqaSurfaceEvent[]
    try {
      childEvents = (await sessionQuery.readSurface(childId)).events
    } catch {
      continue
    }

    const clues = extractFollowUpCluesFromEvents(childEvents)
    if (clues === null && childRecord.header.origin !== 'side') {
      inspectedNonFollowUps.add(childId)
      continue
    }

    let matchedParent: string | undefined

    // 1. Direct parent header (inherit / fork children when parentSession exists).
    const headerParent = childRecord.header.parentSession
    if (headerParent !== undefined && headerParent !== childId && byId.has(headerParent)) {
      matchedParent = headerParent
    }

    // 2. Context-matched parent among sessions in the same working directory.
    if (matchedParent === undefined && clues !== null) {
      const childCreated = childRecord.header.createdAt ?? Number.MAX_SAFE_INTEGER
      const childCwd = childRecord.header.cwd
      const candidates = records
        .filter((rec) => {
          if (rec.header.id === childId) return false
          if (rec.formatStatus === 'migration-required') return false
          const created = rec.header.createdAt ?? 0
          if (created > childCreated) return false
          if (childCwd !== undefined && childCwd !== '') return rec.header.cwd === childCwd
          return true
        })
        .sort((a, b) => (b.header.createdAt ?? 0) - (a.header.createdAt ?? 0))
        .slice(0, 40)

      let bestScore = 0
      let bestCreated = -1
      for (const candidate of candidates) {
        const segs = await loadSegments(candidate.header.id)
        const scored = scoreParentCandidate(segs, clues)
        if (!scored.matched) continue
        const candCreated = candidate.header.createdAt ?? 0
        if (scored.score > bestScore || (scored.score === bestScore && candCreated > bestCreated)) {
          bestScore = scored.score
          bestCreated = candCreated
          matchedParent = candidate.header.id
        }
        // High-confidence quote + recent-turn match in same cwd: stop early.
        if (bestScore >= 1100) break
      }
    }

    if (matchedParent !== undefined) {
      const added = addEdgeToState(nextState, matchedParent, childId)
      if (added.changed) {
        nextState = added.state
        recoveredAny = true
      }
    }
  }

  return { state: nextState, recovered: recoveredAny }
}
