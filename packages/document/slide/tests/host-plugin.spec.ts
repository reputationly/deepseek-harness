import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Context, Service } from '@deepseek-ai/cordis'
import { SkillRegistry } from '@deepseek-ai/dsh-skill'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { TypertContribution } from '@deepseek-ai/dsh-typert-registry'
import { afterEach, describe, expect, it } from 'vitest'

import * as hostPlugin from '../src/host/index.ts'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

describe('Cordis Host plugin registration & runtime wiring', () => {
  it('registers slide SkillProvider, Host tools, and TypertRemoteService on a real Cordis Context', async () => {
    const ws = await mkdtemp(join(tmpdir(), 'dsh-oil-cordis-ws-'))
    tempDirs.push(ws)

    const ctx = new Context()
    const skillRegistry = new SkillRegistry(ctx)
    const registeredTools = new Map<string, ToolDefinition>()
    // The Host dispatch table resolves a Remote call only from a strict definition, so the
    // plugin registers its hand-written manifest; record what it commits.
    const typertContributions: TypertContribution[] = []
    ctx.provide('typert')
    ctx.set('typert', {
      register: (contribution: TypertContribution) => {
        typertContributions.push(contribution)
        return () => {
          typertContributions.splice(typertContributions.indexOf(contribution), 1)
        }
      },
    } as never)

    ctx.provide('tools')
    ctx.set('tools', {
      register: (tool: ToolDefinition) => {
        registeredTools.set(tool.name, tool)
        return () => {
          registeredTools.delete(tool.name)
        }
      },
    } as never)

    ctx.provide('credentials')
    ctx.set('credentials', {
      describe: async (ref: string) => ({
        configured: ref === 'AURORA_API_KEY',
        writable: true,
        source: 'mock-credentials',
      }),
      resolve: async (ref: string) =>
        ref === 'AURORA_API_KEY' ? { value: 'mock-secret-token' } : undefined,
    } as never)

    // The gateway probe is stubbed: this test covers registration, not the network.
    const fetchCalls: string[] = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: string | URL) => {
      fetchCalls.push(String(input))
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch

    const fiber = ctx.plugin(hostPlugin, {
      defaultWorkspaceRoot: ws,
      image: {
        baseURL: 'https://gateway.test/v1',
        apiKeyEnv: 'AURORA_API_KEY',
        model: 'minimax-h3-image',
        cutoutModel: 'qwen-image-pro',
        layersModel: 'design-layer-2',
        tier: '2k',
        timeoutMs: 5000,
        pollIntervalMs: 200,
        appendModePrompts: true,
      },
    })
    await Promise.resolve()

    // 1. Real SkillRegistry check
    const listedSkills = await skillRegistry.list()
    const oilSkillSummary = listedSkills.find(s => s.name === 'slide-studio')
    expect(oilSkillSummary).toBeDefined()
    expect(oilSkillSummary!.resourceBase?.kind).toBe('directory')

    const loadedSkill = await skillRegistry.get('slide-studio')
    expect(loadedSkill).toBeDefined()
    expect(loadedSkill!.content).toContain('slide_doctor')
    expect(loadedSkill!.content).toContain('slide_generate_image')
    expect(loadedSkill!.content).toContain('slide_compile_pptx')
    expect(loadedSkill!.content).toContain('slide_open_preview')

    // 2. Host tools registered (no style picker tool)
    expect([...registeredTools.keys()].sort()).toEqual([
      'slide_compile_pptx',
      'slide_doctor',
      'slide_generate_image',
      'slide_open_preview',
    ])

    // 2b. The Typert manifest reaches the registry Host dispatch reads.
    expect(typertContributions).toHaveLength(1)
    const contribution = typertContributions[0]!
    expect(contribution.package).toBe('@deepseek-ai/dsh-slide')
    expect(contribution.face).toBe('host')
    expect(contribution.invocations.map(descriptor => descriptor.method).sort()).toEqual([
      'compileDeckPptx',
      'getBrandAssets',
      'getDeckHtmlPreview',
      'getStandaloneDeckHtml',
      'getWorkspaceImageDataUrl',
      'runDoctor',
      'scanDecks',
      'waitForPreviewSignal',
    ])

    // 3. TypertRemoteService exposed on Cordis context
    const service = ctx.get('slide')
    if (service === undefined) throw new Error('the slide Remote service is not registered')

    const brand = await service.getBrandAssets({})
    expect(brand.markDataUrl.startsWith('data:image/png;base64,')).toBe(true)
    expect(brand.emptyDeckDataUrl.startsWith('data:image/webp;base64,')).toBe(true)

    // 3b. slide_open_preview wakes a waiting preview signal subscriber immediately
    const waitPromise = service.waitForPreviewSignal({ afterSeq: 0, timeoutMs: 2000 })
    const openTool = registeredTools.get('slide_open_preview')!
    const fakeExec = {
      signal: new AbortController().signal,
    } as unknown as ToolRunContext
    await openTool.execute({ deckRelPath: 'decks/demo', tab: 'reference' }, fakeExec)
    const sigRes = await waitPromise
    expect(sigRes.changed).toBe(true)
    expect(sigRes.signal?.deckRelPath).toBe('decks/demo')
    expect(sigRes.signal?.tab).toBe('reference')

    // 3c. Initial sync (afterSeq: -1) returns current head without replaying stale signals
    const initSync = await service.waitForPreviewSignal({ afterSeq: -1, timeoutMs: 2000 })
    expect(initSync.changed).toBe(false)
    expect(initSync.seq).toBe(sigRes.seq)
    expect(initSync.signal).toBeNull()

    // 4. slide_doctor probes the gateway with the resolved credential, never echoing the key
    const doctorTool = registeredTools.get('slide_doctor')!
    const doctorOut = (await doctorTool.execute({}, fakeExec)) as {
      checks: Array<{ id: string; label: string; status: string; detail: string }>
    }
    const gatewayCheck = doctorOut.checks.find(c => c.id === 'image-gateway')
    expect(gatewayCheck?.status).toBe('ok')
    expect(gatewayCheck?.detail).toContain('minimax-h3-image')
    expect(gatewayCheck?.detail).not.toContain('mock-secret-token')
    expect(fetchCalls).toEqual(['https://gateway.test/v1/models'])

    await fiber.dispose()
    globalThis.fetch = originalFetch
  })
})

describe('credential service reachability', () => {
  /** A credential provider owned by its own fiber, the way the Host mounts one. */
  class FakeCredentials extends Service {
    constructor(ctx: Context) {
      super(ctx, 'credentials')
    }

    async resolve(ref: string): Promise<{ value: string } | undefined> {
      return ref === 'AURORA_API_KEY' ? { value: 'mock-secret-token' } : undefined
    }

    async describe(): Promise<{ configured: boolean; writable: boolean }> {
      return { configured: true, writable: false }
    }
  }

  it('resolves the gateway key when another fiber provides the service', async () => {
    const ws = await mkdtemp(join(tmpdir(), 'dsh-slide-cred-ws-'))
    tempDirs.push(ws)

    const ctx = new Context()
    const registeredTools = new Map<string, ToolDefinition>()
    ctx.provide('tools')
    ctx.set('tools', {
      register: (tool: ToolDefinition) => {
        registeredTools.set(tool.name, tool)
        return () => {
          registeredTools.delete(tool.name)
        }
      },
    } as never)
    ctx.provide('skills')
    ctx.set('skills', { registerProvider: () => () => {} } as never)

    const credentialsFiber = ctx.plugin(FakeCredentials)
    await Promise.resolve()

    const fetchCalls: string[] = []
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: string | URL) => {
      fetchCalls.push(String(input))
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch

    const fiber = ctx.plugin(hostPlugin, {
      defaultWorkspaceRoot: ws,
      image: {
        baseURL: 'https://gateway.test/v1',
        apiKeyEnv: 'AURORA_API_KEY',
        model: 'minimax-h3-image',
        cutoutModel: 'qwen-image-pro',
        layersModel: 'design-layer-2',
        tier: '2k',
        timeoutMs: 5000,
        pollIntervalMs: 200,
        appendModePrompts: true,
      },
    })
    await new Promise(resolve => setTimeout(resolve, 50))

    try {
      const doctor = registeredTools.get('slide_doctor')!
      const out = (await doctor.execute({}, { signal: new AbortController().signal } as unknown as ToolRunContext)) as {
        checks: Array<{ id: string; status: string; detail: string }>
      }
      const check = out.checks.find(c => c.id === 'image-gateway')
      expect(check?.status).toBe('ok')
      expect(fetchCalls).toEqual(['https://gateway.test/v1/models'])
    } finally {
      globalThis.fetch = originalFetch
      await fiber.dispose()
      await credentialsFiber.dispose()
    }
  })

  it('reports no-credential instead of throwing when the service is absent', async () => {
    const ws = await mkdtemp(join(tmpdir(), 'dsh-slide-nocreds-ws-'))
    tempDirs.push(ws)

    const ctx = new Context()
    const registeredTools = new Map<string, ToolDefinition>()
    ctx.provide('tools')
    ctx.set('tools', {
      register: (tool: ToolDefinition) => {
        registeredTools.set(tool.name, tool)
        return () => {
          registeredTools.delete(tool.name)
        }
      },
    } as never)
    ctx.provide('skills')
    ctx.set('skills', { registerProvider: () => () => {} } as never)

    const fiber = ctx.plugin(hostPlugin, {
      defaultWorkspaceRoot: ws,
      image: {
        baseURL: 'https://gateway.test/v1',
        apiKeyEnv: 'AURORA_API_KEY',
        model: 'minimax-h3-image',
        cutoutModel: 'qwen-image-pro',
        layersModel: 'design-layer-2',
        tier: '2k',
        timeoutMs: 5000,
        pollIntervalMs: 200,
        appendModePrompts: true,
      },
    })
    await new Promise(resolve => setTimeout(resolve, 50))

    try {
      const generate = registeredTools.get('slide_generate_image')!
      const out = (await generate.execute(
        { prompt: 'cover', outRelPath: 's1.png' },
        { signal: new AbortController().signal } as unknown as ToolRunContext,
      )) as { ok: boolean; reason?: string }
      expect(out.ok).toBe(false)
      expect(out.reason).toBe('no-credential')
    } finally {
      await fiber.dispose()
    }
  })
})
