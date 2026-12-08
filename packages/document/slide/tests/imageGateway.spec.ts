import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ResolvedPluginAssets } from '../src/host/assets.ts'
import {
  ImageGateway,
  RATIO_SIZES,
  TIER_PIXELS,
  parseSize,
  resolveModeSize,
  resolveRequestedSize,
  type ImageGatewayConfig,
} from '../src/host/imageGateway.ts'

const PNG_WITH_ALPHA = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
/** 1x1 JPEG. */
const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==',
  'base64',
)
/** 2x2 WebP in lossless (VP8L) form. */
const TINY_WEBP = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64')


/** PNG whose color type carries no alpha channel (type 2, truecolor). */
function pngWithoutAlpha(width: number, height: number): Buffer {
  // The signature check reads a header longer than 26 bytes, so the fixture is padded to 27.
  const bytes = Buffer.alloc(27)
  bytes.write('PNG', 1, 'ascii')
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  bytes[25] = 2
  return bytes
}

/** JPEG with a stray byte before the start-of-frame marker. */
function jpegFrame(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(18)
  bytes[0] = 0xff
  bytes[1] = 0xd8
  bytes[2] = 0x00
  bytes[3] = 0xff
  bytes[4] = 0xc0
  bytes.writeUInt16BE(17, 5)
  bytes[7] = 8
  bytes.writeUInt16BE(height, 8)
  bytes.writeUInt16BE(width, 10)
  return bytes
}

/** JPEG that carries no frame header at all. */
function jpegWithoutFrame(): Buffer {
  const bytes = Buffer.alloc(16)
  bytes[0] = 0xff
  bytes[1] = 0xd8
  bytes[2] = 0xff
  bytes[3] = 0xda
  bytes.writeUInt16BE(4, 4)
  return bytes
}

function webpExtended(width: number, height: number, alpha: boolean): Buffer {
  const bytes = Buffer.alloc(31)
  bytes.write('RIFF', 0, 'ascii')
  bytes.write('WEBP', 8, 'ascii')
  bytes.write('VP8X', 12, 'ascii')
  bytes[20] = alpha ? 0x10 : 0
  bytes.writeUIntLE(width - 1, 24, 3)
  bytes.writeUIntLE(height - 1, 27, 3)
  return bytes
}

function webpLossless(width: number, height: number, alpha: boolean): Buffer {
  const bytes = Buffer.alloc(31)
  bytes.write('RIFF', 0, 'ascii')
  bytes.write('WEBP', 8, 'ascii')
  bytes.write('VP8L', 12, 'ascii')
  const bits = (width - 1) | ((height - 1) << 14) | (alpha ? 0x10000000 : 0)
  bytes.writeUInt32LE(bits >>> 0, 21)
  return bytes
}

function webpUnknownFormat(): Buffer {
  const bytes = Buffer.alloc(31)
  bytes.write('RIFF', 0, 'ascii')
  bytes.write('WEBP', 8, 'ascii')
  bytes.write('ANIM', 12, 'ascii')
  return bytes
}

function webpLossy(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(31)
  bytes.write('RIFF', 0, 'ascii')
  bytes.write('WEBP', 8, 'ascii')
  bytes.write('VP8 ', 12, 'ascii')
  bytes.writeUInt16LE(width, 26)
  bytes.writeUInt16LE(height, 28)
  return bytes
}

const tempDirs: string[] = []

beforeEach(() => {
  tempDirs.length = 0
})

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true })
  }
})

interface FakeResponseInit {
  status?: number
  body?: string | Buffer
}

/** One scripted answer for the gateway stub; the queue is drained in call order. */
type Scripted =
  | FakeResponseInit
  | Error
  | ((url: string) => FakeResponseInit | Error | Promise<FakeResponseInit | Error>)

const calls: Array<{ url: string; body: string | undefined; init?: RequestInit }> = []
let scripts: Scripted[] = []

function response(init: FakeResponseInit, url: string): Response {
  const body = init.body ?? ''
  const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : body
  return {
    ok: (init.status ?? 200) < 400,
    status: init.status ?? 200,
    url,
    async text() {
      return typeof body === 'string' ? body : body.toString('utf8')
    },
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    },
  } as unknown as Response
}

/** Fault injection for the filesystem boundary; unset means the real implementation runs. */
const fsFault = vi.hoisted(() => ({ mode: undefined as 'write' | 'realpath' | 'read' | undefined }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    async writeFile(...args: Parameters<typeof actual.writeFile>) {
      // A storage boundary may reject with a non-Error value; the client must still explain it.
      if (fsFault.mode === 'write') throw 'disk full'
      return actual.writeFile(...args)
    },
    async readFile(...args: Parameters<typeof actual.readFile>) {
      if (fsFault.mode === 'read') throw 'file handle closed'
      return actual.readFile(...args)
    },
    async realpath(...args: Parameters<typeof actual.realpath>) {
      if (fsFault.mode === 'realpath') throw 'link farm unavailable'
      return actual.realpath(...args)
    },
  }
})

const originalFetch = globalThis.fetch

beforeEach(() => {
  calls.length = 0
  scripts = []
  fsFault.mode = undefined
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    const body = typeof init?.body === 'string' ? init.body : undefined
    calls.push({ url, body, ...(init === undefined ? {} : { init }) })
    const next = scripts.shift()
    if (next === undefined) throw new Error(`unscripted gateway call: ${url}`)
    const resolved = await (typeof next === 'function' ? next(url) : next)
    if (resolved instanceof Error) throw resolved
    return response(resolved, url)
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-slide-gw-'))
  tempDirs.push(dir)
  return dir
}

const CONFIG: ImageGatewayConfig = {
  baseURL: 'https://gateway.test/v1',
  apiKeyEnv: 'AURORA_API_KEY',
  model: 'slide-image',
  cutoutModel: 'slide-cutout',
  layersModel: 'slide-layers',
  timeoutMs: 400,
  pollIntervalMs: 5,
  appendModePrompts: false,
}

function gateway(options: { key?: string | undefined; assets?: ResolvedPluginAssets; config?: Partial<ImageGatewayConfig> } = {}) {
  const key = 'key' in options ? options.key : 'secret'
  return new ImageGateway(
    { ...CONFIG, ...options.config },
    options.assets ?? undefined,
    async () => key,
  )
}

/** One artifact answer carrying a single inline image. */
function inlineAnswer(bytes: Buffer = PNG_WITH_ALPHA): FakeResponseInit {
  return { body: JSON.stringify({ data: [{ b64_json: bytes.toString('base64') }] }) }
}

describe('pixel size rules', () => {
  it('rejects sizes the gateway would normalize away', () => {
    expect(parseSize('800')).toMatchObject({ ok: false })
    expect(parseSize('0x100')).toMatchObject({ ok: false })
    const nonPositive = parseSize('00x100')
    if (nonPositive.ok) throw new Error('expected a non-positive axis to be refused')
    expect(nonPositive.detail).toContain('non-positive')
    expect(parseSize('6000x4000')).toMatchObject({ ok: false })
    expect(parseSize('2720x1536')).toEqual({ ok: true, width: 2720, height: 1536, tier: '2k' })
    expect(parseSize('4096x4096')).toEqual({ ok: true, width: 4096, height: 4096, tier: '16mp' })
  })

  it('resolves a page framing from the ratio defaults, the tier presets, and an explicit size', () => {
    expect(resolveRequestedSize({})).toEqual({ ok: true, size: '2720x1536', tier: '2k' })
    expect(resolveRequestedSize({ ratio: '1:1', tier: '16mp' })).toEqual({ ok: true, size: '4096x4096', tier: '16mp' })
    expect(resolveRequestedSize({ size: '2048x2048' })).toEqual({ ok: true, size: '2048x2048', tier: '2k' })
    expect(resolveRequestedSize({ size: 'not-a-size' })).toMatchObject({ ok: false })
  })

  it('resolves cutout and layered framings, and forwards a page error unchanged', () => {
    expect(resolveModeSize({ mode: 'cutout' })).toEqual({ ok: true, size: '2048x2048', tier: null })
    expect(resolveModeSize({ mode: 'layers', ratio: '16:9' })).toEqual({ ok: true, size: '2048x1152', tier: null })
    expect(resolveModeSize({ mode: 'layers', size: '2720x1536' })).toEqual({ ok: true, size: '2720x1536', tier: '2k' })
    expect(resolveModeSize({ mode: 'layers', size: '800' })).toMatchObject({ ok: false })
    expect(resolveModeSize({ size: '800' })).toMatchObject({ ok: false })
    expect(resolveModeSize({ mode: 'image', ratio: '3:4' })).toMatchObject({ ok: true, tier: '2k' })
  })
})

describe('gateway probing', () => {
  it('reports a missing key without calling the gateway', async () => {
    const probe = await gateway({ key: undefined }).probe()
    expect(probe).toMatchObject({ ok: false, reason: 'no-credential' })
    expect(calls).toEqual([])
  })

  it('reports reachability from the models endpoint', async () => {
    scripts.push({ body: '{"data":[]}' }, { status: 503, body: '{"error":{"message":"down"}}' })
    const probe = gateway()
    await expect(probe.probe()).resolves.toEqual({ ok: true })
    await expect(probe.probe()).resolves.toEqual({ ok: false, reason: 'unreachable', detail: '503: down' })
    expect(calls[0]?.url).toBe('https://gateway.test/v1/models')
  })
})

describe('synchronous generation', () => {
  it('posts a page draft and writes the artifact inside the workspace', async () => {
    const root = await workspace()
    scripts.push(inlineAnswer())
    const result = await gateway().generate({ workspaceRoot: root, outRelPath: 'decks/demo/s1.png', prompt: 'cover' })

    expect(result).toMatchObject({
      ok: true,
      relPath: 'decks/demo/s1.png',
      width: 1,
      height: 1,
      hasAlpha: true,
      usedReference: false,
      usedAsync: false,
      tier: '2k',
      model: 'slide-image',
      mode: 'image',
    })
    expect(calls[0]?.url).toBe('https://gateway.test/v1/images/generations')
    expect(JSON.parse(calls[0]?.body ?? '{}')).toMatchObject({ model: 'slide-image', n: 1, size: '2720x1536' })
  })

  it('switches to the edit endpoint and inlines reference images', async () => {
    const root = await workspace()
    await mkdir(join(root, 'refs'), { recursive: true })
    await writeFile(join(root, 'refs', 'a.jpg'), TINY_JPEG)
    await writeFile(join(root, 'refs', 'b.webp'), TINY_WEBP)
    await writeFile(join(root, 'refs', 'c.gif'), TINY_WEBP)
    await writeFile(join(root, 'refs', 'd.png'), PNG_WITH_ALPHA)
    scripts.push(inlineAnswer())
    const result = await gateway().generate({
      workspaceRoot: root,
      outRelPath: 's1.png',
      prompt: 'derive',
      references: ['refs/a.jpg', 'refs/b.webp', 'refs/c.gif', 'refs/d.png'],
    })

    expect(result).toMatchObject({ ok: true, usedReference: true })
    expect(calls[0]?.url).toBe('https://gateway.test/v1/images/edits')
    const body = JSON.parse(calls[0]?.body ?? '{}') as { image: string[] }
    const mimes = ['image/jpeg', 'image/webp', 'image/gif', 'image/png']
    expect(body.image.every((uri, index) => uri.startsWith(`data:${mimes[index]};base64,`))).toBe(true)
  })

  it('reports a reference that leaves the workspace or cannot be read', async () => {
    const root = await workspace()
    scripts.push(inlineAnswer())
    await expect(
      gateway().generate({ workspaceRoot: root, outRelPath: 's1.png', prompt: 'p', references: ['../escape.png'] }),
    ).resolves.toMatchObject({ ok: false, reason: 'rejected' })

    const unreadable = await gateway().generate({
      workspaceRoot: root,
      outRelPath: 's1.png',
      prompt: 'p',
      references: ['missing.png'],
    })
    expect(unreadable).toMatchObject({ ok: false, reason: 'rejected' })
    if (unreadable.ok) throw new Error('expected the missing reference to be refused')
    expect(unreadable.detail).toContain('could not be read')
  })

  it('appends the mode instruction only when the deployment asks for it', async () => {
    const root = await workspace()
    scripts.push(inlineAnswer(), inlineAnswer())
    const quiet = gateway()
    await quiet.generate({ workspaceRoot: root, outRelPath: 'c1.png', prompt: 'object', mode: 'cutout' })
    expect((JSON.parse(calls[0]?.body ?? '{}') as { prompt: string }).prompt).toBe('object')

    const verbose = gateway({ config: { appendModePrompts: true } })
    await verbose.generate({ workspaceRoot: root, outRelPath: 'c2.png', prompt: 'object', mode: 'cutout' })
    const verbosePrompt = (JSON.parse(calls[1]?.body ?? '{}') as { prompt: string }).prompt
    expect(verbosePrompt).toContain('object')
    expect(verbosePrompt.length).toBeGreaterThan('object'.length)
  })

  it('names one file per layer and reports their roles', async () => {
    const root = await workspace()
    scripts.push({
      body: JSON.stringify({
        data: [
          { b64_json: PNG_WITH_ALPHA.toString('base64') },
          { b64_json: PNG_WITH_ALPHA.toString('base64') },
          { b64_json: PNG_WITH_ALPHA.toString('base64') },
        ],
      }),
    })
    const result = await gateway().generate({
      workspaceRoot: root,
      outRelPath: 'decks/demo/assets/composite.png',
      prompt: 'layers',
      mode: 'layers',
      layers: 3,
    })

    expect(result).toMatchObject({ ok: true, mode: 'layers' })
    if (!result.ok) throw new Error('expected a successful generation')
    expect(result.files.map(file => [file.relPath, file.role, file.layer])).toEqual([
      ['decks/demo/assets/composite.png', 'composite', undefined],
      ['decks/demo/assets/composite-layer1.png', 'layer', 1],
      ['decks/demo/assets/composite-layer2.png', 'layer', 2],
    ])
    expect(calls[0]?.url).toBe('https://gateway.test/v1/images/edits')
  })

  it('keeps only the first artifact when the gateway answers more than the request had targets for', async () => {
    const root = await workspace()
    scripts.push({
      body: JSON.stringify({
        data: [{ b64_json: PNG_WITH_ALPHA.toString('base64') }, { b64_json: PNG_WITH_ALPHA.toString('base64') }],
      }),
    })
    const result = await gateway().generate({ workspaceRoot: root, outRelPath: 's1.png', prompt: 'p' })
    expect(result).toMatchObject({ ok: true, usedReference: false })
    if (!result.ok) throw new Error('expected a successful generation')
    expect(result.files).toHaveLength(1)
  })

  it('refuses ans asynchronous layered request and an unusable layer count', async () => {
    const root = await workspace()
    await expect(
      gateway().generate({ workspaceRoot: root, outRelPath: 'c.png', prompt: 'p', mode: 'layers', async: true }),
    ).resolves.toMatchObject({ ok: false, reason: 'bad-mode' })
    await expect(
      gateway().generate({ workspaceRoot: root, outRelPath: 'c.png', prompt: 'p', mode: 'layers', layers: 99 }),
    ).resolves.toMatchObject({ ok: false, reason: 'bad-mode' })
    expect(calls).toEqual([])
  })

  it('reports a missing credential and an unusable size before any request', async () => {
    const root = await workspace()
    await expect(
      gateway({ key: '   ' }).generate({ workspaceRoot: root, outRelPath: 's1.png', prompt: 'p' }),
    ).resolves.toMatchObject({ ok: false, reason: 'no-credential' })
    await expect(
      gateway().generate({ workspaceRoot: root, outRelPath: 's1.png', prompt: 'p', size: '800' }),
    ).resolves.toMatchObject({ ok: false, reason: 'bad-size' })
    expect(calls).toEqual([])
  })

  it('reports an answer that carries no artifacts, in any of the shapes that can happen', async () => {
    const root = await workspace()
    scripts.push(
      { body: '{"data":[]}' },
      { body: '{"data":[{"url":""}]}' },
      { body: 'not json' },
      { body: '[]' },
    )
    const request = { workspaceRoot: root, outRelPath: 's1.png', prompt: 'p' } as const
    const g = gateway()
    await expect(g.generate(request)).resolves.toEqual({
      ok: false,
      reason: 'no-artifact',
      detail: 'the gateway answered neither a URL nor inline bytes',
    })
    await expect(g.generate(request)).resolves.toMatchObject({ ok: false, reason: 'no-artifact' })
    await expect(g.generate(request)).resolves.toEqual({
      ok: false,
      reason: 'no-artifact',
      detail: 'the gateway answered a non-JSON body',
    })
    await expect(g.generate(request)).resolves.toEqual({
      ok: false,
      reason: 'no-artifact',
      detail: 'the gateway answered a non-object JSON body',
    })
  })

  it('downloads a URL artifact, and reports one that cannot be fetched', async () => {
    const root = await workspace()
    scripts.push(
      { body: JSON.stringify({ data: [{ url: 'https://cdn.test/a.png' }] }) },
      { body: PNG_WITH_ALPHA },
      { body: JSON.stringify({ data: [{ url: 'https://cdn.test/gone.png' }] }) },
      { status: 404, body: 'missing' },
    )
    const request = { workspaceRoot: root, outRelPath: 'dl.png', prompt: 'p' } as const
    const g = gateway()
    await expect(g.generate(request)).resolves.toMatchObject({ ok: true, relPath: 'dl.png' })
    await expect(g.generate(request)).resolves.toEqual({
      ok: false,
      reason: 'unreachable',
      detail: 'the artifact URL could not be downloaded',
    })
  })

  it('maps gateway failures onto reasons the tool can explain', async () => {
    const root = await workspace()
    const cases: Array<[number, string, string]> = [
      [401, '{"error":{"message":"bad key"}}', 'unauthorized'],
      [413, '{"error":{"message":"too large"}}', 'rejected'],
      [504, 'gateway timeout', 'timed-out'],
      [500, '{"error":{"message":""}}', 'unreachable'],
    ]
    const g = gateway()
    for (const [status, body, reason] of cases) {
      scripts.push({ status, body })
      const result = await g.generate({ workspaceRoot: root, outRelPath: 's1.png', prompt: 'p' })
      expect(result).toMatchObject({ ok: false, reason })
    }
  })

  it('refuses an output path outside the workspace and a target that cannot be written', async () => {
    const root = await workspace()
    // The path is named before anything is downloaded, so only the answer itself is scripted.
    scripts.push({ body: JSON.stringify({ data: [{ url: 'https://cdn.test/a.png' }] }) })
    await expect(
      gateway().generate({ workspaceRoot: root, outRelPath: '../escape.png', prompt: 'p' }),
    ).resolves.toMatchObject({ ok: false, reason: 'unwritable' })

    // A directory at the target path makes the write fail after the parent mkdir succeeded.
    await mkdir(join(root, 'taken.png'), { recursive: true })
    scripts.push(inlineAnswer())
    await expect(
      gateway().generate({ workspaceRoot: root, outRelPath: 'taken.png', prompt: 'p' }),
    ).resolves.toMatchObject({ ok: false, reason: 'unwritable' })
  })

  it('falls back to the requested size when the artifact header carries no geometry', async () => {
    const root = await workspace()
    scripts.push({ body: JSON.stringify({ data: [{ b64_json: Buffer.from('not an image').toString('base64') }] }) })
    const result = await gateway().generate({ workspaceRoot: root, outRelPath: 's1.png', prompt: 'p' })
    expect(result).toMatchObject({ ok: true, width: 2720, height: 1536, hasAlpha: false })
  })
})

describe('asynchronous generation', () => {
  it('submits a task, polls it, and copies its artifact', async () => {
    const root = await workspace()
    scripts.push(
      { body: '{"id":"task-1"}' },
      { body: '{"status":"processing","progress":40}' },
      { body: '{"status":"completed","metadata":{"url":"https://cdn.test/out.png"}}' },
      { body: PNG_WITH_ALPHA },
    )
    const result = await gateway().generate({ workspaceRoot: root, outRelPath: 'a.png', prompt: 'p', async: true })
    expect(result).toMatchObject({ ok: true, usedAsync: true })
    expect(calls[0]?.url).toBe('https://gateway.test/v1/videos')
    expect(JSON.parse(calls[0]?.body ?? '{}')).toMatchObject({ metadata: { task_type: 't2i' } })
    expect(calls[1]?.url).toBe('https://gateway.test/v1/videos/task-1')
  })

  it('states image-to-image for an asynchronous request that carries references', async () => {
    const root = await workspace()
    await writeFile(join(root, 'ref.png'), PNG_WITH_ALPHA)
    scripts.push(
      { body: '{"task_id":"task-2"}' },
      { body: '{"status":"succeeded","metadata":{"url":"https://cdn.test/out.png"}}' },
      { body: PNG_WITH_ALPHA },
    )
    await gateway().generate({ workspaceRoot: root, outRelPath: 'a.png', prompt: 'p', references: ['ref.png'], async: true })
    expect(JSON.parse(calls[0]?.body ?? '{}')).toMatchObject({ metadata: { task_type: 'i2i' } })
  })

  it('reports a submission failure, a missing task id, and a failed task', async () => {
    const root = await workspace()
    const g = gateway()
    const request = { workspaceRoot: root, outRelPath: 'a.png', prompt: 'p', async: true } as const

    scripts.push({ status: 500, body: 'boom' })
    await expect(g.generate(request)).resolves.toMatchObject({ ok: false, reason: 'unreachable' })

    scripts.push({ body: '{"status":"queued"}' })
    await expect(g.generate(request)).resolves.toMatchObject({ ok: false, reason: 'rejected' })

    scripts.push({ body: '{"id":"task-3"}' }, { body: '{"status":"failed"}' })
    await expect(g.generate(request)).resolves.toMatchObject({ ok: false, reason: 'async-failed' })
  })

  it('reports a task that completed without an artifact, and a task that never finishes', async () => {
    const root = await workspace()
    const g = gateway({ config: { timeoutMs: 60, pollIntervalMs: 5 } })
    const request = { workspaceRoot: root, outRelPath: 'a.png', prompt: 'p', async: true } as const

    scripts.push({ body: '{"id":"task-4"}' }, { body: '{"status":"completed"}' })
    await expect(g.generate(request)).resolves.toMatchObject({ ok: false, reason: 'no-artifact' })

    // The task keeps reporting progress but never reaches a terminal status.
    scripts.push({ body: '{"id":"task-5"}' })
    for (let index = 0; index < 40; index += 1) scripts.push({ body: '{"status":"running","progress":10}' })
    const stillRunning = await g.generate(request)
    expect(stillRunning).toMatchObject({ ok: false, reason: 'timed-out' })
    if (stillRunning.ok) throw new Error('expected the task to time out')
    expect(stillRunning.detail).toContain('last progress 10%')
  })

  it('stops polling when the caller cancels', async () => {
    const root = await workspace()
    const controller = new AbortController()
    scripts.push({ body: '{"id":"task-6"}' }, () => {
      controller.abort()
      return { body: '{"status":"running"}' }
    })
    await expect(
      gateway({ config: { timeoutMs: 5000, pollIntervalMs: 5 } }).generate(
        { workspaceRoot: root, outRelPath: 'a.png', prompt: 'p', async: true },
        controller.signal,
      ),
    ).resolves.toMatchObject({ ok: false, reason: 'timed-out', detail: 'cancelled' })
  })
})

describe('request failures', () => {
  it('maps a caller abort to a cancellation and a transport error to unreachable', async () => {
    const root = await workspace()
    const cancelled = new AbortController()
    scripts.push(() => {
      cancelled.abort()
      return new Error('aborted by caller')
    })
    await expect(
      gateway().generate({ workspaceRoot: root, outRelPath: 'a.png', prompt: 'p' }, cancelled.signal),
    ).resolves.toMatchObject({ ok: false, reason: 'timed-out', detail: 'cancelled' })

    scripts.push(new Error('socket hang up'))
    await expect(
      gateway().generate({ workspaceRoot: root, outRelPath: 'b.png', prompt: 'p' }),
    ).resolves.toMatchObject({ ok: false, reason: 'unreachable', detail: 'socket hang up' })

    scripts.push(() => {
      // A transport that rejects with a non-Error value still reports a reachable detail.
      throw 'string failure'
    })
    await expect(
      gateway().generate({ workspaceRoot: root, outRelPath: 'c.png', prompt: 'p' }),
    ).resolves.toMatchObject({ ok: false, reason: 'unreachable', detail: 'string failure' })
  })

  it('reports its own request budget running out', async () => {
    const root = await workspace()
    scripts.push(
      () =>
        new Promise<never>((_resolve, reject) => {
          // Never answers: the gateway's own timeout aborts the request.
          setTimeout(() =>{  reject(new Error('timeout')) }, 200)
        }),
    )
    await expect(
      gateway({ config: { timeoutMs: 30 } }).generate({ workspaceRoot: root, outRelPath: 'a.png', prompt: 'p' }),
    ).resolves.toMatchObject({ ok: false, reason: 'timed-out', detail: 'no answer within 0s' })
  })
})

describe('artifact geometry', () => {
  it('reads dimensions and alpha from the formats the gateway can answer in', async () => {
    const root = await workspace()
    const cases: Array<[string, Buffer, { width: number; height: number; hasAlpha: boolean }]> = [
      ['png-alpha.png', PNG_WITH_ALPHA, { width: 1, height: 1, hasAlpha: true }],
      ['png-plain.png', pngWithoutAlpha(320, 200), { width: 320, height: 200, hasAlpha: false }],
      ['photo.jpg', jpegFrame(640, 480), { width: 640, height: 480, hasAlpha: false }],
      ['bare.jpg', jpegWithoutFrame(), { width: 2720, height: 1536, hasAlpha: false }],
      ['extended.webp', webpExtended(300, 200, true), { width: 300, height: 200, hasAlpha: true }],
      ['plain.webp', webpExtended(300, 200, false), { width: 300, height: 200, hasAlpha: false }],
      ['lossy.webp', webpLossy(320, 180), { width: 320, height: 180, hasAlpha: false }],
      ['lossless.webp', webpLossless(320, 180, true), { width: 320, height: 180, hasAlpha: true }],
      // An animated WebP carries no still frame this reader understands.
      ['animated.webp', webpUnknownFormat(), { width: 2720, height: 1536, hasAlpha: false }],
    ]
    const g = gateway()
    for (const [name, bytes, expected] of cases) {
      scripts.push(inlineAnswer(bytes))
      const result = await g.generate({ workspaceRoot: root, outRelPath: 'deck/' + name, prompt: 'p' })
      expect(result, name).toMatchObject({ ok: true, ...expected })
    }
  })
})

describe('failure reporting at the boundaries', () => {
  it('reports a poll read that fails mid-flight', async () => {
    const root = await workspace()
    scripts.push({ body: '{"id":"task-7"}' }, { status: 502, body: 'bad gateway' })
    await expect(
      gateway().generate({ workspaceRoot: root, outRelPath: 'a.png', prompt: 'p', async: true }),
    ).resolves.toMatchObject({ ok: false, reason: 'unreachable', detail: '502: bad gateway' })
  })

  it('treats a task status that is not a string as still running', async () => {
    const root = await workspace()
    scripts.push(
      { body: '{"id":"task-8"}' },
      { body: '{"status":42}' },
      { body: '{"status":"completed","metadata":{"url":"https://cdn.test/out.png"}}' },
      { body: PNG_WITH_ALPHA },
    )
    await expect(
      gateway({ config: { timeoutMs: 5000 } }).generate({
        workspaceRoot: root,
        outRelPath: 'a.png',
        prompt: 'p',
        async: true,
      }),
    ).resolves.toMatchObject({ ok: true })
  })

  it('carries a non-Error storage failure into the write detail', async () => {
    const root = await workspace()
    scripts.push(inlineAnswer())
    fsFault.mode = 'write'
    await expect(
      gateway().generate({ workspaceRoot: root, outRelPath: 'a.png', prompt: 'p' }),
    ).resolves.toEqual({ ok: false, reason: 'unwritable', detail: 'disk full' })
  })

  it('carries a non-Error path failure into the output-planning detail', async () => {
    const root = await workspace()
    scripts.push(inlineAnswer())
    fsFault.mode = 'realpath'
    await expect(
      gateway().generate({ workspaceRoot: root, outRelPath: 'a.png', prompt: 'p' }),
    ).resolves.toEqual({ ok: false, reason: 'unwritable', detail: 'link farm unavailable' })
  })


  it('carries a non-Error read failure into the reference detail', async () => {
    const root = await workspace()
    await writeFile(join(root, 'ref.png'), PNG_WITH_ALPHA)
    fsFault.mode = 'read'
    const readFailure = await gateway().generate({
      workspaceRoot: root,
      outRelPath: 'a.png',
      prompt: 'p',
      references: ['ref.png'],
    })
    expect(readFailure).toMatchObject({ ok: false, reason: 'rejected' })
    if (readFailure.ok) throw new Error('expected the unreadable reference to be refused')
    expect(readFailure.detail).toContain('file handle closed')
  })

  it('downloads with the caller signal and reports a download that throws', async () => {
    const root = await workspace()
    const controller = new AbortController()
    scripts.push(
      { body: JSON.stringify({ data: [{ url: 'https://cdn.test/with-signal.png' }] }) },
      { body: PNG_WITH_ALPHA },
      { body: JSON.stringify({ data: [{ url: 'https://cdn.test/throws.png' }] }) },
      new Error('connection reset'),
    )
    const g = gateway()
    await expect(
      g.generate({ workspaceRoot: root, outRelPath: 'a.png', prompt: 'p' }, controller.signal),
    ).resolves.toMatchObject({ ok: true })
    await expect(
      g.generate({ workspaceRoot: root, outRelPath: 'b.png', prompt: 'p' }, controller.signal),
    ).resolves.toMatchObject({ ok: false, reason: 'unreachable' })
  })

  it('ignores non-object entries in an otherwise valid artifact list', async () => {
    const root = await workspace()
    scripts.push({
      body: JSON.stringify({ data: ['not-an-entry', { b64_json: PNG_WITH_ALPHA.toString('base64') }] }),
    })
    await expect(
      gateway().generate({ workspaceRoot: root, outRelPath: 'a.png', prompt: 'p' }),
    ).resolves.toMatchObject({ ok: true })
  })

  it('carries a non-Error path failure into the reference detail', async () => {
    const root = await workspace()
    await writeFile(join(root, 'ref.png'), PNG_WITH_ALPHA)
    fsFault.mode = 'realpath'
    await expect(
      gateway().generate({ workspaceRoot: root, outRelPath: 'a.png', prompt: 'p', references: ['ref.png'] }),
    ).resolves.toEqual({ ok: false, reason: 'rejected', detail: 'link farm unavailable' })
  })
})


// Two fetch stubs live here on purpose: `flowFetch` answers by inspecting each call's shape
// (method, path, body), which suits the flow-shaped cases ported from the original spec, while
// the scripted `scripts` queue at the top of the file drives exact request sequences such as the
// asynchronous task walk.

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

function flowFetch(handler: (call: Call) => Response): { calls: Call[]; restore: () => void } {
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

function flowGateway(_workspaceRoot: string, key: string | null = 'test-key'): ImageGateway {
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

describe('ratio presets and billed tiers', () => {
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
    const stub = flowFetch((call) => {
      if (call.url.includes('/images/generations')) {
        return new Response(JSON.stringify({ data: [{ url: 'https://artifact.test/one.png' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(new Blob([new Uint8Array(bytes)]), { status: 200 })
    })

    try {
      const result = await flowGateway(workspace).generate({
        workspaceRoot: workspace,
        outRelPath: 'decks/demo/assets/reference/s1.png',
        prompt: 'cover',
        ratio: '16:9',
      })
      expect(result).toMatchObject({ ok: true })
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
    const stub = flowFetch((call) => {
      if (call.method === 'POST') {
        return new Response(JSON.stringify({ data: [{ url: 'https://artifact.test/two.png' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(new Blob([new Uint8Array(pngBytes(2720, 1536))]), { status: 200 })
    })

    try {
      const result = await flowGateway(workspace).generate({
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
    const stub = flowFetch(() => new Response('{}', { status: 200 }))
    try {
      const result = await flowGateway(workspace, null).generate({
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
    const stub = flowFetch(() => new Response('{}', { status: 200 }))
    try {
      const result = await flowGateway(workspace).generate({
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

    const unauthorized = flowFetch(() => new Response(
      JSON.stringify({ error: { message: 'invalid token' } }),
      { status: 401, headers: { 'content-type': 'application/json' } },
    ))
    try {
      const result = await flowGateway(workspace).generate({
        workspaceRoot: workspace,
        outRelPath: 's1.png',
        prompt: 'cover',
      })
      expect(result).toEqual({ ok: false, reason: 'unauthorized', detail: 'invalid token' })
    } finally {
      unauthorized.restore()
    }

    const rejected = flowFetch(() => new Response(
      JSON.stringify({ error: { message: 'unsupported_size' } }),
      { status: 500, headers: { 'content-type': 'application/json' } },
    ))
    try {
      const result = await flowGateway(workspace).generate({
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
    const stub = flowFetch(() => new Response(JSON.stringify({ data: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }))
    try {
      expect(await flowGateway(workspace).probe()).toEqual({ ok: true })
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
    const stub = flowFetch((call) => {
      if (call.method === 'POST') {
        return new Response(JSON.stringify({ data: [{ url: 'https://artifact.test/cut.png' }] }), {
          status: 200, headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(new Blob([new Uint8Array(rgba)]), { status: 200 })
    })
    try {
      const result = await flowGateway(workspace).generate({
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
    const stub = flowFetch((call) => {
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
      const result = await flowGateway(workspace).generate({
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
    const stub = flowFetch(() => new Response('{}', { status: 200 }))
    try {
      const result = await flowGateway(workspace).generate({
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
    const stub = flowFetch((call) => {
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
      const result = await flowGateway(workspace).generate({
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
    const stub = flowFetch(() => new Response('{}', { status: 200 }))
    try {
      const result = await flowGateway(workspace).generate({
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
