/**
 * Workspace scoping for the 追问记录 (history) tab: pure helpers that resolve
 * the workspace owning the current session and restrict the parent→children
 * tree to that workspace's sessions. Zero dependencies, unit-tested.
 *
 * The workspace membership source is the client `workspaces` service list
 * (the same feed the DSH runtime uses to scope new-session creation — see
 * `startSession` in @deepseek-ai/dsh-client-runtime's workspaces service):
 * every workspace row carries the ordered `sessionIds` it accounts for, and
 * the "current workspace" is the workspace whose `sessionIds` contains the
 * currently active session. A 追问 (follow-up) session is always created in
 * its parent's workspace, so a whole tree lives in exactly one workspace —
 * filtering on either end of an edge keeps that invariant.
 *
 * It is also the home of the two stale-session rules this plugin has: the
 * history tab's row LABEL ({@link sessionStatus}, which may call an absent
 * session deleted straight away) and the ask panel's follow-up AVAILABILITY
 * ({@link followUpAvailability}, which must not disable a chip the feed has
 * simply not hydrated yet).
 */
import type { SidebarqaWorkspaceView } from '../context-types.ts'

/** The workspace owning a session (undefined when the session is ungrouped). */
export function workspaceOwningSession(
  workspaces: readonly SidebarqaWorkspaceView[],
  sessionId: string,
): SidebarqaWorkspaceView | undefined {
  return workspaces.find(workspace => workspace.sessionIds.includes(sessionId))
}

/**
 * Restrict a parent→children history tree to one workspace: keep only edges
 * whose parent AND child are in the allowed set. A parent outside the set is
 * dropped with its whole subtree (its follow-ups share its workspace); a
 * parent inside the set keeps only its in-workspace children (an empty
 * children list renders the parent as a leaf row).
 */
export function filterHistoryToWorkspace(
  parentToChildren: Record<string, string[]>,
  allowedSessionIds: ReadonlySet<string>,
): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const [parentId, children] of Object.entries(parentToChildren)) {
    if (!allowedSessionIds.has(parentId)) continue
    out[parentId] = children.filter(child => allowedSessionIds.has(child))
  }
  return out
}

/**
 * Expand a workspace's explicit `sessionIds` with any unowned descendants in
 * `parentToChildren` whose parent/root belongs to `currentWorkspace` (so
 * forked or host-recovered follow-ups still show up under their workspace).
 */
export function workspaceAllowedSessionIds(
  workspaces: readonly SidebarqaWorkspaceView[],
  currentWorkspace: SidebarqaWorkspaceView,
  parentToChildren: Readonly<Record<string, readonly string[]>>,
): Set<string> {
  const allowed = new Set<string>(currentWorkspace.sessionIds)
  const claimedElsewhere = new Set<string>()
  for (const ws of workspaces) {
    if (ws.workspaceId === currentWorkspace.workspaceId) continue
    for (const sid of ws.sessionIds) {
      if (!allowed.has(sid)) claimedElsewhere.add(sid)
    }
  }
  const queue = [...allowed]
  while (queue.length > 0) {
    const parentId = queue.shift() as string
    for (const childId of parentToChildren[parentId] ?? []) {
      if (allowed.has(childId) || claimedElsewhere.has(childId)) continue
      allowed.add(childId)
      queue.push(childId)
    }
  }
  return allowed
}

/**
 * The tree roots: parents that are not themselves a child in the map. Recompute
 * this on the FILTERED map — a child whose parent was filtered out must not
 * resurface as a root (it belongs to another workspace's subtree).
 */
export function rootsOf(parentToChildren: Record<string, string[]>): string[] {
  const childSet = new Set<string>()
  for (const children of Object.values(parentToChildren)) {
    for (const child of children) childSet.add(child)
  }
  return Object.keys(parentToChildren).filter(id => !childSet.has(id))
}

/**
 * The most recent activity (`updatedAt`) across a node and its whole subtree —
 * the "最近访问时间" of one conversation group. Returns undefined when no
 * session in the subtree has a timestamp yet (e.g. still hydrating). A visited
 * set guards against a corrupted map forming a cycle.
 */
export function subtreeLatestUpdatedAt(
  id: string,
  parentToChildren: Readonly<Record<string, readonly string[]>>,
  updatedAtOf: (sessionId: string) => number | undefined,
): number | undefined {
  const seen = new Set<string>()
  const visit = (sessionId: string): number | undefined => {
    if (seen.has(sessionId)) return undefined
    seen.add(sessionId)
    let latest = updatedAtOf(sessionId)
    for (const child of parentToChildren[sessionId] ?? []) {
      const childLatest = visit(child)
      if (childLatest !== undefined && (latest === undefined || childLatest > latest)) latest = childLatest
    }
    return latest
  }
  return visit(id)
}

// ────────────────────────────────────────────────────────────────────────────
// Stale-row detection & pruning (archived / deleted sessions)
// ────────────────────────────────────────────────────────────────────────────

/** A session's life state as far as the 追问记录 tree can observe it. */
export type SessionStatus = 'live' | 'archived' | 'gone'

/**
 * Classify one session id:
 * - `archived` — in the registry-global archive set (a DSH-side archive
 *   hides it from every workspace's `sessionIds`, but its mapping row here
 *   survives until pruned; check this FIRST so an archived id is never
 *   misread as deleted while the session feed still lists it);
 * - `gone` — absent from the session feed and not archived (deleted, or the
 *   feed has not hydrated it yet);
 * - `live` — present in the session feed and not archived.
 */
export function sessionStatus(
  sessionId: string,
  byId: Readonly<Record<string, unknown>>,
  archivedSessionIds: ReadonlySet<string>,
): SessionStatus {
  if (archivedSessionIds.has(sessionId)) return 'archived'
  if (byId[sessionId] === undefined) return 'gone'
  return 'live'
}

/**
 * Only permanently absent (`gone`) sessions offer manual removal from lineage;
 * `archived` sessions stay marked so un-archiving in DSH stays consistent.
 */
export function canRemoveSessionStatus(status: SessionStatus): boolean {
  return status === 'gone'
}

// ────────────────────────────────────────────────────────────────────────────
// Follow-up availability (the 追问 panel's switcher)
// ────────────────────────────────────────────────────────────────────────────

/**
 * How reachable one of the 追问 panel's own follow-ups is.
 *
 * Deliberately NOT {@link SessionStatus}: a history ROW may label an absent
 * session "已删除" the moment the feed does not list it, because a label is
 * harmless. The ask panel would instead DISABLE a chip and REFUSE to follow it,
 * so an id the feed merely has not hydrated yet (the list arrives
 * asynchronously; `phase` is `pending` before the first pull) must stay usable —
 * hence `unknown`, which behaves like `live`.
 */
export type FollowUpAvailability = 'live' | 'archived' | 'deleted' | 'unknown'

/**
 * Classify one follow-up for the ask panel: archived (a definitive host fact —
 * the archive set is registry-global and arrives whole), live (listed),
 * deleted (absent from a READY feed), or unknown (absent while the feed is still
 * hydrating, which is not a verdict).
 * @param sessionId - the follow-up session id.
 * @param byId - the session feed's rows.
 * @param archivedSessionIds - the registry-global archive set.
 * @param feedReady - whether the session feed finished its first pull.
 * @returns the availability.
 */
export function followUpAvailability(
  sessionId: string,
  byId: Readonly<Record<string, unknown>>,
  archivedSessionIds: ReadonlySet<string>,
  feedReady: boolean,
): FollowUpAvailability {
  if (archivedSessionIds.has(sessionId)) return 'archived'
  if (byId[sessionId] !== undefined) return 'live'
  return feedReady ? 'deleted' : 'unknown'
}

/**
 * Whether the panel may FOLLOW (read the transcript of, continue, retitle) a
 * follow-up in this state. Archived and deleted sessions cannot be read at all,
 * so selecting one would only ever show an empty conversation.
 * @param availability - the classification from {@link followUpAvailability}.
 * @returns whether the follow-up is followable.
 */
export function isFollowable(availability: FollowUpAvailability): boolean {
  return availability !== 'archived' && availability !== 'deleted'
}

/** Only deleted follow-ups may be removed from lineage (archived ones can be unarchived). */
export function canRemoveAvailability(availability: FollowUpAvailability): boolean {
  return availability === 'deleted'
}

interface SessionActivityRow {
  readonly running?: unknown
  readonly updatedAt?: unknown
}

function updatedAtOfRow(row: unknown): number | undefined {
  if (row === null || typeof row !== 'object') return undefined
  const value = (row as SessionActivityRow).updatedAt
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function isRunningRow(row: unknown): boolean {
  if (row === null || typeof row !== 'object') return false
  return (row as SessionActivityRow).running === true
}

function subtreeAnyRunning(
  id: string,
  parentToChildren: Readonly<Record<string, readonly string[]>>,
  byId: Readonly<Record<string, unknown>>,
): boolean {
  const seen = new Set<string>()
  const stack = [id]
  while (stack.length > 0) {
    const current = stack.pop() as string
    if (seen.has(current)) continue
    seen.add(current)
    if (isRunningRow(byId[current])) return true
    for (const child of parentToChildren[current] ?? []) stack.push(child)
  }
  return false
}

/**
 * The follow-up the panel selects by default: the most recently active one
 * (running first, then highest `updatedAt`, breaking ties by latest creation
 * order) that can actually be followed, or null. Never the newest at any cost —
 * defaulting onto an archived session is how the panel used to open onto a
 * conversation it could not read.
 * @param children - the session's follow-ups, in creation order.
 * @param byId - the session feed's rows.
 * @param archivedSessionIds - the registry-global archive set.
 * @param feedReady - whether the session feed finished its first pull.
 * @param parentToChildren - optional lineage map to include nested child activity.
 * @returns the id to select, or null when none is followable.
 */
export function lastFollowableFollowUp(
  children: readonly string[],
  byId: Readonly<Record<string, unknown>>,
  archivedSessionIds: ReadonlySet<string>,
  feedReady: boolean,
  parentToChildren: Readonly<Record<string, readonly string[]>> = {},
): string | null {
  let bestId: string | null = null
  let bestRunning = false
  let bestActivity = -1

  for (let index = children.length - 1; index >= 0; index -= 1) {
    const id = children[index]
    if (id === undefined) continue
    if (!isFollowable(followUpAvailability(id, byId, archivedSessionIds, feedReady))) continue

    const running = subtreeAnyRunning(id, parentToChildren, byId)
    const activity = subtreeLatestUpdatedAt(id, parentToChildren, sid => updatedAtOfRow(byId[sid])) ?? -1

    if (bestId === null) {
      bestId = id
      bestRunning = running
      bestActivity = activity
      continue
    }
    if (running !== bestRunning) {
      if (running) {
        bestId = id
        bestRunning = true
        bestActivity = activity
      }
      continue
    }
    if (activity > bestActivity) {
      bestId = id
      bestActivity = activity
    }
  }
  return bestId
}

/**
 * The ids of one node plus its whole subtree (root included). Iterative DFS
 * with a visited set, so a corrupted map forming a cycle terminates.
 */
export function subtreeIds(
  parentToChildren: Record<string, string[]>,
  rootId: string,
): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const stack = [rootId]
  while (stack.length > 0) {
    const current = stack.pop() as string
    if (seen.has(current)) continue
    seen.add(current)
    out.push(current)
    for (const child of parentToChildren[current] ?? []) stack.push(child)
  }
  return out
}

/**
 * A new parent→children map with one subtree removed:
 * - the subtree's own keys are deleted (its descendants must not resurface
 *   as roots once their ancestor row is pruned);
 * - every remaining parent's children list drops any id inside the subtree
 *   (covers both the removed root and dangling references to removed
 *   descendants from a corrupted map).
 * Unknown ids return the input map unchanged.
 */
export function removeSubtree(
  parentToChildren: Record<string, string[]>,
  rootId: string,
): Record<string, string[]> {
  const removed = new Set(subtreeIds(parentToChildren, rootId))
  const out: Record<string, string[]> = {}
  let changed = false
  for (const [parentId, children] of Object.entries(parentToChildren)) {
    if (removed.has(parentId)) {
      changed = true
      continue
    }
    const kept = children.filter(child => !removed.has(child))
    if (kept.length !== children.length) changed = true
    out[parentId] = kept
  }
  return changed ? out : parentToChildren
}
