import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  ImageGateway,
  RATIO_SIZES,
  TIER_PIXELS,
  parseSize,
  resolveRequestedSize,
} from '../src/host/imageGateway.ts'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true })
  }
})

/** Minimal valid PNG header: only the geometry fields the decoder reads. */
function pngBytes(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(33)
  bytes.write('\x89PNG\r\n\x1a\n', 0, 'binary')
  bytes.writeUInt32BE(13, 8)
  bytes.write('IHDR', 12, 'ascii')
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  return bytes
}

interface Call {
  readonly url: string
  readonly method: string
  readonly body: Record<string, unknown> | undefined
}

function stubFetch(handler: (call: Call) => Response): { calls: Call[]; restore: () => void } {
  const original = globalThis.fetch
  const calls: Call[] = []
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined,
    }
    calls.push(call)
    return handler(call)
  }) as typeof fetch
  return { calls, restore: () => { globalThis.fetch = original } }
}

function gatewayFor(_workspaceRoot: string, key: string | null = 'test-key'): ImageGateway {
  return new ImageGateway(
    {
      baseURL: 'https://gateway.test/v1',
      apiKeyEnv: 'AURORA_API_KEY',
      model: 'minimax-h3-image',
      cutoutModel: 'qwen-image-pro',
      layersModel: 'design-layer-2',
      timeoutMs: 5000,
      pollIntervalMs: 50,
      appendModePrompts: true,
    },
    undefined,
    async () => key ?? undefined,
  )
}

describe('image size policy', () => {
  it('keeps every ratio preset inside its billed tier', () => {
    for (const [ratio, tiers] of Object.entries(RATIO_SIZES)) {
      for (const [tier, [width, height]] of Object.entries(tiers)) {
        const [low, high] = TIER_PIXELS[tier as keyof typeof TIER_PIXELS]
        const pixels = width * height
        expect(pixels, `${ratio}/${tier} tiers`).toBeGreaterThanOrEqual(low)
        expect(pixels, `${ratio}/${tier} tiers`).toBeLessThanOrEqual(high)
        expect(width % 16, `${ratio}/${tier} width grid`).toBe(0)
        expect(height % 16, `${ratio}/${tier} height grid`).toBe(0)
      }
    }
  })

  it('reports why a size is unbillable instead of sending it', () => {
    const offTier = parseSize('2560x1440')
    if (offTier.ok) throw new Error('expected the off-tier size to be refused')
    expect(offTier.detail).toContain('outside the billed tiers')
    const offGrid = parseSize('2731x1536')
    if (offGrid.ok) throw new Error('expected the unaligned size to be refused')
    expect(offGrid.detail).toContain('multiple of 16')
    expect(parseSize('2720x1536')).toEqual({ ok: true, width: 2720, height: 1536, tier: '2k' })
  })

  it('derives the size from ratio and tier unless a size is given', () => {
    expect(resolveRequestedSize({ ratio: '16:9', tier: '2k' })).toEqual({
      ok: true,
      size: '2720x1536',
      tier: '2k',
    })
    expect(resolveRequestedSize({ ratio: '16:9', tier: '16mp' })).toEqual({
      ok: true,
      size: '5440x3072',
      tier: '16mp',
    })
    expect(resolveRequestedSize({})).toEqual({ ok: true, size: '2720x1536', tier: '2k' })
    expect(resolveRequestedSize({ size: '4096x4096' })).toEqual({
      ok: true,
      size: '4096x4096',
      tier: '16mp',
    })
  })
})

describe('ImageGateway', () => {
  it('posts a text-to-image generation with the resolved size and writes the artifact', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-slide-gen-'))
    tempDirs.push(workspace)
    const bytes = pngBytes(2720, 1536)
    const stub = stubFetch((call) => {
      if (call.url.includes('/images/generations')) {
        return new Response(JSON.stringify({ data: [{ url: 'https://artifact.test/one.png' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(new Blob([new Uint8Array(bytes)]), { status: 200 })
    })

    try {
      const result = await gatewayFor(workspace).generate({
        workspaceRoot: workspace,
        outRelPath: 'decks/demo/assets/reference/s1.png',
        prompt: 'cover',
        ratio: '16:9',
      })
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.size).toBe('2720x1536')
      expect(result.width).toBe(2720)
      expect(result.usedReference).toBe(false)
      expect(await readFile(result.path)).toEqual(bytes)

      const submit = stub.calls[0]!
      expect(submit.url).toBe('https://gateway.test/v1/images/generations')
      expect(submit.body).toEqual({
        model: 'minimax-h3-image',
        prompt: 'cover',
        n: 1,
        size: '2720x1536',
      })
    } finally {
      stub.restore()
    }
  })

  it('posts image-to-image to the edits endpoint with the reference inlined', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-slide-edit-'))
    tempDirs.push(workspace)
    await writeFile(join(workspace, 's1.png'), pngBytes(64, 36))
    const stub = stubFetch((call) => {
      if (call.method === 'POST') {
        return new Response(JSON.stringify({ data: [{ url: 'https://artifact.test/two.png' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(new Blob([new Uint8Array(pngBytes(2720, 1536))]), { status: 200 })
    })

    try {
      const result = await gatewayFor(workspace).generate({
        workspaceRoot: workspace,
        outRelPath: 'decks/demo/assets/reference/s2.png',
        prompt: 'same world, new page',
        ratio: '16:9',
        references: ['s1.png'],
      })
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.usedReference).toBe(true)

      const submit = stub.calls[0]!
      expect(submit.url).toBe('https://gateway.test/v1/images/edits')
      const images = submit.body?.image as string[]
      expect(images).toHaveLength(1)
      expect(images[0]!.startsWith('data:image/png;base64,')).toBe(true)
    } finally {
      stub.restore()
    }
  })

  it('refuses to call the gateway without a stored key', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-slide-nokey-'))
    tempDirs.push(workspace)
    const stub = stubFetch(() => new Response('{}', { status: 200 }))
    try {
      const result = await gatewayFor(workspace, null).generate({
        workspaceRoot: workspace,
        outRelPath: 's1.png',
        prompt: 'cover',
      })
      expect(result).toEqual({
        ok: false,
        reason: 'no-credential',
        detail: 'no key is stored for AURORA_API_KEY',
      })
      expect(stub.calls).toHaveLength(0)
    } finally {
      stub.restore()
    }
  })

  it('rejects an unbillable size before spending a generation', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-slide-size-'))
    tempDirs.push(workspace)
    const stub = stubFetch(() => new Response('{}', { status: 200 }))
    try {
      const result = await gatewayFor(workspace).generate({
        workspaceRoot: workspace,
        outRelPath: 's1.png',
        prompt: 'cover',
        size: '1536x864',
      })
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.reason).toBe('bad-size')
      expect(stub.calls).toHaveLength(0)
    } finally {
      stub.restore()
    }
  })

  it('maps gateway refusals to reasons the model can act on', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-slide-refuse-'))
    tempDirs.push(workspace)

    const unauthorized = stubFetch(() => new Response(
      JSON.stringify({ error: { message: 'invalid token' } }),
      { status: 401, headers: { 'content-type': 'application/json' } },
    ))
    try {
      const result = await gatewayFor(workspace).generate({
        workspaceRoot: workspace,
        outRelPath: 's1.png',
        prompt: 'cover',
      })
      expect(result).toEqual({ ok: false, reason: 'unauthorized', detail: 'invalid token' })
    } finally {
      unauthorized.restore()
    }

    const rejected = stubFetch(() => new Response(
      JSON.stringify({ error: { message: 'unsupported_size' } }),
      { status: 500, headers: { 'content-type': 'application/json' } },
    ))
    try {
      const result = await gatewayFor(workspace).generate({
        workspaceRoot: workspace,
        outRelPath: 's1.png',
        prompt: 'cover',
      })
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.reason).toBe('unreachable')
      expect(result.detail).toContain('unsupported_size')
    } finally {
      rejected.restore()
    }
  })

  it('probes the models endpoint for the doctor check', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-slide-probe-'))
    tempDirs.push(workspace)
    const stub = stubFetch(() => new Response(JSON.stringify({ data: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }))
    try {
      expect(await gatewayFor(workspace).probe()).toEqual({ ok: true })
      expect(stub.calls[0]!.url).toBe('https://gateway.test/v1/models')
    } finally {
      stub.restore()
    }
  })
})

describe('mode-specific behaviour', () => {
  it('renders a cutout through the cutout model with the transparency instruction appended', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-slide-cutout-'))
    tempDirs.push(workspace)
    const rgba = pngBytes(2048, 2048)
    rgba[25] = 6 // colour type RGBA: the header reader must see an alpha channel
    const stub = stubFetch((call) => {
      if (call.method === 'POST') {
        return new Response(JSON.stringify({ data: [{ url: 'https://artifact.test/cut.png' }] }), {
          status: 200, headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(new Blob([new Uint8Array(rgba)]), { status: 200 })
    })
    try {
      const result = await gatewayFor(workspace).generate({
        workspaceRoot: workspace,
        outRelPath: 'decks/d/assets/cutouts/cat.png',
        prompt: '一只水彩猫',
        mode: 'cutout',
      })
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.mode).toBe('cutout')
      expect(result.model).toBe('qwen-image-pro')
      expect(result.hasAlpha).toBe(true)
      expect(result.size).toBe('2048x2048')
      const body = stub.calls[0]!.body!
      expect(String(body.prompt)).toContain('纯透明')
      expect(body.model).toBe('qwen-image-pro')
    } finally {
      stub.restore()
    }
  })

  it('writes the composite first and every layer after it, in answer order', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-slide-layers-'))
    tempDirs.push(workspace)
    await writeFile(join(workspace, 'page.png'), pngBytes(64, 36))
    const stub = stubFetch((call) => {
      if (call.method === 'POST') {
        return new Response(JSON.stringify({
          data: [
            { url: 'https://artifact.test/0.png' },
            { url: 'https://artifact.test/1.png' },
            { url: 'https://artifact.test/2.png' },
          ],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      const bytes = pngBytes(2048, 1152)
      if (call.url.endsWith('/0.png')) bytes[25] = 6
      if (call.url.endsWith('/1.png')) bytes[25] = 6
      return new Response(new Blob([new Uint8Array(bytes)]), { status: 200 })
    })
    try {
      const result = await gatewayFor(workspace).generate({
        workspaceRoot: workspace,
        outRelPath: 'decks/d/assets/layers/page.png',
        prompt: '拆层',
        mode: 'layers',
        ratio: '16:9',
        layers: 2,
        references: ['page.png'],
      })
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.model).toBe('design-layer-2')
      expect(result.files.map(f => f.role)).toEqual(['composite', 'layer', 'layer'])
      expect(result.files.map(f => f.relPath)).toEqual([
        'decks/d/assets/layers/page.png',
        'decks/d/assets/layers/page-layer1.png',
        'decks/d/assets/layers/page-layer2.png',
      ])
      const body = stub.calls[0]!.body!
      expect(stub.calls[0]!.url).toBe('https://gateway.test/v1/images/edits')
      expect(body.layers).toBe(2)
      await expect(readFile(result.files[1]!.path)).resolves.toBeDefined()
    } finally {
      stub.restore()
    }
  })

  it("rejects a layer count outside the model's range", async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-slide-badlayers-'))
    tempDirs.push(workspace)
    const stub = stubFetch(() => new Response('{}', { status: 200 }))
    try {
      const result = await gatewayFor(workspace).generate({
        workspaceRoot: workspace,
        outRelPath: 'page.png',
        prompt: '拆层',
        mode: 'layers',
        layers: 1,
      })
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.reason).toBe('bad-mode')
      expect(result.detail).toContain('2..10')
      expect(stub.calls).toHaveLength(0)
    } finally {
      stub.restore()
    }
  })

  it('submits through the task endpoints and polls for the artifact', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-slide-async-'))
    tempDirs.push(workspace)
    const stub = stubFetch((call) => {
      if (call.method === 'POST' && call.url.endsWith('/videos')) {
        return new Response(JSON.stringify({ id: 'task_1', status: 'queued' }), {
          status: 200, headers: { 'content-type': 'application/json' },
        })
      }
      if (call.method === 'GET' && call.url.includes('/videos/task_1')) {
        return new Response(JSON.stringify({ status: 'completed', progress: 100, metadata: { url: 'https://artifact.test/a.png' } }), {
          status: 200, headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(new Blob([new Uint8Array(pngBytes(2720, 1536))]), { status: 200 })
    })
    try {
      const result = await gatewayFor(workspace).generate({
        workspaceRoot: workspace,
        outRelPath: 'decks/d/assets/reference/s1.png',
        prompt: '封面',
        ratio: '16:9',
        async: true,
      })
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.usedAsync).toBe(true)
      expect(stub.calls[0]!.url).toBe('https://gateway.test/v1/videos')
      expect((stub.calls[0]!.body!.metadata as { task_type: string }).task_type).toBe('t2i')
      expect(stub.calls.some(c => c.url === 'https://gateway.test/v1/videos/task_1')).toBe(true)
    } finally {
      stub.restore()
    }
  })

  it('refuses the asynchronous path for layered decomposition', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-slide-asynclayers-'))
    tempDirs.push(workspace)
    const stub = stubFetch(() => new Response('{}', { status: 200 }))
    try {
      const result = await gatewayFor(workspace).generate({
        workspaceRoot: workspace,
        outRelPath: 'page.png',
        prompt: '拆层',
        mode: 'layers',
        async: true,
        layers: 2,
      })
      expect(result.ok).toBe(false)
      if (result.ok) return
      expect(result.reason).toBe('bad-mode')
      expect(stub.calls).toHaveLength(0)
    } finally {
      stub.restore()
    }
  })
})
