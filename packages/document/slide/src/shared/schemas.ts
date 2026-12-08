/**
 * 线数据的 zod 校验。Host 用它校验 Client 传来的参数、Client 用它校验 Host 返回的结果；
 * `src/shared/types.ts` 的类型与这里的 schema 一一对应，改一处必须同步另一处。
 */

import { z } from 'zod'

/** 没有业务字段的请求；校验通过并丢掉调用方多传的键。 */
export const emptyRequestSchema = z.object({})

/** 品牌素材的 data URL；`emptyDeckDataUrl` 缺省为空串，兼容未打包插画的老版本卡片。 */
export const brandAssetsResultSchema = z.object({
  markDataUrl: z.string(),
  emptyDeckDataUrl: z.string().default(''),
})

/** 画稿目录里的一张图片：相对路径、展示标签、页码与修改时间。 */
export const deckSlideInfoSchema = z.object({
  name: z.string(),
  relPath: z.string(),
  label: z.string(),
  slideNumber: z.number().nullable(),
  kind: z.enum(['slide', 'overview', 'verify', 'explore']),
  sizeBytes: z.number(),
  mtimeMs: z.number(),
})

/** 一张画稿的完整摘要；`exploreSlides` 缺省为空数组，兼容早期只有分页稿的画稿。 */
export const deckSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  relPath: z.string(),
  absPath: z.string(),
  slides: z.array(deckSlideInfoSchema),
  exploreSlides: z.array(deckSlideInfoSchema).default([]),
  overview: deckSlideInfoSchema.nullable(),
  verifyImages: z.array(deckSlideInfoSchema),
  htmlRelPath: z.string().nullable(),
  pptxRelPath: z.string().nullable(),
  htmlUpdatedAt: z.string().nullable(),
  pptxUpdatedAt: z.string().nullable(),
  pptxStale: z.boolean(),
  updatedAt: z.string(),
})

/** 扫描请求；`workspaceRoot` 缺省时由 Host 决定用哪个工作区。 */
export const scanDecksRequestSchema = z.object({
  workspaceRoot: z.string().optional(),
})

/** 扫描结果：实际使用的工作区根（无可用工作区时为 null）与画稿列表。 */
export const scanDecksResultSchema = z.object({
  workspaceRoot: z.string().nullable(),
  decks: z.array(deckSummarySchema),
})

/** 读取画稿 HTML 的请求；`deckRelPath` 是相对工作区根的画稿目录。 */
export const deckHtmlPreviewRequestSchema = z.object({
  workspaceRoot: z.string().optional(),
  deckRelPath: z.string(),
})

/** 内联后的 HTML；`found` 为 false 时 `html` 是空串、`error` 说明原因。 */
export const deckHtmlPreviewResultSchema = z.object({
  found: z.boolean(),
  deckRelPath: z.string(),
  htmlRelPath: z.string(),
  slideCount: z.number(),
  html: z.string(),
  error: z.string().optional(),
})

/** 读取工作区图片的请求；宽高上限与质量只在需要压缩时出现。 */
export const workspaceImageRequestSchema = z.object({
  workspaceRoot: z.string().optional(),
  relPath: z.string().min(1),
  maxWidth: z.number().int().min(64).max(4096).optional(),
  quality: z.number().int().min(40).max(100).optional(),
})

/** 图片结果；`found` 为 false 时 `dataUrl` 是空串、`error` 说明原因。 */
export const workspaceImageResultSchema = z.object({
  found: z.boolean(),
  relPath: z.string(),
  mime: z.string(),
  dataUrl: z.string(),
  error: z.string().optional(),
})

/** 编译 PPTX 的请求；`outRelPath` 缺省时产物写到画稿目录。 */
export const compileDeckPptxRequestSchema = z.object({
  workspaceRoot: z.string().optional(),
  deckRelPath: z.string(),
  outRelPath: z.string().optional(),
})

/** 编译结果；失败时 `ok` 为 false 且 `error` 说明原因，输出仍保留在 `stdout` 与 `stderr`。 */
export const compileDeckPptxResultSchema = z.object({
  ok: z.boolean(),
  deckRelPath: z.string(),
  htmlPath: z.string(),
  outPath: z.string(),
  pptxRelPath: z.string(),
  durationMs: z.number(),
  stdout: z.string(),
  stderr: z.string(),
  error: z.string().optional(),
})

/** 体检请求；`workspaceRoot` 缺省时由 Host 决定用哪个工作区跑脚本检查。 */
export const doctorRequestSchema = z.object({
  workspaceRoot: z.string().optional(),
})

/** 一条体检项：稳定 id、展示名、结论、现状与可选修复建议。 */
export const doctorCheckSchema = z.object({
  id: z.string(),
  label: z.string(),
  status: z.enum(['ok', 'warn', 'missing']),
  detail: z.string(),
  fixHint: z.string().optional(),
})

/** 一次预览通知：`seq` 单调递增，`deckRelPath` 为 null 表示只切换页签。 */
export const previewSignalSchema = z.object({
  seq: z.number(),
  deckRelPath: z.string().nullable(),
  tab: z.enum(['auto', 'canvas', 'reference']),
  workspaceRoot: z.string().nullable(),
  emittedAt: z.string(),
})

/** 长轮询请求：`afterSeq` 为 -1 表示只同步当前值、不重放历史；等待上限受 schema 约束。 */
export const waitPreviewSignalRequestSchema = z.object({
  afterSeq: z.number().int().min(-1),
  timeoutMs: z.number().int().min(100).max(30000).optional(),
})

/** 长轮询结果：`changed` 表示有新信号，`signal` 是当前最新的一条或 null。 */
export const waitPreviewSignalResultSchema = z.object({
  changed: z.boolean(),
  seq: z.number(),
  signal: previewSignalSchema.nullable(),
})

/** 体检报告：`ok` 表示必需项全部可用，`pythonBin` 在没找到解释器时为 null。 */
export const doctorReportSchema = z.object({
  ok: z.boolean(),
  pythonBin: z.string().nullable(),
  skillDir: z.string(),
  checks: z.array(doctorCheckSchema),
})
