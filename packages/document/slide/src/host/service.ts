/**
 * 幻灯片 Host 服务：画稿扫描、内联预览、PPTX 编译与预览通知。
 */

import { realpath } from 'node:fs/promises'

import type { Context } from '@deepseek-ai/cordis'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

import {
  loadBrandAssets,
  resolvePluginAssets,
  type ResolvedPluginAssets,
} from './assets.ts'
import { compileDeckToPptx, maybeRebuildIndexFromSlides } from './compiler.ts'
import {
  assertAbsoluteWorkspace,
  readDeckHtmlPreview,
  readStandaloneDeckHtml,
  readWorkspaceImageDataUrl,
  resolveConfinedWorkspacePath,
  scanWorkspaceDecks,
} from './decks.ts'
import { resolvePythonBinFast, runEnvironmentDoctor } from './doctor.ts'
import { REMOTE_NAMESPACE } from '../shared/remote-contract.ts'
import type {
  BrandAssetsRequest,
  BrandAssetsResult,
  CompileDeckPptxRequest,
  CompileDeckPptxResult,
  DeckHtmlPreviewRequest,
  DeckHtmlPreviewResult,
  DoctorReport,
  DoctorRequest,
  PreviewSignal,
  PreviewTabPreference,
  ScanDecksRequest,
  ScanDecksResult,
  WaitPreviewSignalRequest,
  WaitPreviewSignalResult,
  WorkspaceImageRequest,
  WorkspaceImageResult,
} from '../shared/types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Deck scanning, HTML preview, PPTX compilation, and preview notifications of this plugin. */
    slide: SlideService
  }
}

/** 插件配置里与服务运行有关的两项；生图网关配置见 `src/host/index.ts` 的 `Config`。 */
export interface SlideConfig {
  /** 会话没有工作目录时使用的兜底工作区；省略时回落到工作目录服务或进程 cwd。 */
  defaultWorkspaceRoot?: string
  /** Interpreter the bundled skill scripts run with; overrides discovery when set. */
  pythonPath?: string
}

/** 幻灯片服务的 Cordis 实现，注册为 `slide` 并承载 8 个 Remote 方法。 */
export class SlideService extends TypertRemoteService {
  // Note: DSH Typert Gateway invokes methods on a Cordis proxy; avoid JS `#private` fields.
  /** 服务自己的 Cordis Context；读取可选服务（如 `workingDirectory`）时用。 */
  readonly hostCtx: Context
  /** 随包技能脚本与品牌素材的目录。 */
  readonly assets: ResolvedPluginAssets
  /** 配置给的兜底工作区（绝对路径）；没有配置时为 undefined。 */
  readonly defaultWorkspaceRoot: string | undefined
  /** Configured interpreter path, preferred over discovery. */
  pythonPath: string | undefined
  /** `apply` 注入的体检补充项；凭据服务缺席时为空对象，体检会跳过网关探测。 */
  doctorExtras: {
    probeImage?: () => Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string; readonly detail: string }>
    imageModel?: string
    imageKeyRef?: string
  } = {}
  /** 预览通知序号，每次 `notifyPreview` 自增；Client 用它作长轮询游标。 */
  previewSeq = 0
  /** 最近一条预览通知；还没有任何通知时为 null。 */
  latestPreviewSignal: PreviewSignal | null = null
  /** 正在等新通知的唤醒回调；`notifyPreview` 逐个唤醒后由等待方自行移除。 */
  readonly previewWaiters = new Set<() => void>()

  constructor(ctx: Context, config: SlideConfig = {}, assets?: ResolvedPluginAssets) {
    super(ctx, REMOTE_NAMESPACE)
    this.hostCtx = ctx
    this.assets = assets ?? resolvePluginAssets()
    this.defaultWorkspaceRoot = config.defaultWorkspaceRoot
    this.pythonPath = config.pythonPath
  }

  /**
   * 记录并广播一条预览通知，唤醒所有长轮询。
   * @param options - 目标画稿、页签偏好与工作区；省略时只看当前页签、工作区走默认解析。
   * @returns 刚记录的通知，含新的序号。
   */
  notifyPreview(options?: {
    deckRelPath?: string | null | undefined
    tab?: PreviewTabPreference | undefined
    workspaceRoot?: string | null | undefined
  }): PreviewSignal {
    this.previewSeq += 1
    const resolvedWs =
      options?.workspaceRoot !== undefined && options.workspaceRoot !== null
        ? this.resolveWorkspaceRoot(options.workspaceRoot)
        : this.resolveWorkspaceRoot()
    const signal: PreviewSignal = {
      seq: this.previewSeq,
      deckRelPath:
        typeof options?.deckRelPath === 'string' && options.deckRelPath.trim() !== ''
          ? options.deckRelPath.trim()
          : null,
      tab: options?.tab ?? 'auto',
      workspaceRoot: resolvedWs,
      emittedAt: new Date().toISOString(),
    }
    this.latestPreviewSignal = signal
    for (const wake of Array.from(this.previewWaiters)) {
      wake()
    }
    return signal
  }

  /**
   * 长轮询等待 `afterSeq` 之后的新通知；超时或调用方取消都会正常返回，不抛错。
   * @param request - 调用方已见过的序号，以及等待上限。
   * @param abortSignal - 调用方取消信号；取消后立即返回 unchanged。
   * @returns 是否出现过新信号，以及当前最新的通知。
   */
  async waitForPreviewSignal(
    request: WaitPreviewSignalRequest,
    abortSignal?: AbortSignal,
  ): Promise<WaitPreviewSignalResult> {
    const afterSeq = Number.isFinite(request.afterSeq) ? request.afterSeq : 0
    // Initial client sync: afterSeq < 0 returns current sequence head immediately without replaying stale signals.
    if (afterSeq < 0) {
      return {
        changed: false,
        seq: this.previewSeq,
        signal: null,
      }
    }
    if (this.previewSeq > afterSeq && this.latestPreviewSignal !== null) {
      return {
        changed: true,
        seq: this.previewSeq,
        signal: this.latestPreviewSignal,
      }
    }
    const timeoutMs = Math.min(Math.max(request.timeoutMs ?? 20_000, 100), 25_000)
    return new Promise<WaitPreviewSignalResult>((resolve) => {
      // Settling twice is harmless: `resolve` keeps the first answer, and every cleanup step
      // below is idempotent, so no guard is needed against a timer/abort race.
      const finish = () => {
        clearTimeout(timer)
        this.previewWaiters.delete(finish)
        abortSignal?.removeEventListener('abort', finish)
        const changed = this.previewSeq > afterSeq && this.latestPreviewSignal !== null
        resolve({
          changed,
          seq: this.previewSeq,
          signal: changed ? this.latestPreviewSignal : null,
        })
      }
      const timer = setTimeout(finish, timeoutMs)
      this.previewWaiters.add(finish)
      if (abortSignal?.aborted) {
        finish()
      } else {
        abortSignal?.addEventListener('abort', finish, { once: true })
      }
    })
  }

  /**
   * 解析本次调用使用的工作区，顺序是：请求值、配置的兜底目录、`workingDirectory` 服务的默认目录、进程 cwd。
   * @param requested - 请求里带的工作区；省略时走后面的兜底。
   * @returns 绝对路径；登记不出来的工作区或不可用的 cwd 返回 null。
   */
  resolveWorkspaceRoot(requested?: string): string | null {
    const candidate = requested?.trim()
    if (candidate !== undefined && candidate !== '') {
      return assertAbsoluteWorkspace(candidate)
    }
    const configured = this.defaultWorkspaceRoot?.trim()
    if (configured !== undefined && configured !== '') {
      return assertAbsoluteWorkspace(configured)
    }
    const wd = this.hostCtx.get('workingDirectory') as { defaultDirectory?: string } | undefined
    if (typeof wd?.defaultDirectory === 'string' && wd.defaultDirectory.trim() !== '') {
      return assertAbsoluteWorkspace(wd.defaultDirectory)
    }
    // A long-running Host can outlive the directory it was started in: `process.cwd()` itself
    // throws ENOENT then, and the caller gets the documented "no workspace" answer instead.
    try {
      return assertAbsoluteWorkspace(process.cwd())
    } catch {
      return null
    }
  }

  /**
   * 读品牌素材。
   * @param _request - 占位参数，本方法没有业务入参。
   * @param _signal - 占位参数，读本地文件不需要取消。
   * @returns 标记与空画稿插画的 data URL。
   */
  async getBrandAssets(
    _request: BrandAssetsRequest = {},
    _signal?: AbortSignal,
  ): Promise<BrandAssetsResult> {
    return loadBrandAssets(this.assets.brandDir)
  }

  /**
   * 扫描工作区里的画稿目录。
   * @param request - 可选的工作区覆盖。
   * @param _signal - 占位参数，扫描不处理取消。
   * @returns 实际使用的工作区根（无可用工作区时为 null）与画稿列表。
   */
  async scanDecks(
    request: ScanDecksRequest = {},
    _signal?: AbortSignal,
  ): Promise<ScanDecksResult> {
    const workspaceRoot = this.resolveWorkspaceRoot(request.workspaceRoot)
    if (workspaceRoot === null) {
      return { workspaceRoot: null, decks: [] }
    }
    const decks = await scanWorkspaceDecks(workspaceRoot)
    return { workspaceRoot, decks }
  }

  /**
   * 预览或导出前尽力重建 `web/index.html`。
   *
   * 失败被吞掉：预览可以继续用已有的 index.html，重建只是尽量让分页列表跟上。
   * @param workspaceRoot - 画稿所在工作区。
   * @param deckRelPath - 画稿相对路径；空串表示工作区根就是画稿。
   * @param signal - 调用方取消信号，透传给技能脚本。
   */
  async ensureFreshDeckIndex(
    workspaceRoot: string,
    deckRelPath: string,
    signal?: AbortSignal,
  ): Promise<void> {
    try {
      const root = assertAbsoluteWorkspace(workspaceRoot)
      const realRoot = await realpath(root)
      const normalizedDeckRel = deckRelPath.trim() === '' ? '.' : deckRelPath.trim()
      const deckAbs =
        normalizedDeckRel === '.'
          ? realRoot
          : await resolveConfinedWorkspacePath(realRoot, normalizedDeckRel)
      const htmlRel =
        normalizedDeckRel === '.'
          ? 'web/index.html'
          : `${normalizedDeckRel.replace(/\/+$/, '')}/web/index.html`
      const htmlAbs = await resolveConfinedWorkspacePath(realRoot, htmlRel)
      await maybeRebuildIndexFromSlides({
        pythonBin: () => resolvePythonBinFast(this.assets, signal),
        scriptsDir: this.assets.scriptsDir,
        deckAbs,
        htmlAbs,
        workspaceRoot: realRoot,
        signal,
      })
    } catch {
      // Best-effort refresh before preview/export; fall back to existing web/index.html on error
    }
  }

  /**
   * 读取画稿的 HTML 并把样式与图片内联成可直接渲染的文档。
   * @param request - 画稿相对路径与可选工作区。
   * @param signal - 调用方取消信号。
   * @returns 内联后的 HTML；没有可用工作区或文件缺失时 `found` 为 false。
   */
  async getDeckHtmlPreview(
    request: DeckHtmlPreviewRequest,
    signal?: AbortSignal,
  ): Promise<DeckHtmlPreviewResult> {
    const workspaceRoot = this.resolveWorkspaceRoot(request.workspaceRoot)
    if (workspaceRoot === null) {
      return {
        found: false,
        deckRelPath: request.deckRelPath,
        htmlRelPath: '',
        slideCount: 0,
        html: '',
        error: 'No workspaceRoot available',
      }
    }
    await this.ensureFreshDeckIndex(workspaceRoot, request.deckRelPath, signal)
    return readDeckHtmlPreview(workspaceRoot, request.deckRelPath, {
      assets: this.assets,
      signal,
    })
  }

  /**
   * 与 `getDeckHtmlPreview` 相同，但保留翻页脚本，产出可离线打开的独立 HTML。
   * @param request - 画稿相对路径与可选工作区。
   * @param signal - 调用方取消信号。
   * @returns 单文件 HTML；其余失败语义与 `getDeckHtmlPreview` 一致。
   */
  async getStandaloneDeckHtml(
    request: DeckHtmlPreviewRequest,
    signal?: AbortSignal,
  ): Promise<DeckHtmlPreviewResult> {
    const workspaceRoot = this.resolveWorkspaceRoot(request.workspaceRoot)
    if (workspaceRoot === null) {
      return {
        found: false,
        deckRelPath: request.deckRelPath,
        htmlRelPath: '',
        slideCount: 0,
        html: '',
        error: 'No workspaceRoot available',
      }
    }
    await this.ensureFreshDeckIndex(workspaceRoot, request.deckRelPath, signal)
    return readStandaloneDeckHtml(workspaceRoot, request.deckRelPath, {
      assets: this.assets,
      signal,
    })
  }

  /**
   * 读取工作区内的图片，必要时按请求的宽高与质量压缩。
   * @param request - 相对路径、可选的宽度上限与质量，以及可选工作区。
   * @param signal - 调用方取消信号。
   * @returns 图片的 MIME 与 data URL；不存在或无法解码时 `found` 为 false。
   */
  async getWorkspaceImageDataUrl(
    request: WorkspaceImageRequest,
    signal?: AbortSignal,
  ): Promise<WorkspaceImageResult> {
    const workspaceRoot = this.resolveWorkspaceRoot(request.workspaceRoot)
    if (workspaceRoot === null) {
      return {
        found: false,
        relPath: request.relPath,
        mime: '',
        dataUrl: '',
        error: 'No workspaceRoot available',
      }
    }
    return readWorkspaceImageDataUrl(workspaceRoot, request.relPath, {
      maxWidth: request.maxWidth,
      quality: request.quality,
      assets: this.assets,
      signal,
    })
  }

  /**
   * 把画稿 HTML 编译成原生 PPTX。
   * @param request - 画稿相对路径、可选输出路径与可选工作区。
   * @param signal - 调用方取消信号，会中断编译进程。
   * @returns 编译产物路径与耗时；失败时 `ok` 为 false 并带 `error`。
   * @throws 没有可用工作区时抛错——编译必须落盘到具体目录，不能降级。
   */
  async compileDeckPptx(
    request: CompileDeckPptxRequest,
    signal?: AbortSignal,
  ): Promise<CompileDeckPptxResult> {
    const workspaceRoot = this.resolveWorkspaceRoot(request.workspaceRoot)
    if (workspaceRoot === null) {
      throw new Error('No workspaceRoot available for compiling PPTX.')
    }
    return compileDeckToPptx({
      assets: this.assets,
      workspaceRoot,
      deckRelPath: request.deckRelPath,
      outRelPath: request.outRelPath,
      signal,
      pythonPath: this.pythonPath,
    })
  }

  /**
   * 跑一次环境体检：Python 解释器、技能脚本、依赖库，以及配置好网关时的连通性。
   * @param _request - 占位参数，体检不接受业务入参。
   * @param signal - 调用方取消信号。
   * @returns 逐项结论与选中的解释器。
   */
  async runDoctor(
    _request: DoctorRequest = {},
    signal?: AbortSignal,
  ): Promise<DoctorReport> {
    return runEnvironmentDoctor({
      assets: this.assets,
      signal,
      pythonPath: this.pythonPath,
      ...this.doctorExtras,
    })
  }
}
