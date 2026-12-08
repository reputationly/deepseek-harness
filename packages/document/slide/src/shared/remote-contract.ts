/**
 * 本插件 Remote 调用的包标识、命名空间与逐方法描述符（含请求/结果校验器）。
 * Host 侧的 Typert 注册与 Client 侧的 `ctx.remote.$mount` 共用这一份描述符，
 * 改方法签名或线格式时必须同时改 `src/shared/schemas.ts`。
 */

import type { InvocationDescriptor } from '@deepseek-ai/dsh-typert-protocol'
import type { z } from 'zod'

import {
  brandAssetsResultSchema,
  compileDeckPptxRequestSchema,
  compileDeckPptxResultSchema,
  deckHtmlPreviewRequestSchema,
  deckHtmlPreviewResultSchema,
  doctorReportSchema,
  doctorRequestSchema,
  emptyRequestSchema,
  scanDecksRequestSchema,
  scanDecksResultSchema,
  waitPreviewSignalRequestSchema,
  waitPreviewSignalResultSchema,
  workspaceImageRequestSchema,
  workspaceImageResultSchema,
} from './schemas.ts'

/** 包名，同时是 Typert 贡献身份与方法 id 的前缀。 */
export const PACKAGE_NAME = '@deepseek-ai/dsh-slide'
/** Cordis 服务键与 wire 命名空间；Client 通过 `remote.slide` 访问。 */
export const REMOTE_NAMESPACE = 'slide'

function codec(typeSymbol: string, schema: z.ZodType) {
  return { mode: 'strict' as const, typeSymbol, create: () => schema }
}

function jsonParam(
  name: string,
  typeSymbol: string,
  schema: z.ZodType,
): InvocationDescriptor['parameters'][number] {
  return {
    name,
    wire: name,
    source: 'json',
    codec: codec(typeSymbol, schema),
  }
}

function invocation(
  method: string,
  request: z.ZodType,
  result: z.ZodType,
): InvocationDescriptor {
  return {
    id: `${PACKAGE_NAME}#${REMOTE_NAMESPACE}/${method}`,
    service: REMOTE_NAMESPACE,
    namespace: REMOTE_NAMESPACE,
    method,
    invocation: { kind: 'direct' },
    parameters: [jsonParam('request', `${PACKAGE_NAME}#${method}Request`, request)],
    cancellation: { parameter: 'signal' },
    result: codec(`${PACKAGE_NAME}#${method}Result`, result),
    sourceLocation: { file: 'src/host/service.ts', line: 1, column: 1 },
  }
}

/** 8 个 Remote 方法的描述符，按 Client 调用的方法名索引。 */
export const SLIDE_INVOCATIONS: readonly InvocationDescriptor[] = [
  invocation('getBrandAssets', emptyRequestSchema, brandAssetsResultSchema),
  invocation('scanDecks', scanDecksRequestSchema, scanDecksResultSchema),
  invocation('getDeckHtmlPreview', deckHtmlPreviewRequestSchema, deckHtmlPreviewResultSchema),
  invocation('getStandaloneDeckHtml', deckHtmlPreviewRequestSchema, deckHtmlPreviewResultSchema),
  invocation('getWorkspaceImageDataUrl', workspaceImageRequestSchema, workspaceImageResultSchema),
  invocation('compileDeckPptx', compileDeckPptxRequestSchema, compileDeckPptxResultSchema),
  invocation('runDoctor', doctorRequestSchema, doctorReportSchema),
  invocation('waitForPreviewSignal', waitPreviewSignalRequestSchema, waitPreviewSignalResultSchema),
]
