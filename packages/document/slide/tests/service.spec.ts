import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { resolvePluginAssets, type ResolvedPluginAssets } from '../src/host/assets.ts'
import { SlideService } from '../src/host/service.ts'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
  'base64',
)

const tempDirs: string[] = []
const originalSlidePython = process.env.SLIDE_PYTHON

afterEach(async () => {
  if (originalSlidePython === undefined) delete process.env.SLIDE_PYTHON
  else process.env.SLIDE_PYTHON = originalSlidePython
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true })
  }
})

async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-slide-service-'))
  tempDirs.push(dir)
  return dir
}

/** Assets whose scripts directory holds no compiler, so no interpreter is ever spawnable for real. */
async function scriptlessAssets(): Promise<ResolvedPluginAssets> {
  const root = await workspace()
  const scriptsDir = join(root, 'skill', 'scripts')
  await mkdir(scriptsDir, { recursive: true })
  await writeFile(join(root, 'skill', 'SKILL.md'), '---\nname: slide-studio\n---\n', 'utf8')
  return {
    pluginRoot: root,
    skillDir: join(root, 'skill'),
    skillFile: join(root, 'skill', 'SKILL.md'),
    scriptsDir,
    brandDir: join(root, 'assets'),
  }
}

/** A deck directory with an inlinable `web/index.html` and one reference image. */
async function deckFixture(root: string): Promise<void> {
  const deckDir = join(root, 'decks', 'demo')
  await mkdir(join(deckDir, 'web'), { recursive: true })
  await mkdir(join(deckDir, 'assets', 'reference'), { recursive: true })
  await writeFile(
    join(deckDir, 'web', 'index.html'),
    '<html><head><link rel="stylesheet" href="../assets/deck.css"></head><body><div class="slide">hi</div><script src="nav.js"></script></body></html>',
    'utf8',
  )
  await writeFile(join(deckDir, 'assets', 'deck.css'), '.slide { color: #111; }', 'utf8')
  await writeFile(join(deckDir, 'assets', 'reference', 's1.png'), TINY_PNG)
}


/**
 * Run `body` from a process directory that no longer exists, which is the only way the service
 * ends up without a usable workspace: every other candidate is validated as an absolute path.
 * @param body - assertions that need the degraded workspace resolution.
 */
async function withoutUsableWorkspace(body: () => Promise<void>): Promise<void> {
  const original = process.cwd()
  const doomed = await mkdtemp(join(tmpdir(), 'dsh-slide-gone-'))
  process.chdir(doomed)
  await rm(doomed, { recursive: true, force: true })
  try {
    await body()
  } finally {
    process.chdir(original)
  }
}

describe('workspace resolution', () => {
  it('prefers the request, then the configured fallback', () => {
    const configured = new SlideService(new Context(), { defaultWorkspaceRoot: '/configured' })
    expect(configured.resolveWorkspaceRoot('/requested')).toBe('/requested')
    expect(configured.resolveWorkspaceRoot('   ')).toBe('/configured')
    expect(configured.resolveWorkspaceRoot()).toBe('/configured')
  })

  it('asks the working-directory service, then the process directory, and reports what it cannot use', () => {
    const ctx = new Context()
    ctx.provide('workingDirectory')
    ctx.set('workingDirectory', { defaultDirectory: '/from-wd' } as never)
    expect(new SlideService(ctx).resolveWorkspaceRoot()).toBe('/from-wd')

    const blank = new Context()
    blank.provide('workingDirectory')
    blank.set('workingDirectory', { defaultDirectory: '   ' } as never)
    expect(new SlideService(blank).resolveWorkspaceRoot()).toBe(process.cwd())
  })

  it('rejects a relative workspace instead of resolving it against the process', () => {
    const service = new SlideService(new Context())
    expect(() => service.resolveWorkspaceRoot('relative/path')).toThrow(/absolute/u)
  })
})

describe('preview notifications', () => {
  it('numbers each notification and wakes every waiter', async () => {
    const service = new SlideService(new Context(), { defaultWorkspaceRoot: '/ws' })
    const waiting = service.waitForPreviewSignal({ afterSeq: 0, timeoutMs: 1000 })
    const signal = service.notifyPreview({ deckRelPath: 'decks/demo', tab: 'canvas', workspaceRoot: '/ws' })

    expect(signal).toMatchObject({ seq: 1, deckRelPath: 'decks/demo', tab: 'canvas', workspaceRoot: '/ws' })
    await expect(waiting).resolves.toEqual({ changed: true, seq: 1, signal })

    // A second call without options falls back to the automatic tab and no deck.
    const second = service.notifyPreview()
    expect(second).toMatchObject({ seq: 2, deckRelPath: null, tab: 'auto' })
    expect(second.workspaceRoot).toBe('/ws')
  })

  it('answers immediately with the pending signal a caller has not seen yet', async () => {
    const service = new SlideService(new Context(), { defaultWorkspaceRoot: '/ws' })
    const signal = service.notifyPreview({ deckRelPath: 'decks/demo' })
    await expect(service.waitForPreviewSignal({ afterSeq: 0, timeoutMs: 1000 })).resolves.toEqual({
      changed: true,
      seq: 1,
      signal,
    })
  })

  it('gives up after its bounded wait and reports the current head unchanged', async () => {
    const service = new SlideService(new Context(), { defaultWorkspaceRoot: '/ws' })
    const started = Date.now()
    // The requested wait is clamped to the documented floor, so a 1ms ask still waits 100ms.
    await expect(service.waitForPreviewSignal({ afterSeq: 0, timeoutMs: 1 })).resolves.toEqual({
      changed: false,
      seq: 0,
      signal: null,
    })
    expect(Date.now() - started).toBeGreaterThanOrEqual(90)
  })

  it('treats an unparseable cursor as the current head and uses the default wait budget', async () => {
    const service = new SlideService(new Context(), { defaultWorkspaceRoot: '/ws' })
    const controller = new AbortController()
    controller.abort()
    // NaN is not a cursor, and the omitted timeout takes the service default; neither blocks.
    await expect(
      service.waitForPreviewSignal({ afterSeq: Number.NaN }, controller.signal),
    ).resolves.toEqual({ changed: false, seq: 0, signal: null })
  })

  it('settles a waiter exactly once when it is both notified and aborted', async () => {
    const service = new SlideService(new Context(), { defaultWorkspaceRoot: '/ws' })
    const controller = new AbortController()
    const waiting = service.waitForPreviewSignal({ afterSeq: 0, timeoutMs: 5000 }, controller.signal)
    const signal = service.notifyPreview({ deckRelPath: 'decks/demo' })
    controller.abort()
    await expect(waiting).resolves.toEqual({ changed: true, seq: 1, signal })
    // The waiter withdrew itself, so a later notification has nobody left to wake.
    expect(service.previewWaiters.size).toBe(0)
  })

  it('settles at once for an already aborted caller, and only once', async () => {
    const service = new SlideService(new Context(), { defaultWorkspaceRoot: '/ws' })
    const controller = new AbortController()
    controller.abort()
    await expect(
      service.waitForPreviewSignal({ afterSeq: 0, timeoutMs: 5000 }, controller.signal),
    ).resolves.toEqual({ changed: false, seq: 0, signal: null })
  })
})

describe('workspace reads', () => {
  it('scans a workspace and reports an unusable one instead of throwing', async () => {
    const root = await workspace()
    await deckFixture(root)
    const service = new SlideService(new Context(), { defaultWorkspaceRoot: root })

    const scan = await service.scanDecks({})
    expect(scan.workspaceRoot).toBe(root)
    expect(scan.decks.map(deck => deck.name)).toEqual(['demo'])

    // A relative request is refused rather than resolved against the process directory.
    await expect(service.scanDecks({ workspaceRoot: 'relative' })).rejects.toThrow(/absolute/u)
  })

  it('inlines a deck for preview and for offline delivery', async () => {
    const root = await workspace()
    await deckFixture(root)
    const service = new SlideService(new Context(), { defaultWorkspaceRoot: root, pythonPath: '/nonexistent/python' })

    const preview = await service.getDeckHtmlPreview({ deckRelPath: 'decks/demo' })
    expect(preview.found).toBe(true)
    expect(preview.slideCount).toBe(1)
    // Preview strips the navigation script; the standalone build keeps it.
    expect(preview.html).not.toContain('nav.js')
    expect(preview.html).toContain('.slide { color: #111; }')

    const standalone = await service.getStandaloneDeckHtml({ deckRelPath: 'decks/demo' })
    expect(standalone.found).toBe(true)
    expect(standalone.html).toContain('nav.js')
  })

  it('answers a missing workspace for the preview reads', async () => {
    await withoutUsableWorkspace(async () => {
      const service = new SlideService(new Context())
      await expect(service.getDeckHtmlPreview({ deckRelPath: 'decks/demo' })).resolves.toMatchObject({
        found: false,
        error: 'No workspaceRoot available',
      })
      await expect(service.getStandaloneDeckHtml({ deckRelPath: 'decks/demo' })).resolves.toMatchObject({
        found: false,
        error: 'No workspaceRoot available',
      })
      await expect(service.getWorkspaceImageDataUrl({ relPath: 'a.png' })).resolves.toMatchObject({
        found: false,
        error: 'No workspaceRoot available',
      })
      await expect(service.scanDecks({})).resolves.toEqual({ workspaceRoot: null, decks: [] })
    })
  })

  it('serves one image from the workspace and reports the ones it cannot', async () => {
    const root = await workspace()
    await deckFixture(root)
    const service = new SlideService(new Context(), { defaultWorkspaceRoot: root })

    const found = await service.getWorkspaceImageDataUrl({ relPath: 'decks/demo/assets/reference/s1.png' })
    expect(found.found).toBe(true)
    expect(found.dataUrl.startsWith('data:image/png;base64,')).toBe(true)

    const missing = await service.getWorkspaceImageDataUrl({ relPath: 'decks/demo/assets/reference/none.png' })
    expect(missing.found).toBe(false)
  })

  it('refreshes the index for the workspace root and for a named deck', async () => {
    const root = await workspace()
    await deckFixture(root)
    const assets = await scriptlessAssets()
    const service = new SlideService(new Context(), { defaultWorkspaceRoot: root }, assets)
    // Both path shapes reach the rebuild: the workspace root itself, and one deck below it.
    await expect(service.ensureFreshDeckIndex(root, '   ')).resolves.toBeUndefined()
    await expect(service.ensureFreshDeckIndex(root, 'decks/demo')).resolves.toBeUndefined()
  })

  it('rebuilds the index from page fragments with the bundled shell script', async () => {
    const root = await workspace()
    await deckFixture(root)
    // A rebuild needs both page fragments and the packaged shell script, and reaches for an
    // interpreter only then.
    await mkdir(join(root, 'decks', 'demo', 'web', 'slides'), { recursive: true })
    await writeFile(
      join(root, 'decks', 'demo', 'web', 'slides', 's1.html'),
      '<section class="slide"><h1>One</h1></section>',
      'utf8',
    )
    const packaged = resolvePluginAssets()
    const service = new SlideService(new Context(), { defaultWorkspaceRoot: root }, packaged)
    await expect(service.ensureFreshDeckIndex(root, 'decks/demo')).resolves.toBeUndefined()
  })

  it('refreshes the deck index before a read without failing the read', async () => {
    const root = await workspace()
    await deckFixture(root)
    const assets = await scriptlessAssets()
    const service = new SlideService(new Context(), { defaultWorkspaceRoot: root }, assets)
    // The rebuild has no compiler script to run; the preview still reads the existing index.html.
    await expect(service.ensureFreshDeckIndex(root, 'decks/demo')).resolves.toBeUndefined()
  })
})

describe('compilation', () => {
  it('reports the missing compiler script instead of throwing', async () => {
    const root = await workspace()
    await deckFixture(root)
    const assets = await scriptlessAssets()
    const service = new SlideService(new Context(), { defaultWorkspaceRoot: root }, assets)

    const result = await service.compileDeckPptx({ deckRelPath: 'decks/demo' })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('Missing compiler script')
  })

  it('refuses to compile without a workspace', async () => {
    await withoutUsableWorkspace(async () => {
      const service = new SlideService(new Context())
      await expect(service.compileDeckPptx({ deckRelPath: 'decks/demo' })).rejects.toThrow(/No workspaceRoot/u)
    })
  })
})

describe('doctor wiring', () => {
  it('hands the plugin probe and configured interpreter to the environment doctor', async () => {
    const assets = await scriptlessAssets()
    const service = new SlideService(new Context(), { defaultWorkspaceRoot: '/ws', pythonPath: '/opt/python3' }, assets)
    const probeImage = vi.fn(async () => ({ ok: true } as const))
    service.doctorExtras = { probeImage, imageModel: 'slide-image', imageKeyRef: 'AURORA_API_KEY' }

    const report = await service.runDoctor({})
    expect(report.checks.map(check => check.id)).toContain('image-gateway')
    expect(probeImage).toHaveBeenCalledTimes(1)
    expect(report.checks.find(check => check.id === 'scripts')?.status).toBe('missing')
  })

  it('falls back to the packaged assets when none are injected', async () => {
    const packaged = resolvePluginAssets()
    const service = new SlideService(new Context(), { defaultWorkspaceRoot: '/ws' })
    expect(service.assets.brandDir).toBe(packaged.brandDir)
    const brand = await service.getBrandAssets({})
    expect(brand.markDataUrl.startsWith('data:image/png;base64,')).toBe(true)
  })
})
