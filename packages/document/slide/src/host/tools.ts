import type { JobHooks, JobOutcome, JobRegistry } from '@deepseek-ai/dsh-jobs'
import { defineTool, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'

import type { ImageGateway } from './imageGateway.ts'
import type { SlideService } from './service.ts'

declare module '@deepseek-ai/dsh-jobs' {
  interface JobKindMap {
    slide: 'slide'
  }
}

interface ToolsHostContext {
  tools: { register: (tool: ToolDefinition) => () => void }
  get?: (name: string) => unknown
}

const JSON_VALUE = { type: 'json' } as const

function asJson(value: unknown) {
  return JSON.parse(JSON.stringify(value)) as never
}

function resolveSessionWorkspace(
  ctx: ToolsHostContext,
  exec: ToolRunContext,
  explicit?: string,
): string | undefined {
  if (typeof explicit === 'string' && explicit.trim() !== '') {
    return explicit.trim()
  }
  const session = (exec.agent as { session?: unknown } | undefined)?.session
  const wd = ctx.get?.('workingDirectory') as
    | { get?: (s: unknown) => string; defaultDirectory?: string }
    | undefined
  if (session !== undefined && typeof wd?.get === 'function') {
    try {
      const cwd = wd.get(session)
      if (typeof cwd === 'string' && cwd.trim() !== '') return cwd
    } catch {
      // Fall through to service default resolution.
    }
  }
  if (typeof wd?.defaultDirectory === 'string' && wd.defaultDirectory.trim() !== '') {
    return wd.defaultDirectory
  }
  return undefined
}

function presentCall(title: string, kind: 'other' | 'execute', rawInput: unknown) {
  return { card: 'generic' as const, title, kind, rawInput }
}

/** Failure text one image generation reports back to the model. */
function imageFailureText(res: { reason: string; detail: string }): string {
  const hint =
    res.reason === 'no-credential'
      ? '配置生图凭据后重试，或改用「仅提示词」交付。'
      : res.reason === 'bad-size'
        ? '尺寸必须落在计费档位内且轴向为 16 的倍数，请改用 ratio + tier。'
        : res.reason === 'timed-out'
          ? '网关未在预算内返回，可调大 timeoutMs 或稍后重试。'
          : '检查网关地址、额度与网络。'
  return `生图失败（${res.reason}）：${res.detail}。${hint}`
}

/**
 * 注册本插件的 4 个工具；每个工具的展示文案与结果都按模型可见的形式写好。
 * @param ctx - 带 `tools` 服务的 Context。
 * @param service - 画稿服务，工具通过它读画稿与推送预览。
 * @param gateway - 生图网关，`slide_generate_image` 用它出图。
 * @returns 逐个注册的撤销函数，随插件 fiber 一起调用。
 */
export function registerSlideTools(
  ctx: ToolsHostContext,
  service: SlideService,
  gateway: ImageGateway,
): Array<() => void> {
  const disposers: Array<() => void> = []

  // 1. slide_doctor
  disposers.push(
    ctx.tools.register(
      defineTool({
        name: 'slide_doctor',
        description:
          'Check local slide-deck toolchain readiness: Python 3.10+, Pillow, python-pptx, Playwright/Chromium, bundled skill scripts, and whether the image gateway answers for the configured key.',
        parameters: {},
        isConcurrencySafe: () => true,
        output: {
          schema: JSON_VALUE,
          render: (_args, value) => {
            const report = value as {
              ok?: boolean
              checks?: Array<{ label: string; status: string; detail: string; fixHint?: string }>
            }
            const lines = (report.checks ?? []).map((c) => {
              const tag = c.status === 'ok' ? '[OK]' : c.status === 'warn' ? '[WARN]' : '[MISSING]'
              const fix = c.fixHint ? ` -> ${c.fixHint}` : ''
              return `${tag} ${c.label}: ${c.detail}${fix}`
            })
            return [
              {
                type: 'text',
                text: `Slide doctor (${report.ok ? 'ready' : 'missing dependencies'}):\n${lines.join('\n')}`,
              },
            ]
          },
        },
        presentCall: args => presentCall('检查幻灯片工具链', 'other', args),
        execute: (_args, exec) => service.runDoctor({}, exec.signal).then(asJson),
      }),
    ),
  )

  // 2. slide_generate_image
  disposers.push(
    ctx.tools.register(
      defineTool({
        name: 'slide_generate_image',
        description:
          'Generate slide imagery through the deployment image gateway and save it inside the workspace. Use this instead of `generate_image` for slide work: that tool ignores the aspect ratio and returns a square image, which breaks the 16:9 layout.\n\nThree modes:\n- `image` (default): one full page design draft. Without references it is text-to-image; with references it is image-to-image, which is how the approved cover becomes the master image for later pages.\n- `cutout`: one object on a real transparent background, for path-2 assets that HTML and PPTX keep editable. Do not fake transparency by drawing on a flat colour and keying it out.\n- `layers`: decompose a reference page into a composite plus transparent layers (background, subject, text), which is how stage two gets its assets without re-generating them.\n\nFraming comes from ratio + tier for pages, and from ratio alone for the other modes; never pass a literal pixel size unless the ratio presets genuinely cannot express what you need.',
        parameters: {
          prompt: {
            type: 'string',
            required: true,
            description: 'Full design brief for this one page, in the language the deck uses.',
          },
          outRelPath: {
            type: 'string',
            required: true,
            description:
              "Output image path relative to the workspace root, such as 'decks/talk/assets/reference/s1.png'.",
          },
          mode: {
            type: 'string',
            enum: ['image', 'cutout', 'layers'],
            description:
              "What to generate: a full page draft ('image', default), a transparent object cutout ('cutout'), or a layered decomposition of a reference page ('layers').",
          },
          ratio: {
            type: 'string',
            enum: ['16:9', '3:4', '9:16', '1:1'],
            description: 'Canvas ratio; defaults to 16:9.',
          },
          layers: {
            type: 'integer',
            description:
              "Layer count for mode 'layers', 2-10. The answer is the composite plus that many layers, in that order.",
          },
          async: {
            type: 'boolean',
            description:
              "Submit through the task endpoints and poll instead of blocking one request. Use it for slow renders (2K pages, large cutouts). Not accepted for mode 'layers'.",
          },
          tier: {
            type: 'string',
            enum: ['2k', '16mp'],
            description: 'Billed pixel tier; defaults to the configured tier (2k).',
          },
          size: {
            type: 'string',
            description:
              'Explicit WIDTHxHEIGHT inside a billed tier, overriding ratio + tier. Axes must be multiples of 16.',
          },
          references: {
            type: 'string',
            description:
              'Comma-separated reference image paths relative to the workspace root; the first one is the master image this page derives from.',
          },
          workspaceRoot: {
            type: 'string',
            description: 'Optional absolute workspace directory override.',
          },
        },
        isConcurrencySafe: () => true,
        output: {
          schema: JSON_VALUE,
          render: (_args, value) => {
            const res = value as {
              ok?: boolean
              reason?: string
              detail?: string
              relPath?: string
              files?: Array<{ relPath?: string; role?: string; layer?: number }>
              width?: number
              height?: number
              tier?: string | null
              mode?: string
              model?: string
              hasAlpha?: boolean
              usedReference?: boolean
              usedAsync?: boolean
              durationMs?: number
            }
            if (res.ok !== true) {
              return [{ type: 'text', text: imageFailureText({ reason: res.reason ?? 'failed', detail: res.detail ?? '' }) }]
            }
            const parts = [
              `Generated ${res.relPath} (${res.width}x${res.height}`,
              res.tier === null || res.tier === undefined ? '' : `, ${res.tier}`,
              res.hasAlpha === true ? ', alpha' : '',
              res.usedReference === true ? ', image-to-image' : ', text-to-image',
              res.usedAsync === true ? ', async task' : '',
              `) in ${Math.round((res.durationMs ?? 0) / 1000)}s with ${res.model ?? 'the gateway model'}.`,
            ]
            const files = res.files ?? []
            const fileLines = files.length > 1
              ? `\nFiles: ${files.map(f => `${f.role}${f.layer === undefined ? '' : `-${f.layer}`}=${f.relPath}`).join(', ')}`
              : ''
            return [{ type: 'text', text: `${parts.join('')}${fileLines}` }]
          },
        },
        presentCall: args => presentCall('生成幻灯片设计稿', 'execute', args),
        async execute(args, exec) {
          const workspaceRoot =
            resolveSessionWorkspace(
              ctx,
              exec,
              typeof args.workspaceRoot === 'string' ? args.workspaceRoot : undefined,
            ) ?? service.resolveWorkspaceRoot()
          if (workspaceRoot === null) {
            return asJson({ ok: false, reason: 'unwritable', detail: 'no workspace directory is available; pass workspaceRoot' })
          }
          const references = typeof args.references === 'string'
            ? args.references.split(',').map(item => item.trim()).filter(item => item !== '')
            : []
          const mode = args.mode === 'cutout' || args.mode === 'layers' ? args.mode : 'image'
          const result = await gateway.generate(
            {
              workspaceRoot,
              outRelPath: args.outRelPath,
              prompt: args.prompt,
              mode,
              ...(typeof args.ratio === 'string' ? { ratio: args.ratio } : {}),
              ...(typeof args.tier === 'string' ? { tier: args.tier } : {}),
              ...(typeof args.size === 'string' && args.size.trim() !== '' ? { size: args.size.trim() } : {}),
              ...(typeof args.layers === 'number' ? { layers: args.layers } : {}),
              ...(args.async === true ? { async: true } : {}),
              ...(references.length > 0 ? { references } : {}),
            },
            exec.signal,
          )
          if (result.ok) {
            service.notifyPreview({ tab: 'reference', workspaceRoot })
          }
          return asJson(result)
        },
      }),
    ),
  )

  // 3. slide_compile_pptx
  disposers.push(
    ctx.tools.register(
      defineTool({
        name: 'slide_compile_pptx',
        description:
          "Compile a deck's web/index.html into an editable native PowerPoint (.pptx) using the bundled html_to_pptx.py --audit. Supports optional background execution via DSH jobs.",
        parameters: {
          deckRelPath: {
            type: 'string',
            description:
              "Deck directory path relative to the workspace root (e.g. '.' or 'decks/my-deck'). Defaults to '.'.",
          },
          outRelPath: {
            type: 'string',
            description:
              "Optional output .pptx path relative to the workspace root. Defaults to '<deckRelPath>/dist/deck.pptx'.",
          },
          workspaceRoot: {
            type: 'string',
            description: 'Optional absolute workspace directory override.',
          },
          background: {
            type: 'boolean',
            description:
              'When true and DSH jobs service is available, run compilation as a background job and return a jobId.',
          },
        },
        output: {
          schema: JSON_VALUE,
          render: (_args, value) => {
            const res = value as {
              kind?: string
              jobId?: string
              ok?: boolean
              pptxRelPath?: string
              durationMs?: number
              error?: string
            }
            if (res.kind === 'background' && typeof res.jobId === 'string') {
              return [
                {
                  type: 'text',
                  text: `Started background PPTX compile job ${res.jobId}. Use job_output(wait=true) to await completion.`,
                },
              ]
            }
            if (res.ok) {
              return [
                {
                  type: 'text',
                  text: `Compiled PPTX successfully: ${res.pptxRelPath ?? 'dist/deck.pptx'} (${res.durationMs ?? 0}ms). You can deliver it to the user with present.`,
                },
              ]
            }
            return [
              {
                type: 'text',
                text: `PPTX compile failed: ${res.error ?? 'unknown error'}`,
              },
            ]
          },
        },
        presentCall: args => presentCall('编译原生 PPTX', 'execute', args),
        async execute(args, exec) {
          const workspaceRoot = resolveSessionWorkspace(
            ctx,
            exec,
            typeof args.workspaceRoot === 'string' ? args.workspaceRoot : undefined,
          )
          const deckRelPath =
            typeof args.deckRelPath === 'string' && args.deckRelPath.trim() !== ''
              ? args.deckRelPath.trim()
              : '.'
          const outRelPath =
            typeof args.outRelPath === 'string' && args.outRelPath.trim() !== ''
              ? args.outRelPath.trim()
              : undefined

          if (args.background === true) {
            const jobs = ctx.get?.('jobs') as JobRegistry | undefined
            if (jobs !== undefined && typeof jobs.start === 'function') {
              const jobId = jobs.start({
                kind: 'slide',
                label: `Compile PPTX (${deckRelPath})`,
                run: (): JobHooks => {
                  const controller = new AbortController()
                  const done = (async (): Promise<JobOutcome> => {
                    try {
                      const compiled = await service.compileDeckPptx(
                        {
                          ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
                          deckRelPath,
                          ...(outRelPath !== undefined ? { outRelPath } : {}),
                        },
                        controller.signal,
                      )
                      if (compiled.ok) {
                        service.notifyPreview({ deckRelPath, tab: 'canvas', workspaceRoot })
                        return {
                          status: 'completed',
                          detail: compiled.pptxRelPath,
                          result: `Compiled ${compiled.pptxRelPath} in ${compiled.durationMs}ms`,
                        }
                      }
                      return {
                        status: 'failed',
                        detail: deckRelPath,
                        result: compiled.error ?? compiled.stderr,
                      }
                    } catch (cause) {
                      if (controller.signal.aborted) {
                        return { status: 'killed', detail: deckRelPath, result: 'Cancelled' }
                      }
                      return {
                        status: 'failed',
                        detail: deckRelPath,
                        result: cause instanceof Error ? cause.message : String(cause),
                      }
                    }
                  })()
                  return {
                    done,
                    cancel: (reason) => {
                      if (!controller.signal.aborted) {
                        controller.abort(new Error(reason ?? 'cancelled'))
                      }
                    },
                  }
                },
              })
              return asJson({ kind: 'background', jobId, deckRelPath })
            }
          }

          const compiled = await service.compileDeckPptx(
            {
              ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
              deckRelPath,
              ...(outRelPath !== undefined ? { outRelPath } : {}),
            },
            exec.signal,
          )
          if (compiled.ok) {
            service.notifyPreview({ deckRelPath, tab: 'canvas', workspaceRoot })
          }
          return asJson(compiled)
        },
      }),
    ),
  )

  // 4. slide_open_preview
  disposers.push(
    ctx.tools.register(
      defineTool({
        name: 'slide_open_preview',
        description:
          "Expand the right-sidebar 幻灯片 preview panel and refresh the deck view (switching to 'reference' for the design drafts or 'canvas' for the live HTML deck). Call this immediately after generating or updating design drafts, HTML slides, or a PPTX.",
        parameters: {
          deckRelPath: {
            type: 'string',
            description:
              "Deck directory path relative to the workspace root (e.g. 'decks/my-deck' or '.'). Optional.",
          },
          tab: {
            type: 'string',
            enum: ['auto', 'reference', 'canvas'],
            description:
              "Preferred view tab: 'reference' for design drafts, 'canvas' for live HTML slides, or 'auto'. Defaults to 'auto'.",
          },
          workspaceRoot: {
            type: 'string',
            description: 'Optional absolute workspace directory override.',
          },
        },
        isConcurrencySafe: () => true,
        output: {
          schema: JSON_VALUE,
          render: (_args, value) => {
            const sig = value as { deckRelPath?: string | null; tab?: string }
            const target = sig.deckRelPath ? ` (${sig.deckRelPath})` : ''
            return [
              {
                type: 'text',
                text: `Opened the 幻灯片 preview${target} on tab=${sig.tab ?? 'auto'}.`,
              },
            ]
          },
        },
        presentCall: args => presentCall('展开幻灯片预览栏', 'other', args),
        execute(args, exec) {
          const workspaceRoot = resolveSessionWorkspace(
            ctx,
            exec,
            typeof args.workspaceRoot === 'string' ? args.workspaceRoot : undefined,
          )
          const deckRelPath =
            typeof args.deckRelPath === 'string' && args.deckRelPath.trim() !== ''
              ? args.deckRelPath.trim()
              : null
          const rawTab = typeof args.tab === 'string' ? args.tab : 'auto'
          const tab =
            rawTab === 'reference' || rawTab === 'canvas' ? rawTab : 'auto'
          const signal = service.notifyPreview({ deckRelPath, tab, workspaceRoot })
          return asJson({ ok: true, ...signal })
        },
      }),
    ),
  )

  return disposers
}
