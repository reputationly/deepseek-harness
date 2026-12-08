import type { JobHooks, JobRegistry } from '@deepseek-ai/dsh-jobs'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { describe, expect, it, vi } from 'vitest'

import type { ImageGateway } from '../src/host/imageGateway.ts'
import type { SlideService } from '../src/host/service.ts'
import { registerSlideTools } from '../src/host/tools.ts'
import type { PreviewSignal } from '../src/shared/types.ts'

interface Harness {
  readonly tools: Map<string, ToolDefinition>
  readonly service: {
    notifyPreview: ReturnType<typeof vi.fn>
    resolveWorkspaceRoot: ReturnType<typeof vi.fn>
    compileDeckPptx: ReturnType<typeof vi.fn>
    runDoctor: ReturnType<typeof vi.fn>
  }
  readonly gateway: { generate: ReturnType<typeof vi.fn> }
  readonly disposers: Array<() => void>
  readonly services: Record<string, unknown>
}

const WORKSPACE = '/workspace'

/** A real-Cordis-free host: tools lands in a map, optional services come from `ctx.get`. */
function harness(options: { workspaceRoot?: string | null; compile?: unknown; doctor?: unknown } = {}): Harness {
  const tools = new Map<string, ToolDefinition>()
  const services: Record<string, unknown> = {}
  const service = {
    notifyPreview: vi.fn(
      (request: { deckRelPath?: string | null; tab?: string }): PreviewSignal => ({
        seq: 1,
        deckRelPath: request.deckRelPath ?? null,
        tab: (request.tab ?? 'auto') as PreviewSignal['tab'],
        workspaceRoot: WORKSPACE,
        emittedAt: '2026-01-01T00:00:00.000Z',
      }),
    ),
    resolveWorkspaceRoot: vi.fn(() => (options.workspaceRoot === undefined ? WORKSPACE : options.workspaceRoot)),
    compileDeckPptx: vi.fn(async () =>
      options.compile ?? {
        ok: true,
        deckRelPath: 'decks/demo',
        htmlPath: `${WORKSPACE}/decks/demo/web/index.html`,
        outPath: `${WORKSPACE}/decks/demo/dist/deck.pptx`,
        pptxRelPath: 'decks/demo/dist/deck.pptx',
        durationMs: 1200,
        stdout: '',
        stderr: '',
      }),
    runDoctor: vi.fn(async () =>
      options.doctor ?? { ok: true, pythonBin: 'python3', skillDir: '/pkg/skill', checks: [] }),
  }
  const gateway = { generate: vi.fn(async () => ({ ok: true })) }
  const ctx = {
    tools: {
      register: (tool: ToolDefinition) => {
        tools.set(tool.name, tool)
        return () => tools.delete(tool.name)
      },
    },
    get: (name: string) => services[name],
  }
  const disposers = registerSlideTools(
    ctx,
    service as unknown as SlideService,
    gateway as unknown as ImageGateway,
  )
  return { tools, service, gateway, disposers, services }
}

function exec(options: { session?: object; signal?: AbortSignal } = {}): ToolRunContext {
  return {
    signal: options.signal ?? new AbortController().signal,
    ...(options.session === undefined ? {} : { agent: { session: options.session } }),
  } as unknown as ToolRunContext
}

function tool(state: Harness, name: string): ToolDefinition {
  const found = state.tools.get(name)
  if (found === undefined) throw new Error(`${name} is not registered`)
  return found
}

function render(state: Harness, name: string, value: unknown): string {
  const definition = tool(state, name)
  const blocks = definition.output?.render?.({}, value as never) ?? []
  return blocks.map(block => (block as { text?: string }).text ?? '').join('\n')
}

describe('tool registration', () => {
  it('registers the four tools and removes each on disposal', () => {
    const state = harness()
    expect([...state.tools.keys()].sort()).toEqual([
      'slide_compile_pptx',
      'slide_doctor',
      'slide_generate_image',
      'slide_open_preview',
    ])
    for (const dispose of state.disposers) dispose()
    expect(state.tools.size).toBe(0)
  })

  it('declares which tools are safe to run beside other calls', () => {
    const state = harness()
    expect(tool(state, 'slide_doctor').isConcurrencySafe?.({})).toBe(true)
    expect(tool(state, 'slide_generate_image').isConcurrencySafe?.({ prompt: 'p', outRelPath: 's1.png' })).toBe(true)
    expect(tool(state, 'slide_open_preview').isConcurrencySafe?.({})).toBe(true)
    // Compilation is not declared concurrent-safe, so the schedule treats it as exclusive.
    const compile = tool(state, 'slide_compile_pptx')
    expect(Object.hasOwn(compile, 'isConcurrencySafe')).toBe(false)
  })
})

describe('slide_doctor', () => {
  it('runs the doctor with the tool call signal and renders one line per check', async () => {
    const state = harness({
      doctor: {
        ok: false,
        pythonBin: null,
        skillDir: '/pkg/skill',
        checks: [
          { id: 'scripts', label: 'slide 脚本', status: 'ok', detail: '已就绪' },
          { id: 'python', label: 'Python 3.10+', status: 'warn', detail: '3.9', fixHint: '升级 Python' },
          { id: 'python-deps', label: '依赖', status: 'missing', detail: '缺少 Pillow' },
        ],
      },
    })
    const controller = new AbortController()
    const value = await tool(state, 'slide_doctor').execute({}, exec({ signal: controller.signal }))
    expect(state.service.runDoctor).toHaveBeenCalledWith({}, controller.signal)

    expect(render(state, 'slide_doctor', value)).toBe(
      [
        'Slide doctor (missing dependencies):',
        '[OK] slide 脚本: 已就绪',
        '[WARN] Python 3.10+: 3.9 -> 升级 Python',
        '[MISSING] 依赖: 缺少 Pillow',
      ].join('\n'),
    )
    expect(render(state, 'slide_doctor', { ok: true, checks: [] })).toBe('Slide doctor (ready):\n')
    expect(render(state, 'slide_doctor', {})).toBe('Slide doctor (missing dependencies):\n')
  })

  it('presents the call as a non-executing card', () => {
    const state = harness()
    expect(tool(state, 'slide_doctor').presentCall?.({})).toEqual({
      card: 'generic',
      title: '检查幻灯片工具链',
      kind: 'other',
      rawInput: {},
    })
  })
})

describe('slide_generate_image', () => {
  const fullArgs = {
    prompt: 'cover',
    outRelPath: 'decks/demo/assets/reference/s1.png',
    mode: 'layers',
    ratio: '3:4',
    tier: '16mp',
    size: ' 1760x2368 ',
    layers: 3,
    async: true,
    references: ' master.png , ,detail.png ',
  }

  it('forwards every declared option and wakes the reference preview on success', async () => {
    const state = harness()
    await tool(state, 'slide_generate_image').execute(fullArgs, exec())

    expect(state.gateway.generate).toHaveBeenCalledWith(
      {
        workspaceRoot: WORKSPACE,
        outRelPath: fullArgs.outRelPath,
        prompt: 'cover',
        mode: 'layers',
        ratio: '3:4',
        tier: '16mp',
        size: '1760x2368',
        layers: 3,
        async: true,
        references: ['master.png', 'detail.png'],
      },
      expect.anything(),
    )
    expect(state.service.notifyPreview).toHaveBeenCalledWith({ tab: 'reference', workspaceRoot: WORKSPACE })
  })

  it('leaves unset options out of the request instead of sending placeholders', async () => {
    const state = harness()
    await tool(state, 'slide_generate_image').execute({ prompt: 'p', outRelPath: 's1.png' }, exec())
    expect(state.gateway.generate).toHaveBeenCalledWith(
      { workspaceRoot: WORKSPACE, outRelPath: 's1.png', prompt: 'p', mode: 'image' },
      expect.anything(),
    )
    expect(state.service.notifyPreview).toHaveBeenCalledWith({ tab: 'reference', workspaceRoot: WORKSPACE })
  })

  it('refuses to guess a workspace and never reaches the gateway', async () => {
    const state = harness({ workspaceRoot: null })
    const value = await tool(state, 'slide_generate_image').execute({ prompt: 'p', outRelPath: 's1.png' }, exec())
    expect(state.gateway.generate).not.toHaveBeenCalled()
    expect(value).toMatchObject({ ok: false, reason: 'unwritable' })
  })

  it('takes the explicit workspace argument, trimmed, over the service default', async () => {
    const state = harness()
    await tool(state, 'slide_generate_image').execute(
      { prompt: 'p', outRelPath: 's1.png', workspaceRoot: '  /custom  ' },
      exec(),
    )
    expect(state.gateway.generate).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceRoot: '/custom' }),
      expect.anything(),
    )
  })

  it('falls back through the session working directory to the service default', async () => {
    const session = { id: 'session-1' }
    const bySession = harness()
    bySession.services.workingDirectory = { get: (target: unknown) => (target === session ? '/from-session' : '') }
    await tool(bySession, 'slide_generate_image').execute({ prompt: 'p', outRelPath: 's1.png' }, exec({ session }))
    expect(bySession.gateway.generate).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceRoot: '/from-session' }),
      expect.anything(),
    )

    const byDefaultDirectory = harness()
    byDefaultDirectory.services.workingDirectory = {
      get: () => {
        throw new Error('no session directory')
      },
      defaultDirectory: '/from-default',
    }
    await tool(byDefaultDirectory, 'slide_generate_image').execute({ prompt: 'p', outRelPath: 's1.png' }, exec({ session }))
    expect(byDefaultDirectory.gateway.generate).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceRoot: '/from-default' }),
      expect.anything(),
    )

    const noService = harness()
    noService.services.workingDirectory = { get: () => '   ' }
    await tool(noService, 'slide_generate_image').execute({ prompt: 'p', outRelPath: 's1.png' }, exec({ session }))
    expect(noService.gateway.generate).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceRoot: WORKSPACE }),
      expect.anything(),
    )
  })

  it('renders the generated artifact, its optional traits, and the layer manifest', () => {
    const state = harness()
    expect(
      render(state, 'slide_generate_image', {
        ok: true,
        relPath: 'decks/demo/assets/reference/s1.png',
        width: 2720,
        height: 1536,
        tier: '2k',
        model: 'slide-image',
        hasAlpha: true,
        usedReference: true,
        usedAsync: true,
        durationMs: 16_400,
        files: [
          { relPath: 'composite.png', role: 'composite' },
          { relPath: 'layer1.png', role: 'background', layer: 1 },
        ],
      }),
    ).toBe(
      'Generated decks/demo/assets/reference/s1.png (2720x1536, 2k, alpha, image-to-image, async task) in 16s with slide-image.'
      + '\nFiles: composite=composite.png, background-1=layer1.png',
    )

    expect(
      render(state, 'slide_generate_image', {
        ok: true,
        relPath: 's1.png',
        width: 1920,
        height: 1080,
        tier: null,
        files: [{ relPath: 's1.png', role: 'image' }],
      }),
    ).toBe('Generated s1.png (1920x1080, text-to-image) in 0s with the gateway model.')
  })

  it('omits the file manifest when a single artifact was written', () => {
    const state = harness()
    expect(render(state, 'slide_generate_image', { ok: true, relPath: 's1.png', width: 16, height: 16 })).toBe(
      'Generated s1.png (16x16, text-to-image) in 0s with the gateway model.',
    )
  })

  it('explains each failure reason with the action that fixes it', () => {
    const state = harness()
    const cases: Array<[string, string]> = [
      ['no-credential', '配置生图凭据后重试'],
      ['bad-size', '请改用 ratio + tier'],
      ['timed-out', '可调大 timeoutMs'],
      ['unreachable', '检查网关地址、额度与网络'],
    ]
    for (const [reason, hint] of cases) {
      const text = render(state, 'slide_generate_image', { ok: false, reason, detail: 'detail' })
      expect(text).toContain(`生图失败（${reason}）：detail。`)
      expect(text).toContain(hint)
    }
    // A gateway that reports no reason at all still produces a sentence the model can act on.
    expect(render(state, 'slide_generate_image', { ok: false })).toContain('生图失败（failed）：。')
  })

  it('rejects an unknown mode or a missing required argument before the gateway runs', async () => {
    const state = harness()
    await expect(
      tool(state, 'slide_generate_image').execute({ prompt: 'p', outRelPath: 's1.png', mode: 'bogus' }, exec()),
    ).rejects.toThrow(/mode/u)
    await expect(
      tool(state, 'slide_generate_image').execute({ prompt: 'p' }, exec()),
    ).rejects.toThrow(/outRelPath/u)
    expect(state.gateway.generate).not.toHaveBeenCalled()
  })

  it('presents the call as an executing card, and falls back to a generic card on replay of invalid args', () => {
    const state = harness()
    const generate = tool(state, 'slide_generate_image')
    expect(generate.presentCall?.({ prompt: 'p', outRelPath: 's1.png' })).toMatchObject({
      card: 'generic',
      title: '生成幻灯片设计稿',
      kind: 'execute',
    })
    // Replayed args from an older schema never throw; they yield no card at all.
    expect(generate.presentCall?.({ prompt: 'p' })).toBeUndefined()
  })
})

describe('slide_compile_pptx', () => {
  const compiledOk = {
    ok: true,
    deckRelPath: 'decks/demo',
    htmlPath: '/workspace/decks/demo/web/index.html',
    outPath: '/workspace/decks/demo/dist/deck.pptx',
    pptxRelPath: 'decks/demo/dist/deck.pptx',
    durationMs: 1200,
    stdout: '',
    stderr: '',
  }

  it('compiles in the foreground, normalizes paths, and refreshes the canvas preview', async () => {
    const state = harness({ compile: compiledOk })
    const value = await tool(state, 'slide_compile_pptx').execute(
      { deckRelPath: '  decks/demo  ', outRelPath: '  out/deck.pptx ' },
      exec(),
    )

    expect(state.service.compileDeckPptx).toHaveBeenCalledWith(
      { deckRelPath: 'decks/demo', outRelPath: 'out/deck.pptx' },
      expect.anything(),
    )
    // The compile path leaves workspace resolution to the service, so it forwards no override.
    expect(state.service.notifyPreview).toHaveBeenCalledWith({
      deckRelPath: 'decks/demo',
      tab: 'canvas',
      workspaceRoot: undefined,
    })
    expect(value).toMatchObject({ ok: true })
  })

  it('defaults the deck to the workspace root and leaves an empty output path unset', async () => {
    const state = harness({ compile: compiledOk })
    await tool(state, 'slide_compile_pptx').execute({ deckRelPath: '   ', outRelPath: '  ' }, exec())
    expect(state.service.compileDeckPptx).toHaveBeenCalledWith({ deckRelPath: '.' }, expect.anything())
    expect(state.service.notifyPreview).toHaveBeenCalledWith(
      expect.objectContaining({ deckRelPath: '.' }),
    )
  })

  it('forwards an explicit workspace and output path into the compile request', async () => {
    const state = harness({ compile: compiledOk })
    await tool(state, 'slide_compile_pptx').execute(
      { deckRelPath: 'decks/demo', workspaceRoot: ' /custom ', outRelPath: 'out/deck.pptx' },
      exec(),
    )
    expect(state.service.compileDeckPptx).toHaveBeenCalledWith(
      { workspaceRoot: '/custom', deckRelPath: 'decks/demo', outRelPath: 'out/deck.pptx' },
      expect.anything(),
    )
    expect(state.service.notifyPreview).toHaveBeenCalledWith({
      deckRelPath: 'decks/demo',
      tab: 'canvas',
      workspaceRoot: '/custom',
    })
  })

  it('stays silent about the preview when the compile fails', async () => {
    const state = harness({ compile: { ...compiledOk, ok: false, error: 'python exploded' } })
    await tool(state, 'slide_compile_pptx').execute({ deckRelPath: 'decks/demo' }, exec())
    expect(state.service.notifyPreview).not.toHaveBeenCalled()
  })

  it('runs in the foreground when no jobs service is mounted', async () => {
    const state = harness({ compile: compiledOk })
    const value = await tool(state, 'slide_compile_pptx').execute({ deckRelPath: 'decks/demo', background: true }, exec())
    expect(state.service.compileDeckPptx).toHaveBeenCalledTimes(1)
    expect(value).toMatchObject({ ok: true })
  })

  it('hands a background compile to the jobs service and reports a job id', async () => {
    const state = harness({ compile: compiledOk })
    const hooks: JobHooks[] = []
    const jobs: Partial<JobRegistry> = {
      start: () => {
        const hook = { done: Promise.resolve({ status: 'completed', detail: '', result: '' }), cancel: () => {} } as JobHooks
        hooks.push(hook)
        return 'job-1' as never
      },
    }
    state.services.jobs = jobs

    const value = await tool(state, 'slide_compile_pptx').execute(
      { deckRelPath: 'decks/demo', background: true },
      exec(),
    )
    expect(value).toMatchObject({ kind: 'background', jobId: 'job-1', deckRelPath: 'decks/demo' })
    expect(hooks).toHaveLength(1)
    expect(render(state, 'slide_compile_pptx', value)).toBe(
      'Started background PPTX compile job job-1. Use job_output(wait=true) to await completion.',
    )
  })

  it('completes a background job after a successful compile and refreshes the preview', async () => {
    const state = harness({ compile: compiledOk })
    const hooks: JobHooks[] = []
    state.services.jobs = {
      start: () => {
        const run = (state.services.jobs as { pendingRun?: () => JobHooks }).pendingRun
        void run
        return 'job-2' as never
      },
    }
    // Capture the hooks the tool builds instead of running the registry for real.
    let started: JobHooks | undefined
    state.services.jobs = {
      start: (request: { run: () => JobHooks }) => {
        started = request.run()
        hooks.push(started)
        return 'job-2' as never
      },
    }
    await tool(state, 'slide_compile_pptx').execute({ deckRelPath: 'decks/demo', background: true }, exec())
    if (started === undefined) throw new Error('the job runner was never built')
    expect(await started.done).toEqual({
      status: 'completed',
      detail: 'decks/demo/dist/deck.pptx',
      result: 'Compiled decks/demo/dist/deck.pptx in 1200ms',
    })
    expect(state.service.notifyPreview).toHaveBeenCalledWith({
      deckRelPath: 'decks/demo',
      tab: 'canvas',
      workspaceRoot: undefined,
    })
  })

  it('carries an explicit workspace and output path through a background compile', async () => {
    const state = harness({ compile: compiledOk })
    let started: JobHooks | undefined
    state.services.jobs = {
      start: (request: { run: () => JobHooks }) => {
        started = request.run()
        return 'job-2b' as never
      },
    }
    await tool(state, 'slide_compile_pptx').execute(
      { deckRelPath: 'decks/demo', background: true, workspaceRoot: '/custom', outRelPath: 'out/deck.pptx' },
      exec(),
    )
    if (started === undefined) throw new Error('the job runner was never built')
    await started.done
    expect(state.service.compileDeckPptx).toHaveBeenCalledWith(
      { workspaceRoot: '/custom', deckRelPath: 'decks/demo', outRelPath: 'out/deck.pptx' },
      expect.anything(),
    )
    expect(state.service.notifyPreview).toHaveBeenCalledWith({
      deckRelPath: 'decks/demo',
      tab: 'canvas',
      workspaceRoot: '/custom',
    })
  })

  it('reports a failed background compile using the compiler error, then stderr', async () => {
    for (const [compile, expected] of [
      [{ ok: false, deckRelPath: 'd', htmlPath: '', outPath: '', pptxRelPath: '', durationMs: 1, stdout: '', stderr: 'stderr tail', error: 'error head' }, 'error head'],
      [{ ok: false, deckRelPath: 'd', htmlPath: '', outPath: '', pptxRelPath: '', durationMs: 1, stdout: '', stderr: 'stderr tail' }, 'stderr tail'],
    ] as const) {
      const state = harness({ compile })
      let started: JobHooks | undefined
      state.services.jobs = {
        start: (request: { run: () => JobHooks }) => {
          started = request.run()
          return 'job-3' as never
        },
      }
      await tool(state, 'slide_compile_pptx').execute({ deckRelPath: 'decks/demo', background: true }, exec())
      if (started === undefined) throw new Error('the job runner was never built')
      expect(await started.done).toEqual({ status: 'failed', detail: 'decks/demo', result: expected })
    }
  })

  it('reports a killed background job when the compiler throws after cancellation', async () => {
    const state = harness()
    let hooks: JobHooks | undefined
    state.services.jobs = {
      start: (request: { run: () => JobHooks }) => {
        hooks = request.run()
        return 'job-4' as never
      },
    }
    state.service.compileDeckPptx = vi.fn(
      (_request: unknown, signal: AbortSignal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(new Error('aborted by caller'))
        })
      }),
    )
    await tool(state, 'slide_compile_pptx').execute({ deckRelPath: 'decks/demo', background: true }, exec())
    if (hooks === undefined) throw new Error('the job runner was never built')
    hooks.cancel('user cancelled')
    // A second cancel after the first must not replace the reason or re-abort the compiler.
    hooks.cancel('again')
    expect(await hooks.done).toEqual({ status: 'killed', detail: 'decks/demo', result: 'Cancelled' })

    const noReason = harness()
    let defaultReasonHooks: JobHooks | undefined
    noReason.services.jobs = {
      start: (request: { run: () => JobHooks }) => {
        defaultReasonHooks = request.run()
        return 'job-4b' as never
      },
    }
    noReason.service.compileDeckPptx = vi.fn(
      (_request: unknown, signal: AbortSignal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(new Error('cancelled without a reason'))
        })
      }),
    )
    await tool(noReason, 'slide_compile_pptx').execute({ deckRelPath: 'decks/demo', background: true }, exec())
    if (defaultReasonHooks === undefined) throw new Error('the job runner was never built')
    defaultReasonHooks.cancel()
    expect(await defaultReasonHooks.done).toEqual({ status: 'killed', detail: 'decks/demo', result: 'Cancelled' })
  })

  it('reports a failure for a background compile that throws without cancellation', async () => {
    const state = harness({
      compile: undefined,
    })
    let hooks: JobHooks | undefined
    state.services.jobs = {
      start: (request: { run: () => JobHooks }) => {
        hooks = request.run()
        return 'job-5' as never
      },
    }
    state.service.compileDeckPptx.mockRejectedValueOnce(new Error('python missing'))
    await tool(state, 'slide_compile_pptx').execute({ deckRelPath: 'decks/demo', background: true }, exec())
    if (hooks === undefined) throw new Error('the job runner was never built')
    expect(await hooks.done).toEqual({ status: 'failed', detail: 'decks/demo', result: 'python missing' })

    const nonError = harness()
    let otherHooks: JobHooks | undefined
    nonError.services.jobs = {
      start: (request: { run: () => JobHooks }) => {
        otherHooks = request.run()
        return 'job-6' as never
      },
    }
    nonError.service.compileDeckPptx.mockRejectedValueOnce('plain string failure')
    await tool(nonError, 'slide_compile_pptx').execute({ deckRelPath: 'decks/demo', background: true }, exec())
    if (otherHooks === undefined) throw new Error('the job runner was never built')
    expect(await otherHooks.done).toEqual({ status: 'failed', detail: 'decks/demo', result: 'plain string failure' })
  })

  it('presents the compile call as an executing card', () => {
    const state = harness()
    expect(tool(state, 'slide_compile_pptx').presentCall?.({ deckRelPath: 'decks/demo' })).toMatchObject({
      card: 'generic',
      title: '编译原生 PPTX',
      kind: 'execute',
    })
  })

  it('renders both foreground outcomes', () => {
    const state = harness()
    expect(render(state, 'slide_compile_pptx', compiledOk)).toBe(
      'Compiled PPTX successfully: decks/demo/dist/deck.pptx (1200ms). You can deliver it to the user with present.',
    )
    expect(render(state, 'slide_compile_pptx', { ok: false, error: 'python exploded' })).toBe(
      'PPTX compile failed: python exploded',
    )
    expect(render(state, 'slide_compile_pptx', { ok: false })).toBe('PPTX compile failed: unknown error')
    // A compiler result missing the optional fields still renders a complete sentence.
    expect(render(state, 'slide_compile_pptx', { ok: true })).toBe(
      'Compiled PPTX successfully: dist/deck.pptx (0ms). You can deliver it to the user with present.',
    )
  })
})

describe('slide_open_preview', () => {
  it('notifies the preview with the normalized deck and tab', async () => {
    const state = harness()
    const value = await tool(state, 'slide_open_preview').execute(
      { deckRelPath: '  decks/demo ', tab: 'canvas' },
      exec(),
    )
    // Preview resolution stays with the service unless the call carries a session directory.
    expect(state.service.notifyPreview).toHaveBeenCalledWith({
      deckRelPath: 'decks/demo',
      tab: 'canvas',
      workspaceRoot: undefined,
    })
    expect(value).toMatchObject({ ok: true, deckRelPath: 'decks/demo', tab: 'canvas' })
  })

  it('falls back to the automatic tab and leaves a blank deck path null', async () => {
    const state = harness()
    const value = await tool(state, 'slide_open_preview').execute({ deckRelPath: '   ', tab: 'auto' }, exec())
    expect(state.service.notifyPreview).toHaveBeenCalledWith({
      deckRelPath: null,
      tab: 'auto',
      workspaceRoot: undefined,
    })
    expect(render(state, 'slide_open_preview', value)).toBe('Opened the 幻灯片 preview on tab=auto.')
  })

  it('forwards the session working directory as the workspace override', async () => {
    const state = harness()
    const session = { id: 'session-1' }
    state.services.workingDirectory = { get: () => '/from-session' }
    await tool(state, 'slide_open_preview').execute({ deckRelPath: 'decks/demo' }, exec({ session }))
    expect(state.service.notifyPreview).toHaveBeenCalledWith({
      deckRelPath: 'decks/demo',
      tab: 'auto',
      workspaceRoot: '/from-session',
    })
  })

  it('takes an explicit workspace override for the preview request', async () => {
    const state = harness()
    await tool(state, 'slide_open_preview').execute({ deckRelPath: 'decks/demo', workspaceRoot: ' /custom ' }, exec())
    expect(state.service.notifyPreview).toHaveBeenCalledWith({
      deckRelPath: 'decks/demo',
      tab: 'auto',
      workspaceRoot: '/custom',
    })
  })

  it('rejects a tab the tool does not declare', async () => {
    const state = harness()
    await expect(
      tool(state, 'slide_open_preview').execute({ tab: 'unknown' }, exec()),
    ).rejects.toThrow(/tab/u)
  })

  it('renders the targeted deck in the result', () => {
    const state = harness()
    expect(render(state, 'slide_open_preview', { deckRelPath: 'decks/demo', tab: 'reference' })).toBe(
      'Opened the 幻灯片 preview (decks/demo) on tab=reference.',
    )
    expect(render(state, 'slide_open_preview', { deckRelPath: 'decks/demo' })).toBe(
      'Opened the 幻灯片 preview (decks/demo) on tab=auto.',
    )
  })

  it('presents the call as a non-executing card', () => {
    const state = harness()
    expect(tool(state, 'slide_open_preview').presentCall?.({ deckRelPath: 'd' })).toMatchObject({
      card: 'generic',
      title: '展开幻灯片预览栏',
      kind: 'other',
    })
  })
})
