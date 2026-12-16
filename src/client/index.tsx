/**
 * Client half of dsh-sidebar-qa:
 * - 「提问」 selection action injected into DSH's `conversation.chat.selection-actions` pill
 * - 「提问」 header tab injected beside 「对话」「轨迹」 via `conversation.session.header.utilities`
 * - Floating Q&A dialog rendered in DSH's `shell.overlay` layer
 * - Settings section in DSH's settings dialog
 *
 * ## Degradation
 *
 * Slot services (`slots`) and `locale` / `uiWorkspace` are deliberately NOT in
 * the cordis `inject` list: cordis has no optional-dependency form, so an
 * injected service a host does not provide parks this plugin's fiber and fails
 * the entire web boot. They are probed via `ctx.get` / `internal/service`.
 */
import type { Context } from '../context-types.ts'
import { createAskDialog } from './AskDialog.tsx'
import { EmbeddedConversationSlot } from './EmbeddedConversation.tsx'
import { createHeaderAskTab } from './HeaderAskTab.tsx'
import { createSelectionAskAction } from './SelectionAskAction.tsx'
import { installHeaderAskTab } from './header-slot.ts'
import { installAskOverlay } from './overlay-slot.ts'
import { installSelectionAction } from './selection-slot.ts'
import { installUserTextQuote } from './user-text-bridge.tsx'
import { sidebarqaApi } from './api.ts'
import { attachLocale, en, LOCALE_NS, t, zh } from './locales.ts'
import { attachModelsRemote } from './session-wire.ts'
import { createSidebarqaStore } from './store.ts'
import { resolveCurrentSessionId } from './current-session.ts'
import type { PendingQuote } from './store.ts'
import { ConfigSection } from './settings-section.tsx'
import { installSettingsSection } from './settings-slot.ts'

/**
 * Services required before mounting. `remote` is the typed client RPC service
 * and `remote.session` its session namespace — each generated namespace is its
 * own cordis service, so BOTH names must be injected before `ctx.remote.session`
 * may be touched.
 *
 * The sidebar and slot services are NOT here — `sidebarRightTabs`, `sidebarRight`,
 * `slots` — and neither are `locale`, `uiWorkspace` or `webRuntime`. Every
 * one of them is probed with `ctx.get` instead: cordis has no optional dependency,
 * and an injected service a host does not provide leaves the fiber PENDING, which
 * fails the whole web boot rather than skipping this plugin. See the module doc.
 */
export const inject = ['sessions', 'remote', 'remote.session', 'workspaces']

/**
 * This plugin's two sidebar tabs, in `sidebar-native.ts`'s terms.
 *
 * Each tab spells out `id` and `kind` separately on purpose. `id` is the
 * implementation identity DSH keys the body and the live-title seats by; `kind`
 * is the dispatch name `openTab` resolves. Deriving either from the other is what
 * once registered a type as `ask` and then opened `dsh-sidebar-qa:ask`.
 *
 * `icon` is the glyph the host's own chrome draws — the tab chip (through the
 * live title seat) and the guide capsule (`+`). Both fall back to something
 * generic without it (bare text / the guide's cube placeholder), so it is part of
 * the tab's identity, not decoration: these are the two glyphs the pre-native
 * registration used (`IconQuestionOutline` for 追问, `IconQueueOutline` for
 * 追问记录) and they are the host's own icon set, which the platform module table
 * already provides — no value import from another feature plugin.
 *
 * They are RESOLVED by name rather than imported, because the host renamed its
 * whole icon set in 0.1.7 (size suffix → weight suffix) and a named import of a
 * deleted export is `undefined` at render time. `primitives.ts` owns that rule and
 * the fallback chain; `undefined` here means "this host has no such glyph", which
 * the host itself renders as its placeholder.
 * @param store - the plugin's own store, merged into every panel's props.
 * @returns the tab descriptors.
 */
/**
 * Client plugin body.
 * @param ctx - the client cordis context (sessions, remote, workspaces, and slots).
 */
export function apply(ctx: Context): void {
  // An UNCONDITIONAL first line, on purpose: this is the one line that tells a
  // user whether the plugin's fiber activated at all. Everything below can fail
  // silently (a missing service parks the fiber before `apply` even runs, and a
  // parked fiber logs nothing), so without this there is no way to tell "the
  // plugin never ran" from "the plugin ran and registered nothing".
  console.info('[dsh-sidebar-qa] applied')

  // One store per activation (no module-level singletons — the official createXXX factory rule).
  const store = createSidebarqaStore()

  // Hydrate follow-up lineage from the DSH host store (plus automatic recovery
  // of any existing `❓` follow-up sessions when localStorage lacks them).
  let disposed = false
  let seedSynced = false
  const requestedCandidates = new Set<string>()
  const triggerLineageSync = (): void => {
    if (disposed) return
    const feed = ctx.sessions.list.getSnapshot()
    const snapshot = store.getSnapshot()
    const unlinkedFollowUps: string[] = []
    for (const [id, summary] of Object.entries(feed.byId)) {
      if (snapshot.childToParent[id] !== undefined) continue
      const title = summary.displayTitle || summary.title || ''
      if (title.startsWith('❓') && !requestedCandidates.has(id)) {
        unlinkedFollowUps.push(id)
      }
    }
    if (seedSynced && unlinkedFollowUps.length === 0) return
    seedSynced = true
    for (const id of unlinkedFollowUps) requestedCandidates.add(id)
    void sidebarqaApi.lineageGet({
      seed: snapshot.parentToChildren,
      candidateChildIds: unlinkedFollowUps,
    }).then((res) => {
      if (!disposed) {
        store.mergeParentMap(res.parentToChildren, res.removedIds)
      }
    }).catch(() => {
      // Host older than lineage API or offline test: keep localStorage-only map.
    })
  }
  triggerLineageSync()
  const stopLineageWatch = ctx.sessions.list.subscribe(() => {
    triggerLineageSync()
  })
  ctx.effect(() => () => {
    disposed = true
    stopLineageWatch()
  }, 'dsh-sidebar-qa: lineage sync')

  // ── DSH language ──────────────────────────────────────────────────────────
  // The locale service is OPTIONAL (mirror of the host half's `settings`
  // degradation): without it `t()` falls back to the browser language and every
  // surface still renders, so a DSH build without the locale plugin must not
  // take the panel down. Attaching feeds the module-level t(); registering
  // publishes the dictionaries into DSH's own registry so other surfaces can
  // bind `sidebarQa` instead of importing our t().
  ctx.inject(['locale'], (lctx) => {
    attachLocale(lctx.locale)
    lctx.effect(() => {
      try {
        const offZh = lctx.locale.register(LOCALE_NS, 'zh', zh)
        const offEn = lctx.locale.register(LOCALE_NS, 'en', en)
        return () => { offZh(); offEn() }
      } catch (error) {
        // A duplicate-namespace registration (re-activation racing the
        // disposer) must never disable the plugin — the copy still resolves.
        console.warn('[dsh-sidebar-qa] locale registration failed:', error)
        return () => {}
      }
    }, 'dsh-sidebar-qa: locale dictionaries')
    // Detach on disposal so a disposed activation leaves no dangling service
    // reference in the module holder (HMR safety).
    lctx.effect(() => () => { attachLocale(undefined) }, 'dsh-sidebar-qa: locale detach')
  })

  // DSH 0.3+ moved `modelCatalog()` from `remote.session` to `remote.models`.
  // Soft-inject `'remote.models'` so DSH 0.3+ populates it without parking the
  // plugin fiber if run on an older DSH release.
  ctx.inject(['remote', 'remote.models'], (mctx) => {
    const models = mctx.remote.models
    if (models === undefined) return
    attachModelsRemote(models)
    mctx.effect(() => () => { attachModelsRemote(undefined) }, 'dsh-sidebar-qa: models remote detach')
  })

  // ── Floating Q&A dialog + Header 「提问」 tab ─────────────────────────────
  // Mounted in DSH's frame-wide `shell.overlay` layer and per-session header
  // utilities seat (aligned beside 「对话」「轨迹」); no right-sidebar drawer tabs.
  const AskDialog = createAskDialog(ctx, store)
  installAskOverlay(ctx, {
    component: AskDialog,
    conversationSlot: EmbeddedConversationSlot,
  })
  installUserTextQuote(ctx)

  const HeaderAskTab = createHeaderAskTab(ctx, store)
  installHeaderAskTab(ctx, { label: () => t('askPopoverButton'), component: HeaderAskTab })

  // ── Settings page ─────────────────────────────────────────────────────────
  // The config panel lives in DSH's own settings as a section.
  installSettingsSection(ctx, { label: () => t('cfgNavLabel'), component: ConfigSection })

  // Capture a selection → park the quote → open the floating Q&A dialog.
  const onAsk = (quote: PendingQuote, sessionId: string): void => {
    store.setPendingQuote(sessionId, quote)
    store.openAskDialog(sessionId)
  }

  // Inject the 「提问」 action into DSH's official `conversation.chat.selection-actions`
  // slot inside the 「引用文本」 floating pill.
  const SelectionAsk = createSelectionAskAction(
    onAsk,
    () => resolveCurrentSessionId(ctx.sessions.list.getSnapshot()) ?? '',
  )
  installSelectionAction(ctx, { label: () => t('askPopoverButton'), component: SelectionAsk })
}
