import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { apply } from '../src/index.ts'
import type { SidebarqaSessionQueryService } from '../src/context-types.ts'
import { addEdgeToState, extractFollowUpCluesFromEvents, loadLineageState, mergeParentMaps, parseFollowUpPromptClues, recoverOrphanedFollowUps, removeSessionFromState, saveLineageState, scoreParentCandidate } from '../src/lineage.ts'
import { PROMPTS } from '../src/prompt-locale.ts'

describe('host lineage persistence & recovery', () => {
  let tempRoot: string
  let prevDshHome: string | undefined

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'sidebarqa-lineage-'))
    prevDshHome = process.env.DSH_HOME
    process.env.DSH_HOME = tempRoot
  })

  afterEach(() => {
    if (prevDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevDshHome
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('persists addEdge / removeSession atomically and enforces tombstones on merge', () => {
    const filePath = join(tempRoot, 'plugins', 'dsh-sidebar-qa', 'lineage.json')
    let state = loadLineageState(filePath)
    expect(state).toEqual({ version: 1, parentToChildren: {}, removedIds: [] })

    state = addEdgeToState(state, 'main1', 'side1').state
    state = addEdgeToState(state, 'main1', 'side2').state
    state = addEdgeToState(state, 'side1', 'nested1').state
    saveLineageState(state, filePath)

    const loaded = loadLineageState(filePath)
    expect(loaded.parentToChildren).toEqual({
      main1: ['side1', 'side2'],
      side1: ['nested1'],
    })

    const removed = removeSessionFromState(loaded, 'side1')
    expect(removed.changed).toBe(true)
    expect(removed.state.parentToChildren).toEqual({ main1: ['side2'] })
    expect(removed.state.removedIds).toContain('side1')
    expect(removed.state.removedIds).toContain('nested1')

    // Re-syncing stale browser seed must not resurrect tombstoned children
    const merged = mergeParentMaps(
      removed.state.parentToChildren,
      { main1: ['side1', 'side3'] },
      new Set(removed.state.removedIds),
    )
    expect(merged).toEqual({ main1: ['side2', 'side3'] })
  })

  it('rejects self-parenting and cycles when merging maps', () => {
    const merged = mergeParentMaps(
      { a: ['b'], b: ['c'] },
      { c: ['a'], b: ['b'], d: ['c'] },
    )
    expect(merged).toEqual({ a: ['b'], b: ['c'] })
  })

  it('parses zh/en follow-up prompts with full followUpIntro and matches Markdown-formatted parent text', () => {
    const prompt = [
      PROMPTS.zh.followUpIntro,
      '【主对话上下文】',
      '【近期对话】',
      '用户：不要调用联网工具, 告诉我DeepSeek最新模型是什么?',
      '助手：不联网，我只能凭已有信息回答：本会话使用的模型是 `deepseek-v4.1-flash`（面向编码的 fast 档位）。',
      '<quoted_context source="agent-history" label="Agent 回复">',
      'deepseek-v4.1-flash（',
      '</quoted_context>',
      '问题：它说的这个具体是什么版本的',
    ].join('\n')

    const clues = parseFollowUpPromptClues(prompt)
    expect(clues).not.toBeNull()
    expect(clues?.quote).toBe('deepseek-v4.1-flash（')
    expect(clues?.turns.length).toBe(2)

    const match = scoreParentCandidate(
      ['本会话使用的模型是 `deepseek-v4.1-flash`（面向编码的 fast 档位）。'],
      clues!,
    )
    expect(match.matched).toBe(true)

    const nonMatch = scoreParentCandidate(['无关对话内容'], clues!)
    expect(nonMatch.matched).toBe(false)
  })

  it('extracts the session own opening prompt after an inherited seed', () => {
    const clues = extractFollowUpCluesFromEvents([
      {
        type: 'user/message',
        seq: 1,
        time: 100,
        data: { content: [{ type: 'text', text: 'This is a sidebar follow-up\n<quoted_context>\nold quote\n</quoted_context>\nQuestion: old' }] },
      },
      {
        type: 'user/message',
        seq: 5,
        time: 200,
        data: { content: [{ type: 'text', text: 'This is a sidebar follow-up\n<quoted_context>\nnew quote\n</quoted_context>\nQuestion: new' }] },
      },
    ])
    expect(clues?.quote).toBe('new quote')
  })

  it('recovers orphaned compressed & inherited follow-up sessions via sessionQuery', async () => {
    const surfaces: Record<string, { events: { type: string; seq: number; time: number; data: Record<string, unknown> }[] }> = {
      'session-main': {
        events: [
          { type: 'user/message', seq: 1, time: 1000, data: { content: [{ type: 'text', text: '描述 sunset.svg.png' }] } },
          { type: 'assistant/message', seq: 2, time: 1010, data: { message: { content: [{ type: 'text', text: '渐变天空由深蓝紫过渡到橙黄，本会话使用 `deepseek-v4.1-flash`（编码 fast 档）' }] } } },
        ],
      },
      'session-other': {
        events: [
          { type: 'user/message', seq: 1, time: 900, data: { content: [{ type: 'text', text: '别的工作区测试' }] } },
        ],
      },
      'session-q1': {
        events: [
          {
            type: 'user/message',
            seq: 10,
            time: 2000,
            data: {
              content: [{
                type: 'text',
                text: '这是一次「侧边栏追问」：...\n【近期对话】\n助手：渐变天空由深蓝紫过渡到橙黄，本会话使用 `deepseek-v4.1-flash`（编码 fast 档）\n<quoted_context>\n天空由深蓝紫过渡到橙黄\n</quoted_context>\n问题：总结一下',
              }],
            },
          },
        ],
      },
      'session-q2': {
        events: [
          {
            type: 'user/message',
            seq: 10,
            time: 3000,
            data: {
              content: [{
                type: 'text',
                text: '这是一次「侧边栏追问」：...\n【近期对话】\n助手：渐变天空由深蓝紫过渡到橙黄，本会话使用 `deepseek-v4.1-flash`（编码 fast 档）\n<quoted_context>\ndeepseek-v4.1-flash（\n</quoted_context>\n问题：是什么版本',
              }],
            },
          },
        ],
      },
      'session-q-fork': {
        events: [
          {
            type: 'user/message',
            seq: 20,
            time: 4000,
            data: { content: [{ type: 'text', text: '这是一次「侧边栏追问」：...\n<quoted_context>\n编码 fast 档\n</quoted_context>\n问题：fork' }] },
          },
        ],
      },
    }

    const sessionQuery: SidebarqaSessionQueryService = {
      readSurface: async (id) => ({
        session: { id },
        capturedThroughSeq: 99,
        events: surfaces[id]?.events ?? [],
      }),
      listSessions: async () => [
        { header: { id: 'session-main', createdAt: 1000, cwd: '/proj/a' } },
        { header: { id: 'session-other', createdAt: 900, cwd: '/proj/b' } },
        { header: { id: 'session-q1', createdAt: 2000, cwd: '/proj/a' } },
        { header: { id: 'session-q2', createdAt: 3000, cwd: '/proj/a' } },
        { header: { id: 'session-q-fork', createdAt: 4000, cwd: '/proj/a', parentSession: 'session-main' } },
      ],
      readTitleSnapshots: async (ids) => ids.map((id) => ({
        status: 'fulfilled' as const,
        value: {
          session: { id },
          title: { title: id.startsWith('session-q') ? '❓追问' : '主会话' },
        },
      })),
    }

    const res = await recoverOrphanedFollowUps(
      sessionQuery,
      { version: 1, parentToChildren: {}, removedIds: [] },
    )
    expect(res.recovered).toBe(true)
    expect(res.state.parentToChildren).toEqual({
      'session-main': ['session-q1', 'session-q2', 'session-q-fork'],
    })
  })

  it('serves lineage.get, lineage.add, lineage.remove routes on /sidebarqa/api', async () => {
    let handler: ((req: unknown, res: unknown) => Promise<void>) | undefined
    const ctx = {
      get: () => undefined,
      loader: { entries: () => [] },
      webServer: {
        register: (route: { handler: (req: unknown, res: unknown) => Promise<void> }) => {
          handler = route.handler
          return () => {}
        },
      },
      sessionQuery: {
        readSurface: async (id: string) => ({
          session: { id },
          capturedThroughSeq: 1,
          events: id === 'parent-1'
            ? [{ type: 'assistant/message', seq: 1, time: 100, data: { message: { content: [{ type: 'text', text: 'hello world from parent' }] } } }]
            : id === 'child-1'
              ? [{ type: 'user/message', seq: 2, time: 200, data: { content: [{ type: 'text', text: '这是一次「侧边栏追问」：\n<quoted_context>\nhello world from parent\n</quoted_context>\n问题：hi' }] } }]
              : [],
        }),
        listSessions: async () => [
          { header: { id: 'parent-1', createdAt: 100, cwd: '/repo' } },
          { header: { id: 'child-1', createdAt: 200, cwd: '/repo' } },
        ],
      },
      llm: { listProviders: () => [], listModels: async () => [], stream: async function* () {} },
      inject: () => {},
      effect: (fn: () => void) => { fn() },
    }
    apply(ctx as never)
    expect(handler).toBeDefined()

    const invoke = async (method: string, payload: object = {}) => {
      let status = 0
      let body = ''
      await handler!(
        {
          method: 'POST',
          url: `/sidebarqa/api/${method}`,
          headers: { host: '127.0.0.1' },
          async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(payload)) },
        },
        {
          writeHead: (code: number) => { status = code },
          end: (raw: string) => { body = raw },
        },
      )
      return { status, json: JSON.parse(body) as { ok: boolean; value: { parentToChildren: Record<string, string[]>; removedIds?: string[] } } }
    }

    const got = await invoke('lineage.get', { candidateChildIds: ['child-1'] })
    expect(got.status).toBe(200)
    expect(got.json.value.parentToChildren).toEqual({ 'parent-1': ['child-1'] })

    const added = await invoke('lineage.add', { parentSessionId: 'parent-1', childSessionId: 'child-2' })
    expect(added.json.value.parentToChildren).toEqual({ 'parent-1': ['child-1', 'child-2'] })

    const removed = await invoke('lineage.remove', { sessionId: 'child-1' })
    expect(removed.json.value.parentToChildren).toEqual({ 'parent-1': ['child-2'] })
    expect(removed.json.value.removedIds).toContain('child-1')

    // Removed child is never recovered again on subsequent lineage.get
    const gotAgain = await invoke('lineage.get', { candidateChildIds: ['child-1'] })
    expect(gotAgain.json.value.parentToChildren).toEqual({ 'parent-1': ['child-2'] })
  })
})
