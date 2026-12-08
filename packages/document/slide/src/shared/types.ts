/**
 * Host 与 Client 之间的线数据。字段与 `src/shared/schemas.ts` 的 zod 校验一一对应，
 * Client 只读这些类型，不在本地重新推导字段含义。
 */

/** 一页画稿的图片种类：分页设计稿、总览图、核验截图与探索稿。 */
export type DeckImageKind = 'slide' | 'overview' | 'verify' | 'explore'

/** 画稿目录里的一张图片：所属页码（总览与探索稿没有页码）、种类、字节数与修改时间。 */
export interface DeckSlideInfo {
  name: string
  relPath: string
  label: string
  slideNumber: number | null
  kind: DeckImageKind
  sizeBytes: number
  mtimeMs: number
}

/** 一张画稿的完整形态：四类图片、HTML 与 PPTX 产物的位置与更新时间；`pptxStale` 表示 PPTX 早于 HTML、需要重编译。 */
export interface DeckSummary {
  id: string
  name: string
  relPath: string
  absPath: string
  slides: DeckSlideInfo[]
  exploreSlides: DeckSlideInfo[]
  overview: DeckSlideInfo | null
  verifyImages: DeckSlideInfo[]
  htmlRelPath: string | null
  pptxRelPath: string | null
  htmlUpdatedAt: string | null
  pptxUpdatedAt: string | null
  pptxStale: boolean
  updatedAt: string
}

/** 品牌素材请求；当前没有字段，保留空对象以固定线格式。 */
export interface BrandAssetsRequest {}

/** 品牌素材的 data URL；文件缺失时对应字段是空字符串，而不是抛错。 */
export interface BrandAssetsResult {
  markDataUrl: string
  emptyDeckDataUrl: string
}

/** 扫描工作区的请求；省略 `workspaceRoot` 时由 Host 用会话工作目录或配置的兜底目录。 */
export interface ScanDecksRequest {
  workspaceRoot?: string
}

/** 扫描结果：解析出的工作区根（无法解析时为 null）与按最近修改时间排序的画稿。 */
export interface ScanDecksResult {
  workspaceRoot: string | null
  decks: DeckSummary[]
}

/** 读取一张画稿 HTML 的请求。 */
export interface DeckHtmlPreviewRequest {
  workspaceRoot?: string
  deckRelPath: string
}

/** 内联后的 HTML；`found` 为 false 时 `html` 为空、`error` 说明原因。 */
export interface DeckHtmlPreviewResult {
  found: boolean
  deckRelPath: string
  htmlRelPath: string
  slideCount: number
  html: string
  error?: string
}

/** 读取工作区图片的请求；`maxWidth` 与 `quality` 触发 Host 侧压缩，省略时按原图返回。 */
export interface WorkspaceImageRequest {
  workspaceRoot?: string
  relPath: string
  maxWidth?: number
  quality?: number
}

/** 图片结果；`found` 为 false 时 `dataUrl` 为空、`error` 说明原因。 */
export interface WorkspaceImageResult {
  found: boolean
  relPath: string
  mime: string
  dataUrl: string
  error?: string
}

/** 编译 PPTX 的请求；省略 `outRelPath` 时产物写到画稿目录。 */
export interface CompileDeckPptxRequest {
  workspaceRoot?: string
  deckRelPath: string
  outRelPath?: string
}

/** 编译结果：`ok` 表示成功，失败时 `error` 说明原因，`stdout` 与 `stderr` 保留编译器输出。 */
export interface CompileDeckPptxResult {
  ok: boolean
  deckRelPath: string
  htmlPath: string
  outPath: string
  pptxRelPath: string
  durationMs: number
  stdout: string
  stderr: string
  error?: string
}

/** 一条体检项的结论：可用、可用但有降级，或缺失。 */
export type DoctorStatus = 'ok' | 'warn' | 'missing'

/** 一条体检项：稳定 id、展示名、结论、现状描述，以及可选的修复建议。 */
export interface DoctorCheck {
  id: string
  label: string
  status: DoctorStatus
  detail: string
  fixHint?: string
}

/** 体检请求；`workspaceRoot` 省略时由 Host 决定用哪个工作区跑脚本检查。 */
export interface DoctorRequest {
  workspaceRoot?: string
}

/** 打开预览时要聚焦的页签；`auto` 由 Client 依画稿已有内容决定。 */
export type PreviewTabPreference = 'auto' | 'canvas' | 'reference'

/** 一次预览通知：单调递增的 `seq`、目标画稿（null 表示只看当前页签）、页签偏好、工作区根与发出时间（ISO 8601）。 */
export interface PreviewSignal {
  seq: number
  deckRelPath: string | null
  tab: PreviewTabPreference
  workspaceRoot: string | null
  emittedAt: string
}

/** 长轮询请求：`afterSeq` 是调用方已见过的最大序号，-1 表示只同步当前值、不重放历史；`timeoutMs` 是等待上限。 */
export interface WaitPreviewSignalRequest {
  afterSeq: number
  timeoutMs?: number
}

/** 长轮询结果：`changed` 表示 `afterSeq` 之后出现过新信号，`signal` 是当前最新的那条（从未有过时为 null）。 */
export interface WaitPreviewSignalResult {
  changed: boolean
  seq: number
  signal: PreviewSignal | null
}

/** 体检报告：`ok` 为 true 表示所有必需项可用，`pythonBin` 是选中的解释器（没找到时为 null），`skillDir` 是随包技能目录。 */
export interface DoctorReport {
  ok: boolean
  pythonBin: string | null
  skillDir: string
  checks: DoctorCheck[]
}
