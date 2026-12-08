/**
 * Client 侧的 Remote 访问层：把 `remote.slide` 的线回答收敛成面板要用的强类型接口。
 * 这里的 `OilSlideRemoteWire` 与 `src/shared/remote-contract.ts` 的描述符必须同步。
 */

import type {
  BrandAssetsResult,
  CompileDeckPptxRequest,
  CompileDeckPptxResult,
  DeckHtmlPreviewRequest,
  DeckHtmlPreviewResult,
  ScanDecksRequest,
  ScanDecksResult,
  WaitPreviewSignalRequest,
  WaitPreviewSignalResult,
  WorkspaceImageRequest,
  WorkspaceImageResult,
} from '../shared/types.ts'

/** Remote 调用的线回答；失败时 `value` 缺席、`error` 说明原因。 */
export interface RemoteAnswer<T> {
  ok: boolean
  value?: T
  error?: { code: string; message: string }
}

/**
 * 挂载 `remote.slide` 之后可用的方法集合，形状与 `SLIDE_INVOCATIONS` 一致；
 * 只在本模块内使用，界面代码走 `SlideClientFace`。
 */
export interface OilSlideRemoteWire {
  getBrandAssets: (req: Record<string, never>) => Promise<RemoteAnswer<BrandAssetsResult>>
  scanDecks: (req: ScanDecksRequest) => Promise<RemoteAnswer<ScanDecksResult>>
  getDeckHtmlPreview: (req: DeckHtmlPreviewRequest) => Promise<RemoteAnswer<DeckHtmlPreviewResult>>
  getStandaloneDeckHtml: (req: DeckHtmlPreviewRequest) => Promise<RemoteAnswer<DeckHtmlPreviewResult>>
  getWorkspaceImageDataUrl: (req: WorkspaceImageRequest) => Promise<RemoteAnswer<WorkspaceImageResult>>
  compileDeckPptx: (req: CompileDeckPptxRequest) => Promise<RemoteAnswer<CompileDeckPptxResult>>
  waitForPreviewSignal: (
    req: WaitPreviewSignalRequest,
    signal?: AbortSignal,
  ) => Promise<RemoteAnswer<WaitPreviewSignalResult>>
}

/**
 * 面板使用的方法集：把线回答解包成结果值或抛出中文错误，并在 Remote 尚未挂载时给出可降级的默认值。
 */
export interface SlideClientFace {
  isReady: () => boolean
  getBrandAssets: () => Promise<BrandAssetsResult>
  scanDecks: (workspaceRoot?: string) => Promise<ScanDecksResult>
  getDeckHtmlPreview: (
    deckRelPath: string,
    workspaceRoot?: string,
  ) => Promise<DeckHtmlPreviewResult>
  getStandaloneDeckHtml: (
    deckRelPath: string,
    workspaceRoot?: string,
  ) => Promise<DeckHtmlPreviewResult>
  getWorkspaceImageDataUrl: (
    relPath: string,
    workspaceRoot?: string,
    options?: { maxWidth?: number; quality?: number },
  ) => Promise<WorkspaceImageResult>
  compileDeckPptx: (
    deckRelPath: string,
    options?: { workspaceRoot?: string | undefined; outRelPath?: string | undefined },
  ) => Promise<CompileDeckPptxResult>
  waitForPreviewSignal: (
    afterSeq: number,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ) => Promise<WaitPreviewSignalResult>
  prefillComposer: (
    sessionId: string | undefined,
    text: string,
  ) => Promise<'composer' | 'clipboard' | 'none'>
}

function unwrap<T>(answer: RemoteAnswer<T>, fallback: string): T {
  if (!answer.ok || answer.value === undefined) {
    throw new Error(answer.error?.message ?? fallback)
  }
  return answer.value
}

/**
 * 复制文本到剪贴板，先试异步 Clipboard API，再退回同步的 execCommand。
 * @param text - 要复制的文本。
 * @returns 是否复制成功；两条路径都不可用时为 false。
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    // Insecure contexts and jsdom expose no clipboard object, so it is read as optional.
    const clipboard = typeof navigator === 'undefined'
      ? undefined
      : (navigator as Navigator & { clipboard?: Clipboard }).clipboard
    if (clipboard !== undefined && typeof clipboard.writeText === 'function') {
      await clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall back to execCommand below.
  }
  try {
    if (typeof document === 'undefined') return false
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    ta.style.pointerEvents = 'none'
    document.body.appendChild(ta)
    ta.select()
    // The synchronous copy has no non-deprecated replacement when the async API is denied.
    const legacyCopy: { execCommand?: (command: string) => boolean } = document
    const ok = legacyCopy.execCommand?.('copy') ?? false
    ta.remove()
    return ok
  } catch {
    return false
  }
}

/**
 * 拼出会话资源地址，供面板在右侧栏里打开工作区文件。
 * @param sessionId - 会话 id，冒号保持不转义以便地址可读。
 * @param relOrAbsPath - 文件路径；反斜杠与开头的 `./` 会先被规范化。
 * @returns `dsh-resource://file/session/...` 形式的地址。
 */
export function buildSessionFileAddress(sessionId: string, relOrAbsPath: string): string {
  const normalized = relOrAbsPath.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
  const encodedSession = encodeURIComponent(sessionId).replace(/%3A/gi, ':')
  const encodedPath = normalized
    .split('/')
    .map(seg => encodeURIComponent(seg).replace(/%3A/gi, ':'))
    .join('/')
  return `dsh-resource://file/session/${encodedSession}/${encodedPath}`
}

/**
 * 读取宿主 Context 上的服务：优先走 `ctx.get`，退回属性查找，属性里带 `.` 时按路径下钻。
 * @param ctx - 插件或会话的 Context；不是对象时返回 undefined。
 * @param name - 服务键，允许 `remote.slide` 这样的点路径。
 * @returns 服务值，读不到时为 undefined。
 */
export function readCtxService(ctx: unknown, name: string): unknown {
  if (ctx === null || ctx === undefined || typeof ctx !== 'object') return undefined
  const record = ctx as Record<string, unknown>
  if (typeof record.get === 'function') {
    try {
      const val = (record.get as (k: string) => unknown)(name)
      if (val !== undefined) return val
    } catch {
      // Fall through to property lookup.
    }
  }
  if (name.includes('.')) {
    let cur: unknown = record
    for (const part of name.split('.')) {
      if (cur === null || cur === undefined || typeof cur !== 'object') return undefined
      cur = (cur as Record<string, unknown>)[part]
    }
    return cur
  }
  return record[name]
}

/**
 * 按运行时 Context 造出面板使用的方法集；Remote 未挂载时接口仍然可用，读操作返回可降级结果。
 * @param ctx - Client 插件自己的 Context。
 * @returns 面板方法集。
 */
export function createSlideClientFace(ctx: unknown): SlideClientFace {
  const remoteOf = (): OilSlideRemoteWire | undefined =>
    readCtxService(ctx, 'remote.slide') as OilSlideRemoteWire | undefined

  const requireRemote = (): OilSlideRemoteWire => {
    const r = remoteOf()
    if (r === undefined) {
      throw new Error('幻灯片后台服务尚未就绪')
    }
    return r
  }

  return {
    isReady: () => remoteOf() !== undefined,
    getBrandAssets: async () => {
      const remote = remoteOf()
      if (remote === undefined) {
        return { markDataUrl: '', emptyDeckDataUrl: '' }
      }
      const answer = await remote.getBrandAssets({})
      return answer.ok && answer.value !== undefined
        ? answer.value
        : { markDataUrl: '', emptyDeckDataUrl: '' }
    },
    scanDecks: async workspaceRoot =>
      unwrap(
        await requireRemote().scanDecks(
          workspaceRoot !== undefined ? { workspaceRoot } : {},
        ),
        '扫描工作区画稿失败',
      ),
    getDeckHtmlPreview: async (deckRelPath, workspaceRoot) =>
      unwrap(
        await requireRemote().getDeckHtmlPreview({
          deckRelPath,
          ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
        }),
        '读取 HTML 幻灯片失败',
      ),
    getStandaloneDeckHtml: async (deckRelPath, workspaceRoot) =>
      unwrap(
        await requireRemote().getStandaloneDeckHtml({
          deckRelPath,
          ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
        }),
        '导出独立 HTML 失败',
      ),
    getWorkspaceImageDataUrl: async (relPath, workspaceRoot, options) => {
      const remote = remoteOf()
      if (remote === undefined) {
        return { found: false, relPath, mime: '', dataUrl: '' }
      }
      const answer = await remote.getWorkspaceImageDataUrl({
        relPath,
        ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
        ...(options?.maxWidth !== undefined ? { maxWidth: options.maxWidth } : {}),
        ...(options?.quality !== undefined ? { quality: options.quality } : {}),
      })
      return answer.ok && answer.value !== undefined
        ? answer.value
        : { found: false, relPath, mime: '', dataUrl: '' }
    },
    compileDeckPptx: async (deckRelPath, options) =>
      unwrap(
        await requireRemote().compileDeckPptx({
          deckRelPath,
          ...(options?.workspaceRoot !== undefined
            ? { workspaceRoot: options.workspaceRoot }
            : {}),
          ...(options?.outRelPath !== undefined ? { outRelPath: options.outRelPath } : {}),
        }),
        '导出 PPTX 失败',
      ),
    waitForPreviewSignal: async (afterSeq, options) => {
      const remote = remoteOf()
      if (remote === undefined) {
        return { changed: false, seq: afterSeq, signal: null }
      }
      const answer = await remote.waitForPreviewSignal(
        {
          afterSeq,
          ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        },
        options?.signal,
      )
      if (!answer.ok || answer.value === undefined) {
        return { changed: false, seq: afterSeq, signal: null }
      }
      return answer.value
    },
    prefillComposer: async (sessionId, text) => {
      try {
        if (sessionId !== undefined) {
          const sessions = readCtxService(ctx, 'sessions') as
            | { scope?: (id: string) => unknown }
            | undefined
          const actx = sessions?.scope?.(sessionId)
          const conversation = readCtxService(actx, 'conversation') as
            | {
              input?: {
                for?: (scope: unknown) => {
                  setDraft?: (value: string) => void
                  focus?: () => void
                }
              }
            }
            | undefined
          const input = conversation?.input?.for?.(actx)
          if (typeof input?.setDraft === 'function') {
            input.setDraft(text)
            input.focus?.()
            return 'composer'
          }
        }
      } catch {
        // Fall through to clipboard copy.
      }
      const copied = await copyToClipboard(text)
      return copied ? 'clipboard' : 'none'
    },
  }
}
