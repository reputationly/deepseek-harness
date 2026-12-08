import React, {
  Component,
  Fragment,
  useSyncExternalStore,
} from 'react'
import { FiberState, type Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'

import { PACKAGE_NAME } from '../shared/remote-contract.ts'
import { TYPERT_REMOTE } from '../shared/remote.ts'
import type { PreviewSignal } from '../shared/types.ts'
import { resolveUiLocale, tUi, type UiLocale } from './locale.ts'
import { createSlideModeStore, SlideComposerEntry } from './ComposerEntry.tsx'
import { SlideIcon } from './icons.tsx'
import { SlideTab } from './SlideTab.tsx'
import { mountPluginCss, releasePluginCss } from './pluginCss.ts'
import { createSlideClientFace, readCtxService, type SlideClientFace } from './rpc.ts'
import slideCss from './styles.css?inline'

const TAB_ID = PACKAGE_NAME
const TAB_KIND = 'slide'

interface LocaleStore {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => UiLocale
}

function createLocaleStore(ctx: ClientContext): LocaleStore {
  const readLocale = (): UiLocale => {
    try {
      const runtime = readCtxService(ctx, 'locale') as
        | { getSnapshot?: () => { active?: string }; getLocale?: () => { active?: string } }
        | undefined
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- a host build may expose only one accessor.
      const active = runtime?.getSnapshot?.()?.active ?? runtime?.getLocale?.()?.active
      return resolveUiLocale(active)
    } catch {
      return resolveUiLocale()
    }
  }

  return {
    subscribe: (listener) => {
      try {
        const runtime = readCtxService(ctx, 'locale') as
          | { subscribe?: (fn: () => void) => () => void }
          | undefined
        if (typeof runtime?.subscribe === 'function') {
          return runtime.subscribe(listener)
        }
      } catch {
        // Fallback when locale runtime is unavailable.
      }
      return () => {}
    },
    getSnapshot: readLocale,
  }
}

interface RemoteReadyStore {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => number
  bump: () => void
}

interface PreviewSignalStore {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => PreviewSignal | null
  publish: (signal: PreviewSignal) => void
}

function createPreviewSignalStore(): PreviewSignalStore {
  let latest: PreviewSignal | null = null
  const listeners = new Set<() => void>()
  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getSnapshot: () => latest,
    publish: (signal) => {
      latest = signal
      for (const listener of listeners) listener()
    },
  }
}

function createRemoteReadyStore(): RemoteReadyStore {
  let tick = 0
  const listeners = new Set<() => void>()
  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getSnapshot: () => tick,
    bump: () => {
      tick += 1
      for (const listener of listeners) listener()
    },
  }
}

interface SidebarTabBodyProps {
  sessionId?: string | undefined
  useSessions?: (<T>(selector: (state: { byId: Record<string, { cwd?: string }> }) => T) => T) | undefined
  useTabInfo?: (() => {
    tab: {
      actions: {
        bindCommands: (commands: { refresh?: () => void }) => () => void
        openResource: (address: string) => void
      }
    }
  }) | undefined
  face: SlideClientFace
  localeStore: LocaleStore
  remoteReadyStore: RemoteReadyStore
  previewSignalStore: PreviewSignalStore
}

function SlideGuideIcon(props: { size?: number | undefined; className?: string | undefined }) {
  return <SlideIcon size={props.size ?? 18} className={props.className} />
}

function SlideTabTitle({ locale }: { locale: UiLocale }) {
  return (
    <span className="slide-title-chip">
      <SlideIcon size={15} />
      <span>{tUi(locale, 'tabSlides')}</span>
    </span>
  )
}

interface ErrorBoundaryProps {
  locale: UiLocale
  children: React.ReactNode
}

interface ErrorBoundaryState {
  error: Error | null
  retryKey: number
}

const reactModule = React as unknown as
  | { Component?: typeof Component; default?: { Component?: typeof Component } }
  | undefined

const ResolvedReactComponent: typeof Component | undefined =
  typeof Component === 'function'
    ? Component
    : typeof reactModule?.Component === 'function'
      ? reactModule.Component
      : typeof reactModule?.default?.Component === 'function'
        ? reactModule.default.Component
        : undefined

const BaseComponent: typeof Component = ResolvedReactComponent ?? Component

class SlideErrorBoundary extends BaseComponent<ErrorBoundaryProps, ErrorBoundaryState> {
  override state: ErrorBoundaryState = { error: null, retryKey: 0 }

  static getDerivedStateFromError(error: unknown): Partial<ErrorBoundaryState> {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
    }
  }

  override componentDidCatch(error: unknown): void {
    // Keep error visible in DevTools without letting DSH SlotCore silently abdicate to blank white.
    if (typeof console !== 'undefined' && typeof console.error === 'function') {
      console.error('[@deepseek-ai/dsh-slide] Panel render error:', error)
    }
  }

  override render() {
    if (this.state.error !== null) {
      const locale = this.props.locale
      return (
        <div className="os-workspace os-error-stage" data-testid="slide-error-boundary">
          <div className="os-error-card">
            <p className="os-error-title">{tUi(locale, 'errorTitle')}</p>
            <p className="os-error-detail">
              {this.state.error.message || String(this.state.error)}
            </p>
            <button
              type="button"
              className="os-btn-primary os-btn-sm"
              onClick={() =>{
                this.setState(prev => ({ error: null, retryKey: prev.retryKey + 1 })) }
              }
            >
              {tUi(locale, 'errorReload')}
            </button>
          </div>
        </div>
      )
    }
    return <Fragment key={this.state.retryKey}>{this.props.children}</Fragment>
  }
}

function SlideTabContent({
  sessionId,
  cwd,
  tabInfo,
  face,
  locale,
  remoteReadyTick,
  previewSignal,
}: {
  sessionId?: string | undefined
  cwd?: string | undefined
  tabInfo?: ReturnType<NonNullable<SidebarTabBodyProps['useTabInfo']>> | undefined
  face: SlideClientFace
  locale: UiLocale
  remoteReadyTick: number
  previewSignal: PreviewSignal | null
}) {
  return (
    <SlideTab
      face={face}
      locale={locale}
      remoteReadyTick={remoteReadyTick}
      previewSignal={previewSignal}
      sessionId={sessionId}
      workspaceRoot={cwd}
      onBindRefresh={
        tabInfo?.tab.actions.bindCommands
          ? fn => tabInfo.tab.actions.bindCommands({ refresh: fn })
          : undefined
      }
      onOpenResource={
        tabInfo?.tab.actions.openResource
          ? (address) =>{  tabInfo.tab.actions.openResource(address) }
          : undefined
      }
    />
  )
}

function SlideTabWithHooks(
  props: Omit<SidebarTabBodyProps, 'useSessions' | 'useTabInfo'> & {
    useSessions: NonNullable<SidebarTabBodyProps['useSessions']>
    useTabInfo: NonNullable<SidebarTabBodyProps['useTabInfo']>
    locale: UiLocale
    remoteReadyTick: number
    previewSignal: PreviewSignal | null
  },
) {
  const tabInfo = props.useTabInfo()
  const cwd = props.useSessions(sessions =>
    props.sessionId !== undefined ? sessions.byId[props.sessionId]?.cwd : undefined,
  )
  return (
    <SlideTabContent
      sessionId={props.sessionId}
      cwd={cwd}
      tabInfo={tabInfo}
      face={props.face}
      locale={props.locale}
      remoteReadyTick={props.remoteReadyTick}
      previewSignal={props.previewSignal}
    />
  )
}

function SlideTabWithSessionsOnly(
  props: Omit<SidebarTabBodyProps, 'useSessions' | 'useTabInfo'> & {
    useSessions: NonNullable<SidebarTabBodyProps['useSessions']>
    locale: UiLocale
    remoteReadyTick: number
    previewSignal: PreviewSignal | null
  },
) {
  const cwd = props.useSessions(sessions =>
    props.sessionId !== undefined ? sessions.byId[props.sessionId]?.cwd : undefined,
  )
  return (
    <SlideTabContent
      sessionId={props.sessionId}
      cwd={cwd}
      face={props.face}
      locale={props.locale}
      remoteReadyTick={props.remoteReadyTick}
      previewSignal={props.previewSignal}
    />
  )
}

function SlideTabWithTabInfoOnly(
  props: Omit<SidebarTabBodyProps, 'useSessions' | 'useTabInfo'> & {
    useTabInfo: NonNullable<SidebarTabBodyProps['useTabInfo']>
    locale: UiLocale
    remoteReadyTick: number
    previewSignal: PreviewSignal | null
  },
) {
  const tabInfo = props.useTabInfo()
  return (
    <SlideTabContent
      sessionId={props.sessionId}
      tabInfo={tabInfo}
      face={props.face}
      locale={props.locale}
      remoteReadyTick={props.remoteReadyTick}
      previewSignal={props.previewSignal}
    />
  )
}

function SlideTabBody({
  sessionId,
  useSessions,
  useTabInfo,
  face,
  localeStore,
  remoteReadyStore,
  previewSignalStore,
}: SidebarTabBodyProps) {
  const locale = useSyncExternalStore(
    localeStore.subscribe,
    localeStore.getSnapshot,
  )
  const remoteReadyTick = useSyncExternalStore(
    remoteReadyStore.subscribe,
    remoteReadyStore.getSnapshot,
  )
  const previewSignal = useSyncExternalStore(
    previewSignalStore.subscribe,
    previewSignalStore.getSnapshot,
  )

  let content: React.ReactNode
  if (useSessions !== undefined && useTabInfo !== undefined) {
    content = (
      <SlideTabWithHooks
        sessionId={sessionId}
        useSessions={useSessions}
        useTabInfo={useTabInfo}
        face={face}
        localeStore={localeStore}
        remoteReadyStore={remoteReadyStore}
        previewSignalStore={previewSignalStore}
        locale={locale}
        remoteReadyTick={remoteReadyTick}
        previewSignal={previewSignal}
      />
    )
  } else if (useSessions !== undefined) {
    content = (
      <SlideTabWithSessionsOnly
        sessionId={sessionId}
        useSessions={useSessions}
        face={face}
        localeStore={localeStore}
        remoteReadyStore={remoteReadyStore}
        previewSignalStore={previewSignalStore}
        locale={locale}
        remoteReadyTick={remoteReadyTick}
        previewSignal={previewSignal}
      />
    )
  } else if (useTabInfo !== undefined) {
    content = (
      <SlideTabWithTabInfoOnly
        sessionId={sessionId}
        useTabInfo={useTabInfo}
        face={face}
        localeStore={localeStore}
        remoteReadyStore={remoteReadyStore}
        previewSignalStore={previewSignalStore}
        locale={locale}
        remoteReadyTick={remoteReadyTick}
        previewSignal={previewSignal}
      />
    )
  } else {
    content = (
      <SlideTabContent
        sessionId={sessionId}
        face={face}
        locale={locale}
        remoteReadyTick={remoteReadyTick}
        previewSignal={previewSignal}
      />
    )
  }

  if (typeof ResolvedReactComponent === 'function') {
    return (
      <SlideErrorBoundary key={sessionId ?? 'default'} locale={locale}>
        {content}
      </SlideErrorBoundary>
    )
  }
  return content
}

export const inject = [
  'slots',
  'sidebarRight',
  'sidebarRightTabs',
  'remote',
]

export function apply(ctx: ClientContext): void {
  const localeStore = createLocaleStore(ctx)
  const remoteReadyStore = createRemoteReadyStore()
  const previewSignalStore = createPreviewSignalStore()
  const slideModeStore = createSlideModeStore()
  const face = createSlideClientFace(ctx)

  ctx.effect(() => {
    mountPluginCss(slideCss)
    return () => {
      releasePluginCss()
    }
  }, `${PACKAGE_NAME}: css`)

  const sidebarRight = readCtxService(ctx, 'sidebarRight') as
    | { openTab?: (kind: string) => void }
    | undefined
  const tabs = readCtxService(ctx, 'sidebarRightTabs') as
    | { register?: (spec: Record<string, unknown>) => () => void }
    | undefined
  const registerTab =
    typeof tabs?.register === 'function' ? tabs.register.bind(tabs) : undefined

  if (registerTab !== undefined) {
    ctx.effect(
      () =>
        registerTab({
          id: TAB_ID,
          kind: TAB_KIND,
          priority: 'extension',
          keepMounted: true,
          title: () => '幻灯片',
          guide: [
            {
              id: 'slide',
              order: 25,
              title: () => '幻灯片',
              description: () => tUi(localeStore.getSnapshot(), 'guideDesc'),
              icon: SlideGuideIcon,
            },
          ],
        }),
      `${PACKAGE_NAME}: tab-type`,
    )
  }

  const slots = readCtxService(ctx, 'slots') as
    | {
      inject?: (slotName: string, setup: () => () => void) => () => void
      register?: (spec: Record<string, unknown>, component: unknown) => () => void
    }
    | undefined

  if (typeof slots?.inject === 'function' && typeof slots.register === 'function') {
    const injectSlot = slots.inject.bind(slots)
    const registerSlot = slots.register.bind(slots)
    const BoundSlideTabBody = (props: Partial<SidebarTabBodyProps>) => (
      <SlideTabBody
        {...props}
        face={props.face ?? face}
        localeStore={props.localeStore ?? localeStore}
        remoteReadyStore={props.remoteReadyStore ?? remoteReadyStore}
        previewSignalStore={props.previewSignalStore ?? previewSignalStore}
      />
    )
    // The title slot hands no locale of its own, so the chip subscribes to this
    // plugin's locale store and re-renders when the user switches language.
    const BoundSlideTabTitle = () => {
      const locale = useSyncExternalStore(localeStore.subscribe, localeStore.getSnapshot)
      return <SlideTabTitle locale={locale} />
    }
    ctx.effect(
      () =>
        injectSlot('sidebar.right.pane.tab', () =>
          registerSlot(
            {
              name: 'sidebar.right.pane.tab',
              key: TAB_ID,
              inject: () => ({ face, localeStore, remoteReadyStore, previewSignalStore }),
            },
            BoundSlideTabBody,
          ),
        ),
      `${PACKAGE_NAME}: tab-body`,
    )

    ctx.effect(
      () =>
        injectSlot('sidebar.right.pane.tab.title', () =>
          registerSlot(
            {
              name: 'sidebar.right.pane.tab.title',
              key: TAB_ID,
              inject: () => ({ localeStore }),
            },
            BoundSlideTabTitle,
          ),
        ),
      `${PACKAGE_NAME}: tab-title`,
    )

    // The deck entry rides the composer stack. `composer.dock` is rendered only by a
    // resident composer, so a New Session (hero) never shows it; `input.dock` renders
    // whenever the zone exists.
    ctx.effect(
      () =>
        injectSlot('conversation.input.dock', () =>
          registerSlot(
            {
              name: 'conversation.input.dock',
              id: `${PACKAGE_NAME}: deck-entry`,
              order: 10,
              inject: () => ({ localeStore, slideModeStore }),
            },
            SlideComposerEntry,
          ),
        ),
      `${PACKAGE_NAME}: composer-entry`,
    )
  }

  ctx.effect(async () => {
    const remote = readCtxService(ctx, 'remote') as
      | { $mount?: (contribution: unknown) => Promise<() => Promise<void> | void> }
      | undefined
    if (typeof remote?.$mount !== 'function') {
      return () => {}
    }
    const disposeRemote = await remote.$mount(TYPERT_REMOTE)
    if (ctx.fiber.state >= FiberState.UNLOADING) {
      await disposeRemote()
      return () => {}
    }
    remoteReadyStore.bump()

    // Long-poll Host preview notifications so slide_open_preview & compile_pptx
    // automatically expand the right sidebar and focus/refresh the 幻灯片 tab.
    // Start at -1 so the initial call syncs to the host's current previewSeq without
    // replaying stale signals from earlier sessions.
    let stopped = false
    let pollController: AbortController | null = null
    let lastSeq = -1

    const runPreviewWatcher = async () => {
      while (!stopped && ctx.fiber.state < FiberState.UNLOADING) {
        pollController = new AbortController()
        try {
          const res = await face.waitForPreviewSignal(lastSeq, {
            timeoutMs: 20_000,
            signal: pollController.signal,
          })
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- the disposer sets this flag while the long poll is in flight.
          if (stopped) break
          if (lastSeq < 0 || res.seq > lastSeq) {
            lastSeq = res.seq
          }
          if (res.changed && res.signal !== null) {
            previewSignalStore.publish(res.signal)
            try {
              sidebarRight?.openTab?.(TAB_KIND)
            } catch {
              // Ignore when no session is mounted on screen yet.
            }
          }
        } catch {
          // oxlint-disable-next-line typescript/no-unnecessary-condition -- same disposer-written flag as the success path.
          if (stopped) break
          await new Promise(r => setTimeout(r, 1500))
        }
      }
    }
    void runPreviewWatcher()

    return async () => {
      stopped = true
      pollController?.abort()
      await disposeRemote()
    }
  }, `${PACKAGE_NAME}: remote`)
}
