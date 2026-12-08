import { mkdir, mkdtemp, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ResolvedPluginAssets } from '../src/host/assets.ts'
import { buildOptimizeKey } from '../src/host/imageOptimizer.ts'
import {
  assertAbsoluteWorkspace,
  readDeckHtmlPreview,
  readStandaloneDeckHtml,
  readWorkspaceImageDataUrl,
  resolveConfinedWorkspacePath,
  scanWorkspaceDecks,
} from '../src/host/decks.ts'
import type { DeckSummary } from '../src/shared/types.ts'

/**
 * Filesystem behaviour the cases script: calls that fail as if a file changed between two
 * reads, and the paths a preview actually read so a cached answer is observable.
 */
const fsControl = vi.hoisted(() => ({
  failing: new Map<string, unknown>(),
  reads: [] as string[],
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  /** Make one filesystem call throw the case's injected value before the real one runs. */
  const guarded = <Call extends (...args: never[]) => Promise<unknown>>(call: string, run: Call): Call =>
    // The wrapper forwards the caller's arguments unchanged, so it keeps the original overloads.
    (async (...args: never[]) => {
      const injected = fsControl.failing.get(`${call}:${String(args[0])}`)
      if (injected !== undefined) throw injected
      return run(...args)
    }) as Call
  const readFile = guarded('readFile', actual.readFile)
  return {
    ...actual,
    readdir: guarded('readdir', actual.readdir),
    stat: guarded('stat', actual.stat),
    realpath: guarded('realpath', actual.realpath),
    readFile: (...args: Parameters<typeof actual.readFile>) => {
      const [path] = args
      if (typeof path === 'string') fsControl.reads.push(path)
      return readFile(...args)
    },
  }
})

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
  'base64',
)

/** A PNG above the 36 KiB conversion floor, so the optimizer treats it as worth converting. */
const CONVERTIBLE_PNG = Buffer.alloc(40 * 1024, 3)

/** A PNG past the 15 MB inline budget. */
const OVERSIZED_PNG = Buffer.alloc(16 * 1024 * 1024 + 1)

/** The optimizer's on-disk cache, primed by the cases instead of running Python. */
const IMAGE_CACHE_DIR = join(tmpdir(), '@deepseek-ai/dsh-slide-img-cache-v1')

const tempDirs: string[] = []
const cacheFiles: string[] = []

afterEach(async () => {
  fsControl.failing.clear()
  fsControl.reads.length = 0
  while (cacheFiles.length > 0) {
    const file = cacheFiles.pop()
    if (file !== undefined) await rm(file, { force: true })
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true })
  }
})

async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-slide-decks-'))
  tempDirs.push(dir)
  return dir
}

/** Write the files and directories of one case under `base`, keyed by path relative to it. */
async function populate(
  base: string,
  layout: {
    files?: Record<string, string | Buffer> | undefined
    dirs?: string[] | undefined
    symlinks?: Record<string, string> | undefined
    times?: Record<string, number> | undefined
  },
): Promise<void> {
  await mkdir(base, { recursive: true })
  for (const dir of layout.dirs ?? []) await mkdir(join(base, dir), { recursive: true })
  for (const [path, contents] of Object.entries(layout.files ?? {})) {
    const abs = join(base, path)
    await mkdir(dirname(abs), { recursive: true })
    await writeFile(abs, contents)
  }
  for (const [path, target] of Object.entries(layout.symlinks ?? {})) {
    const abs = join(base, path)
    await mkdir(dirname(abs), { recursive: true })
    await symlink(target, abs)
  }
  for (const [path, stamp] of Object.entries(layout.times ?? {})) {
    await utimes(join(base, path), new Date(stamp), new Date(stamp))
  }
}

/** A bundled-asset layout; only the paths `decks.ts` reads to locate the WebP scripts matter. */
async function bundledAssets(): Promise<ResolvedPluginAssets> {
  const root = await workspace()
  const scriptsDir = join(root, 'skill', 'scripts')
  await mkdir(scriptsDir, { recursive: true })
  return {
    pluginRoot: root,
    skillDir: join(root, 'skill'),
    skillFile: join(root, 'skill', 'SKILL.md'),
    scriptsDir,
    brandDir: join(root, 'assets'),
  }
}

/** Pre-seed the optimizer's disk cache, so a case never needs a real Python/Pillow run. */
async function primeWebp(
  absPath: string,
  parameters: { quality: number; maxWidth?: number },
): Promise<void> {
  const realPath = await realpath(absPath)
  const info = await stat(realPath)
  const key = buildOptimizeKey({
    realPath,
    mtimeMs: info.mtimeMs,
    size: info.size,
    quality: parameters.quality,
    maxWidth: parameters.maxWidth,
  })
  const file = join(IMAGE_CACHE_DIR, `${key}.webp`)
  await mkdir(IMAGE_CACHE_DIR, { recursive: true })
  await writeFile(file, Buffer.from('webp-bytes'))
  cacheFiles.push(file)
}

/** A deck under `<root>/deck` with the given files and a `web/index.html`. */
async function makeDeck(
  layout: Parameters<typeof populate>[1] = {},
  html: { head?: string | undefined; body?: string | undefined } = {},
): Promise<{ root: string; deckDir: string }> {
  const root = await workspace()
  const deckDir = join(root, 'deck')
  await populate(deckDir, layout)
  await mkdir(join(deckDir, 'web'), { recursive: true })
  await writeFile(join(deckDir, 'web', 'index.html'), page(html), 'utf8')
  return { root, deckDir }
}

function page(html: { head?: string | undefined; body?: string | undefined }): string {
  return `<html><head>${html.head ?? ''}</head><body>${html.body ?? ''}</body></html>`
}

describe('workspace path rules', () => {
  it('refuses a workspace that is not an absolute, NUL-free path', () => {
    expect(() => assertAbsoluteWorkspace('  ')).toThrow(/absolute path/u)
    expect(() => assertAbsoluteWorkspace('relative/dir')).toThrow(/absolute path/u)
    expect(() => assertAbsoluteWorkspace('/tmp/has\0nul')).toThrow(/NUL/u)
    expect(assertAbsoluteWorkspace('  /tmp/decks  ')).toBe('/tmp/decks')
  })

  it('refuses a relative path that is empty, absolute, or carries NUL', async () => {
    const root = await workspace()
    for (const relPath of ['', '   ', '/etc/passwd', 'a\0b']) {
      await expect(resolveConfinedWorkspacePath(root, relPath)).rejects.toThrow(/Invalid workspace-relative/u)
    }
  })

  it('refuses traversal and keeps the resolved path inside the workspace', async () => {
    const root = await workspace()
    await expect(resolveConfinedWorkspacePath(root, '../escape.txt')).rejects.toThrow(/escapes workspace/u)
    const inside = join(root, 'deck', 's1.png')
    await mkdir(join(root, 'deck'), { recursive: true })
    await writeFile(inside, 'x')
    // Resolution answers the real path, which macOS rewrites under /private.
    expect(await resolveConfinedWorkspacePath(root, 'deck/s1.png')).toBe(await realpath(inside))
  })

  it('follows a dangling symlink and refuses one that points outside', async () => {
    const root = await workspace()
    const outside = await workspace()
    const realRoot = await realpath(root)
    const realOutside = await realpath(outside)
    await writeFile(join(realOutside, 'secret.txt'), 'x')

    // A dangling link inside the workspace is resolved to its target when that target stays inside.
    await symlink(join(realRoot, 'later.txt'), join(realRoot, 'pending.txt'))
    expect(await resolveConfinedWorkspacePath(root, 'pending.txt')).toBe(join(realRoot, 'later.txt'))

    // A link pointing outside the workspace is refused, whether or not the target exists.
    await symlink(join(realOutside, 'secret.txt'), join(realRoot, 'escape.txt'))
    await expect(resolveConfinedWorkspacePath(root, 'escape.txt')).rejects.toThrow(/escapes workspace/u)
    await symlink(join(realOutside, 'nothing.txt'), join(realRoot, 'dangling-escape.txt'))
    await expect(resolveConfinedWorkspacePath(root, 'dangling-escape.txt')).rejects.toThrow(/escapes workspace/u)
  })

  it('refuses a dangling link whose parent chain leaves the workspace', async () => {
    const root = await workspace()
    const outside = await workspace()
    await symlink(await realpath(outside), join(await realpath(root), 'out'))
    await expect(resolveConfinedWorkspacePath(root, 'out/missing.png')).rejects.toThrow(/escapes workspace/u)
  })

  it('refuses an existing symlink that resolves outside the workspace', async () => {
    const root = await workspace()
    const outside = await realpath(await workspace())
    const realRoot = await realpath(root)
    await writeFile(join(outside, 'secret.txt'), 'x')
    await symlink(join(outside, 'secret.txt'), join(realRoot, 'link.txt'))
    await expect(resolveConfinedWorkspacePath(root, 'link.txt')).rejects.toThrow(/escapes workspace/u)
  })

  /** Link topologies the resolver follows or refuses, one row each. */
  const linkCases: Array<{
    name: string
    layout: Parameters<typeof populate>[1]
    /** Workspace-relative path being resolved. */
    relPath: string
    /** Resolved path, relative to the workspace's real root; omit when the path must be refused. */
    resolvesTo?: string
    rejects?: RegExp
  }> = [
    {
      name: 'a chain of links ending at a file resolves to that file',
      // The trailing separator on `b` makes the operating system reject the raw path (ENOTDIR),
      // which is what sends resolution into the one-link-at-a-time walk.
      layout: { files: { f: 'x' }, symlinks: { a: 'b', b: 'f/' } },
      relPath: 'a',
      resolvesTo: 'f',
    },
    {
      name: 'a target behind a linked parent directory that leaves the workspace is refused',
      layout: { files: { '../outside/f': 'x' }, symlinks: { sub: '../outside', a: 'sub/f/' } },
      relPath: 'a',
      rejects: /Symlink escapes workspace/u,
    },
    {
      name: 'a chain crossing a non-directory reports the filesystem error',
      layout: { files: { file: 'x' }, symlinks: { a: 'file/sub' } },
      relPath: 'a',
      rejects: /ENOTDIR/u,
    },
  ]

  it.each(linkCases)('$name', async (item) => {
    const root = await workspace()
    await populate(root, item.layout)
    const realRoot = await realpath(root)
    if (item.rejects !== undefined) {
      await expect(resolveConfinedWorkspacePath(root, item.relPath)).rejects.toThrow(item.rejects)
      return
    }
    expect(await resolveConfinedWorkspacePath(root, item.relPath)).toBe(join(realRoot, item.resolvesTo ?? ''))
  })
})

describe('deck scanning', () => {
  it('classifies slide, overview, verify, and explore images with their labels', async () => {
    const root = await workspace()
    const deckDir = join(root, 'decks', 'talk')
    await mkdir(join(deckDir, 'assets', 'reference'), { recursive: true })
    await mkdir(join(deckDir, 'assets', 'explore'), { recursive: true })
    await mkdir(join(deckDir, 'verify'), { recursive: true })
    await mkdir(join(deckDir, 'web'), { recursive: true })
    await writeFile(join(deckDir, 'assets', 'reference', 's1-cover.png'), TINY_PNG)
    await writeFile(join(deckDir, 'assets', 'reference', 's2-metrics.png'), TINY_PNG)
    await writeFile(join(deckDir, 'assets', 'reference', '2x2-grid.png'), TINY_PNG)
    await writeFile(join(deckDir, 'assets', 'reference', 'contact-sheet.png'), TINY_PNG)
    await writeFile(join(deckDir, 'assets', 'reference', 'brand-mark.png'), TINY_PNG)
    await writeFile(join(deckDir, 'assets', 'reference', 's3-draft.svg'), '<svg/>', 'utf8')
    await writeFile(join(deckDir, 'assets', 'explore', 'alt-a.png'), TINY_PNG)
    await writeFile(join(deckDir, 'verify', 'page-1.png'), TINY_PNG)
    await writeFile(join(deckDir, 'web', 'index.html'), '<html></html>', 'utf8')

    const [deck] = await scanWorkspaceDecks(root)
    expect(deck?.name).toBe('talk')
    expect(deck?.slides.map(slide => slide.label)).toEqual(['第 1 页', '第 2 页'])
    expect(deck?.overview?.label).toBe('2×2 总览')
    expect(deck?.exploreSlides.map(slide => slide.kind)).toEqual(['explore'])
    expect(deck?.verifyImages.map(slide => slide.label)).toEqual(['page-1'])
    expect(deck?.htmlRelPath).toBe('decks/talk/web/index.html')
  })

  it('reads a deck whose images sit in a plain reference directory', async () => {
    const root = await workspace()
    const deckDir = join(root, 'decks', 'plain')
    await mkdir(join(deckDir, 'reference'), { recursive: true })
    await writeFile(join(deckDir, 'reference', '01.png'), TINY_PNG)
    const [deck] = await scanWorkspaceDecks(root)
    expect(deck?.slides.map(slide => slide.label)).toEqual(['第 1 页'])
  })

  it('reports the newest PPTX and flags one older than the HTML', async () => {
    const root = await workspace()
    const deckDir = join(root, 'decks', 'stale')
    await mkdir(join(deckDir, 'web'), { recursive: true })
    await mkdir(join(deckDir, 'dist'), { recursive: true })
    await writeFile(join(deckDir, 'web', 'index.html'), '<html></html>', 'utf8')
    await writeFile(join(deckDir, 'dist', 'deck.pptx'), 'old', 'utf8')
    await writeFile(join(deckDir, 'dist', '~$lock.pptx'), 'temp', 'utf8')
    // The staleness window is a second wide, so the HTML must be clearly newer than the build.
    await utimes(join(deckDir, 'dist', 'deck.pptx'), new Date(1_000), new Date(1_000))
    await utimes(join(deckDir, 'web', 'index.html'), new Date(60_000), new Date(60_000))

    const [deck] = await scanWorkspaceDecks(root)
    expect(deck?.pptxRelPath).toBe('decks/stale/dist/deck.pptx')
    expect(deck?.pptxStale).toBe(true)
  })

  it('prefers deck.pptx when two builds share a timestamp', async () => {
    const root = await workspace()
    const deckDir = join(root, 'decks', 'tie')
    await mkdir(join(deckDir, 'dist'), { recursive: true })
    await writeFile(join(deckDir, 'dist', 'aaa.pptx'), 'a', 'utf8')
    await writeFile(join(deckDir, 'dist', 'deck.pptx'), 'b', 'utf8')
    const stamp = new Date(3_000)
    await utimes(join(deckDir, 'dist', 'aaa.pptx'), stamp, stamp)
    await utimes(join(deckDir, 'dist', 'deck.pptx'), stamp, stamp)

    const [deck] = await scanWorkspaceDecks(root)
    expect(deck?.pptxRelPath).toBe('decks/tie/dist/deck.pptx')
  })

  it('ignores directories that carry nothing to preview and stops at the depth limit', async () => {
    const root = await workspace()
    // An empty deck directory yields no summary at all.
    await mkdir(join(root, 'decks', 'empty'), { recursive: true })
    // Ignored directories are never walked into.
    await mkdir(join(root, '.git', 'slides'), { recursive: true })
    await writeFile(join(root, '.git', 'slides', 's1.png'), TINY_PNG)
    // A deck buried past the scan depth is not reported.
    await mkdir(join(root, 'a', 'b', 'c', 'd', 'deep', 'web'), { recursive: true })
    await writeFile(join(root, 'a', 'b', 'c', 'd', 'deep', 'web', 'index.html'), '<html></html>', 'utf8')

    expect(await scanWorkspaceDecks(root)).toEqual([])
  })

  it('returns nothing for a workspace that does not exist', async () => {
    expect(await scanWorkspaceDecks(join(await workspace(), 'missing'))).toEqual([])
  })

  it('reads the workspace root as a deck and keeps walking below it', async () => {
    const root = await workspace()
    await populate(root, {
      files: { 'web/index.html': page({}), 'assets/reference/s1.png': TINY_PNG },
      times: { 'assets/reference/s1.png': 1_000, 'web/index.html': 1_000 },
    })
    await populate(root, {
      files: { 'nested/web/index.html': page({}) },
      times: { 'nested/web/index.html': 2_000 },
    })

    const decks = await scanWorkspaceDecks(root)
    expect(decks.map(deck => deck.relPath)).toEqual(['nested', '.'])
    const rootDeck = decks.find(deck => deck.relPath === '.')
    expect(rootDeck?.name).toBe(basename(root))
    expect(rootDeck?.slides.map(slide => slide.name)).toEqual(['s1.png'])
  })

  it('orders decks by the newest change and breaks timestamp ties by path', async () => {
    const root = await workspace()
    await populate(root, {
      files: {
        'a-newest/web/index.html': page({}),
        'b-tie/web/index.html': page({}),
        'a-tie/web/index.html': page({}),
      },
      times: {
        'a-newest/web/index.html': 60_000,
        'b-tie/web/index.html': 30_000,
        'a-tie/web/index.html': 30_000,
      },
    })
    expect((await scanWorkspaceDecks(root)).map(deck => deck.relPath)).toEqual([
      'a-newest',
      'a-tie',
      'b-tie',
    ])
  })

  /** Deck layouts one scanning branch each; every row scans the workspace and inspects the result. */
  const scanCases: Array<{
    name: string
    layout: Parameters<typeof populate>[1]
    /** Filesystem calls to fail, keyed relative to the workspace. */
    failing?: Array<{ call: 'stat' | 'readdir'; path: string }>
    check: (decks: DeckSummary[]) => void
  }> = [
    {
      name: 'a reference path that is a file contributes no slides',
      layout: {
        files: { 'deck/reference': 'not a directory', 'deck/web/index.html': page({}) },
      },
      check: (decks) => {
        expect(decks.map(deck => deck.slides)).toEqual([[]])
        expect(decks[0]?.htmlRelPath).toBe('deck/web/index.html')
      },
    },
    {
      name: 'a subdirectory among the reference images is not a page',
      layout: {
        files: { 'deck/assets/reference/s1.png': TINY_PNG, 'deck/web/index.html': page({}) },
        dirs: ['deck/assets/reference/nested'],
      },
      check: (decks) => {
        expect(decks[0]?.slides.map(slide => slide.name)).toEqual(['s1.png'])
      },
    },
    {
      name: 'an image that disappears before it can be measured is skipped',
      layout: {
        files: {
          'deck/assets/reference/gone.png': TINY_PNG,
          'deck/assets/reference/kept.png': TINY_PNG,
          'deck/web/index.html': page({}),
        },
      },
      failing: [{ call: 'stat', path: 'deck/assets/reference/gone.png' }],
      check: (decks) => {
        expect(decks[0]?.slides.map(slide => slide.name)).toEqual(['kept.png'])
      },
    },
    {
      name: 'a deck whose HTML entry cannot be measured keeps no HTML path',
      layout: {
        files: { 'deck/assets/reference/s1.png': TINY_PNG, 'deck/web/index.html': page({}) },
      },
      failing: [{ call: 'stat', path: 'deck/web/index.html' }],
      check: (decks) => {
        expect(decks[0]?.htmlRelPath).toBeNull()
        expect(decks[0]?.slides.map(slide => slide.name)).toEqual(['s1.png'])
      },
    },
    {
      name: 'a dist path that is a file reports no build',
      layout: { files: { 'deck/dist': 'not a directory', 'deck/web/index.html': page({}) } },
      check: (decks) => {
        expect(decks[0]?.pptxRelPath).toBeNull()
      },
    },
    {
      name: 'a subdirectory in dist is not a build',
      layout: {
        files: { 'deck/dist/deck.pptx': 'pptx', 'deck/web/index.html': page({}) },
        dirs: ['deck/dist/nested'],
        times: { 'deck/dist/deck.pptx': 5_000 },
      },
      check: (decks) => {
        expect(decks[0]?.pptxRelPath).toBe('deck/dist/deck.pptx')
      },
    },
    {
      name: 'a build that disappears before it can be measured is skipped',
      layout: {
        files: {
          'deck/dist/aaa.pptx': 'a',
          'deck/dist/bbb.pptx': 'b',
          'deck/web/index.html': page({}),
        },
      },
      failing: [{ call: 'stat', path: 'deck/dist/bbb.pptx' }],
      check: (decks) => {
        expect(decks[0]?.pptxRelPath).toBe('deck/dist/aaa.pptx')
      },
    },
    {
      name: 'the newest of two builds wins',
      layout: {
        files: {
          'deck/dist/aaa.pptx': 'a',
          'deck/dist/bbb.pptx': 'b',
          'deck/web/index.html': page({}),
        },
        times: {
          'deck/dist/aaa.pptx': 3_000,
          'deck/dist/bbb.pptx': 9_000,
          'deck/web/index.html': 1_000,
        },
      },
      check: (decks) => {
        expect(decks[0]?.pptxRelPath).toBe('deck/dist/bbb.pptx')
      },
    },
    {
      name: 'two builds sharing a timestamp and no deck.pptx fall back to the path',
      layout: {
        files: {
          'deck/dist/bbb.pptx': 'b',
          'deck/dist/aaa.pptx': 'a',
          'deck/web/index.html': page({}),
        },
        times: {
          'deck/dist/bbb.pptx': 7_000,
          'deck/dist/aaa.pptx': 7_000,
          'deck/web/index.html': 1_000,
        },
      },
      check: (decks) => {
        expect(decks[0]?.pptxRelPath).toBe('deck/dist/aaa.pptx')
        expect(decks[0]?.pptxStale).toBe(false)
      },
    },
    {
      name: 'a directory that cannot be listed hides the decks below it',
      layout: { files: { 'deck/locked/inner/web/index.html': page({}) } },
      failing: [{ call: 'readdir', path: 'deck/locked' }],
      check: (decks) => {
        expect(decks).toEqual([])
      },
    },
    {
      name: 'loose files, dot directories, and generated asset directories are never walked',
      layout: {
        files: { 'README.md': 'notes', 'deck/.cache/slides/s1.png': TINY_PNG },
        dirs: [
          'deck/node_modules/slides',
          'deck/web',
          'deck/assets',
          'deck/reference',
          'deck/media',
          'deck/derived',
          'deck/dist',
          'deck/verify',
          'deck/brand',
          'deck/plates',
          'deck/spec',
        ],
        symlinks: { 'deck/skill': 'node_modules' },
      },
      check: (decks) => {
        expect(decks).toEqual([])
      },
    },
  ]

  it.each(scanCases)('$name', async (item) => {
    const root = await workspace()
    await populate(root, item.layout)
    for (const fault of item.failing ?? []) {
      fsControl.failing.set(
        `${fault.call}:${join(root, fault.path)}`,
        Object.assign(new Error(`injected ${fault.call} failure`), { code: 'EACCES' }),
      )
    }
    item.check(await scanWorkspaceDecks(root))
  })
})

describe('workspace images', () => {
  it('answers the file as a data URL and explains the ones it cannot serve', async () => {
    const root = await workspace()
    await writeFile(join(root, 'cover.png'), TINY_PNG)
    await writeFile(join(root, 'notes.txt'), 'text')
    await writeFile(join(root, 'huge.png'), Buffer.alloc(16 * 1024 * 1024 + 1))

    const served = await readWorkspaceImageDataUrl(root, 'cover.png')
    expect(served).toMatchObject({ found: true, mime: 'image/png' })
    expect(served.dataUrl.startsWith('data:image/png;base64,')).toBe(true)

    expect(await readWorkspaceImageDataUrl(root, 'missing.png')).toMatchObject({ found: false, error: 'File not found' })
    expect(await readWorkspaceImageDataUrl(root, 'notes.txt')).toMatchObject({ found: false, error: 'Unsupported image extension' })
    expect(await readWorkspaceImageDataUrl(root, 'huge.png')).toMatchObject({ found: false })
    expect(await readWorkspaceImageDataUrl(root, '../escape.png')).toMatchObject({ found: false })
  })

  it('serves what the bundled optimizer prepared and the original bytes otherwise', async () => {
    const root = await workspace()
    const assets = await bundledAssets()
    await writeFile(join(root, 'cover.png'), CONVERTIBLE_PNG)
    await writeFile(join(root, 'icon.png'), TINY_PNG)
    await primeWebp(join(root, 'cover.png'), { quality: 85 })

    const compressed = await readWorkspaceImageDataUrl(root, 'cover.png', { assets })
    expect(compressed).toMatchObject({ found: true, mime: 'image/webp' })
    expect(compressed.dataUrl).toBe(
      `data:image/webp;base64,${Buffer.from('webp-bytes').toString('base64')}`,
    )

    // An image the optimizer does not convert is served as the original file.
    const original = await readWorkspaceImageDataUrl(root, 'icon.png', { assets })
    expect(original).toMatchObject({ found: true, mime: 'image/png' })
    expect(original.dataUrl).toBe(`data:image/png;base64,${TINY_PNG.toString('base64')}`)
  })

  it('reports a thrown value that is not an Error as its string form', async () => {
    const root = await workspace()
    await writeFile(join(root, 'cover.png'), TINY_PNG)
    fsControl.failing.set(`realpath:${root}`, 'link farm unavailable')
    expect(await readWorkspaceImageDataUrl(root, 'cover.png')).toMatchObject({
      found: false,
      error: 'link farm unavailable',
    })
  })
})

describe('HTML inlining', () => {
  /** Every asset shape the inliner has to understand, one row per case. */
  const cases: Array<{
    name: string
    head?: string
    body?: string
    expect: (html: string) => void
    files?: Record<string, string | Buffer>
    dirs?: string[]
    symlinks?: Record<string, string>
    /** Deck-relative images the optimizer's disk cache already holds. */
    cached?: Array<{ path: string; quality: number; maxWidth?: number }>
    /** Calls that fail mid-build, keyed by deck-relative path. */
    failing?: Array<{ call: 'stat' | 'readFile' | 'realpath'; path: string; thrown?: unknown }>
    /** Run with a bundled-asset layout, so the WebP batch has a source directory. */
    assets?: boolean
    slideCount?: number
  }> = [
    // Stylesheets
    {
      name: 'local stylesheet',
      head: '<link rel="stylesheet" href="../assets/deck.css">',
      body: '<div class="slide">a</div>',
      files: { 'assets/deck.css': '.slide { color: #111; }' },
      expect: (html) => {
        // The sheet is inlined into a style element; the original link element is gone.
        expect(html).toContain('.slide { color: #111; }')
        expect(html).not.toContain('<link rel="stylesheet"')
        expect(html).toContain('<style data-inlined-href="../assets/deck.css">')
      },
    },
    {
      name: 'a stylesheet that is not a CSS file stays a link',
      head: '<link rel="stylesheet" href="../assets/notes.txt">',
      body: '<div class="slide">a</div>',
      files: { 'assets/notes.txt': 'not css' },
      expect: (html) => {
        expect(html).toContain('<link rel="stylesheet" href="../assets/notes.txt">')
      },
    },
    {
      name: 'a stylesheet that is missing stays a link',
      head: '<link rel="stylesheet" href="../assets/gone.css">',
      body: '<div class="slide">a</div>',
      expect: (html) => {
        expect(html).toContain('../assets/gone.css')
      },
    },
    {
      name: 'a stylesheet path that is a directory stays a link',
      head: '<link rel="stylesheet" href="../assets/sheet.css">',
      body: '<div class="slide">a</div>',
      dirs: ['assets/sheet.css'],
      expect: (html) => {
        expect(html).toContain('../assets/sheet.css')
      },
    },
    {
      name: 'a stylesheet that disappears before it can be measured stays a link',
      head: '<link rel="stylesheet" href="../assets/sheet.css">',
      body: '<div class="slide">a</div>',
      files: { 'assets/sheet.css': '.slide { color: #111; }' },
      failing: [{ call: 'stat', path: 'assets/sheet.css' }],
      expect: (html) => {
        expect(html).toContain('../assets/sheet.css')
      },
    },
    {
      name: 'a stylesheet that cannot be read stays a link',
      head: '<link rel="stylesheet" href="../assets/sheet.css">',
      body: '<div class="slide">a</div>',
      files: { 'assets/sheet.css': '.slide { color: #111; }' },
      failing: [{ call: 'readFile', path: 'assets/sheet.css' }],
      expect: (html) => {
        expect(html).toContain('../assets/sheet.css')
      },
    },
    {
      name: 'inline style element',
      head: '<style>.own { color: red; }</style>',
      body: '<div class="slide">a</div>',
      expect: (html) => {
        expect(html).toContain('.own { color: red; }')
      },
    },

    // Local images
    {
      name: 'local image',
      body: '<img class="slide" src="../assets/reference/s1.png">',
      files: { 'assets/reference/s1.png': 'png' },
      expect: (html) => {
        expect(html).toContain('data:image/png;base64,')
      },
    },
    {
      name: 'missing local asset is left alone',
      body: '<img class="slide" src="../assets/gone.png">',
      expect: (html) => {
        expect(html).toContain('../assets/gone.png')
      },
    },
    {
      name: 'an image that disappears before it can be measured is left as written',
      body: '<img class="slide" src="../assets/gone.png">',
      files: { 'assets/gone.png': 'png' },
      failing: [{ call: 'stat', path: 'assets/gone.png' }],
      expect: (html) => {
        expect(html).toContain('../assets/gone.png')
      },
    },
    {
      name: 'an image whose real path cannot be resolved is left as written',
      body: '<img class="slide" src="../assets/odd.png">',
      files: { 'assets/odd.png': 'png' },
      failing: [{ call: 'realpath', path: 'assets/odd.png' }],
      expect: (html) => {
        expect(html).toContain('../assets/odd.png')
      },
    },
    {
      name: 'an image linked out of the deck is left as written',
      body: '<img class="slide" src="../assets/leak.png">',
      files: { '../outside/leak.png': 'png' },
      symlinks: { 'assets/leak.png': '../../outside/leak.png' },
      expect: (html) => {
        expect(html).toContain('../assets/leak.png')
      },
    },
    {
      name: 'an oversized image is left as a reference',
      body: '<img class="slide" src="../assets/huge.png">',
      files: { 'assets/huge.png': OVERSIZED_PNG },
      expect: (html) => {
        expect(html).toContain('../assets/huge.png')
      },
    },
    {
      name: 'an image path that is a directory is left as written',
      body: '<img class="slide" src="../assets/folder.png">',
      dirs: ['assets/folder.png'],
      expect: (html) => {
        expect(html).toContain('../assets/folder.png')
      },
    },
    {
      name: 'srcset and data URLs pass through untouched',
      body: '<img class="slide" srcset="../assets/a.png 1x" src="data:image/png;base64,AAA">',
      expect: (html) => {
        expect(html).toContain('srcset="../assets/a.png 1x"')
        expect(html).toContain('data:image/png;base64,AAA')
      },
    },
    {
      name: 'video poster and svg xlink:href are inlined',
      body: '<video class="slide" poster="../assets/poster.png"></video><svg><image xlink:href="../assets/s1.png"/></svg>',
      files: { 'assets/poster.png': 'png', 'assets/s1.png': 'png' },
      expect: (html) => {
        expect(html).toContain('poster="data:image/png;base64,')
        expect(html).toContain('xlink:href="data:image/png;base64,')
      },
    },
    {
      name: 'non-image references stay as written',
      body: '<iframe class="slide" src="../assets/frame.html"></iframe>',
      files: { 'assets/frame.html': '<p>x</p>' },
      expect: (html) => {
        expect(html).toContain('../assets/frame.html')
      },
    },
    {
      name: 'absolute and external references stay as written',
      head: '<link rel="stylesheet" href="https://cdn.test/deck.css">',
      body: '<img class="slide" src="https://cdn.test/a.png"><a class="slide" href="#top">x</a>',
      expect: (html) => {
        expect(html).toContain('https://cdn.test/deck.css')
        expect(html).toContain('https://cdn.test/a.png')
        expect(html).toContain('href="#top"')
      },
    },

    // CSS url() forms
    {
      name: 'CSS url() references are inlined too',
      head: '<style>.bg { background: url("../assets/reference/s1.png"); }</style>',
      body: '<div class="slide">a</div>',
      files: { 'assets/reference/s1.png': 'png' },
      expect: (html) => {
        expect(html).toContain('data:image/png;base64,')
      },
    },
    {
      name: 'CSS url() with single quotes and without quotes is inlined',
      head: '<style>.a { background: url(\'../assets/s1.png\'); } .b { background: url(../assets/s1.png); }</style>',
      body: '<div class="slide">a</div>',
      files: { 'assets/s1.png': 'png' },
      expect: (html) => {
        expect(html).toContain("url('data:image/png;base64,")
        expect(html).toContain('url("data:image/png;base64,')
      },
    },
    {
      name: 'CSS url() pointing at a non-image or outside the deck is left alone',
      head: '<style>.a { background: url("../assets/font.woff2"); } .b { background: url("../../outside.png"); }</style>',
      body: '<div class="slide">a</div>',
      files: { 'assets/font.woff2': 'font' },
      expect: (html) => {
        expect(html).toContain('../assets/font.woff2')
        expect(html).toContain('../../outside.png')
      },
    },
    {
      name: 'CSS url() values that name no deck file are left alone',
      head: '<style>.a { background: url("?v=1"); } .b { background: url("a\0b.png"); } .c { background: url(//cdn.test/a.png); }</style>',
      body: '<div class="slide">a</div>',
      expect: (html) => {
        expect(html).toContain('url("?v=1")')
        expect(html).toContain('url("a\0b.png")')
        expect(html).toContain('url(//cdn.test/a.png)')
      },
    },

    // Bundled-asset path: the WebP batch and its cache
    {
      name: 'a CSS background converts to the prepared WebP',
      head: '<style>.bg { background: url("../assets/bg.png"); }</style>',
      body: '<div class="slide">a</div>',
      files: { 'assets/bg.png': CONVERTIBLE_PNG },
      cached: [{ path: 'assets/bg.png', quality: 86 }],
      assets: true,
      expect: (html) => {
        expect(html).toContain('url("data:image/webp;base64,')
        expect(html).not.toContain('../assets/bg.png')
      },
    },
    {
      name: 'an image attribute converts to the prepared WebP',
      body: '<img class="slide" src="../assets/panel.png">',
      files: { 'assets/panel.png': CONVERTIBLE_PNG },
      cached: [{ path: 'assets/panel.png', quality: 86 }],
      assets: true,
      expect: (html) => {
        expect(html).toContain('src="data:image/webp;base64,')
        expect(html).not.toContain('../assets/panel.png')
      },
    },
    {
      name: 'an image used twice is prepared once',
      body: '<img class="slide" src="../assets/dup.png"><img src="../assets/dup.png">',
      files: { 'assets/dup.png': CONVERTIBLE_PNG },
      cached: [{ path: 'assets/dup.png', quality: 86 }],
      assets: true,
      expect: (html) => {
        expect(html.match(/data:image\/webp;base64,/gu)).toHaveLength(2)
        expect(html).not.toContain('../assets/dup.png')
      },
    },
    {
      name: 'an image without a prepared WebP keeps its original bytes',
      head: '<style>.a { background: url("../assets/big.png"); } .b { background: url("../assets/small.png"); }</style>',
      body: '<div class="slide">a</div>',
      files: { 'assets/big.png': CONVERTIBLE_PNG, 'assets/small.png': TINY_PNG },
      cached: [{ path: 'assets/big.png', quality: 86 }],
      assets: true,
      expect: (html) => {
        expect(html).toContain('url("data:image/webp;base64,')
        expect(html).toContain('url("data:image/png;base64,')
      },
    },
    {
      name: 'a deck whose images are all below the conversion floor keeps them as they are',
      head: '<style>.a { background: url("../assets/small.png"); }</style>',
      body: '<div class="slide">a</div>',
      files: { 'assets/small.png': TINY_PNG },
      assets: true,
      expect: (html) => {
        expect(html).toContain('url("data:image/png;base64,')
        expect(html.match(/data:image\/webp/gu)).toBeNull()
      },
    },
    {
      name: 'an image that disappears before the batch is left as written',
      body: '<img class="slide" src="../assets/gone.png">',
      files: { 'assets/gone.png': CONVERTIBLE_PNG },
      failing: [{ call: 'stat', path: 'assets/gone.png' }],
      assets: true,
      expect: (html) => {
        expect(html).toContain('../assets/gone.png')
      },
    },
    {
      name: 'a CSS image that disappears before the batch is left as written',
      head: '<style>.a { background: url("../assets/gone.png"); }</style>',
      body: '<div class="slide">a</div>',
      files: { 'assets/gone.png': CONVERTIBLE_PNG },
      failing: [{ call: 'stat', path: 'assets/gone.png' }],
      assets: true,
      expect: (html) => {
        expect(html).toContain('../assets/gone.png')
      },
    },
    {
      name: 'references the optimizer cannot convert stay as written',
      head:
        '<style>.a { background: url("../assets/font.woff2"); }'
        + ' .b { background: url("../assets/huge.png"); }'
        + ' .c { background: url("../assets/folder.png"); }'
        + ' .d { background: url("../assets/missing.png"); }'
        + ' .e { background: url("../assets/font.woff2"); }</style>',
      body: '<div class="slide"><img src="https://cdn.test/remote.png"></div>',
      files: { 'assets/font.woff2': 'font', 'assets/huge.png': OVERSIZED_PNG },
      dirs: ['assets/folder.png'],
      assets: true,
      expect: (html) => {
        expect(html).toContain('../assets/font.woff2')
        expect(html).toContain('../assets/huge.png')
        expect(html).toContain('../assets/folder.png')
        expect(html).toContain('../assets/missing.png')
        expect(html).toContain('https://cdn.test/remote.png')
      },
    },

    // Slide counting
    {
      name: 'an HTML without slide elements counts zero slides',
      body: '<div>no slides here</div>',
      slideCount: 0,
      expect: (html) => {
        expect(html).toContain('no slides here')
      },
    },
  ]

  it('inlines each documented asset shape', async () => {
    for (const item of cases) {
      const { root, deckDir } = await makeDeck(
        { files: item.files, dirs: item.dirs, symlinks: item.symlinks },
        { head: item.head, body: item.body },
      )
      const realDeck = await realpath(deckDir)
      for (const cache of item.cached ?? []) {
        await primeWebp(join(deckDir, cache.path), cache)
      }
      for (const fault of item.failing ?? []) {
        fsControl.failing.set(
          `${fault.call}:${join(realDeck, fault.path)}`,
          fault.thrown ?? Object.assign(new Error(`injected ${fault.call} failure`), { code: 'EACCES' }),
        )
      }
      const options = item.assets === true ? { assets: await bundledAssets() } : undefined
      const preview = await readDeckHtmlPreview(root, 'deck', options)
      expect(preview.found, item.name).toBe(true)
      if (item.slideCount !== undefined) expect(preview.slideCount, item.name).toBe(item.slideCount)
      item.expect(preview.html)
      fsControl.failing.clear()
    }
  })

  it('strips navigation scripts for the preview and keeps them for the offline build', async () => {
    const { root } = await makeDeck({}, {
      head: '<script src="nav.js"></script>',
      body: '<div class="slide">a</div><script>next()</script>',
    })
    const preview = await readDeckHtmlPreview(root, 'deck')
    expect(preview.html).not.toContain('nav.js')
    expect(preview.html).not.toContain('next()')

    const offline = await readStandaloneDeckHtml(root, 'deck')
    expect(offline.html).toContain('nav.js')
    expect(offline.html).toContain('next()')
  })

  it('reports a deck without an assembled index', async () => {
    const root = await workspace()
    await mkdir(join(root, 'deck'), { recursive: true })
    const missing = await readDeckHtmlPreview(root, 'deck')
    expect(missing.found).toBe(false)
    expect(missing.error).toContain('web/index.html')
  })

  it('reads the workspace root as a deck when given an empty path', async () => {
    const root = await workspace()
    await mkdir(join(root, 'web'), { recursive: true })
    await writeFile(join(root, 'web', 'index.html'), '<html><body><div class="slide">a</div></body></html>', 'utf8')
    const preview = await readDeckHtmlPreview(root, '   ')
    expect(preview.found).toBe(true)
    expect(preview.slideCount).toBe(1)
    expect(preview.htmlRelPath.endsWith('web/index.html')).toBe(true)
  })

  it('refuses a deck path that leaves the workspace', async () => {
    const root = await workspace()
    await expect(readDeckHtmlPreview(root, '../outside')).rejects.toThrow(/escapes workspace/u)
  })
})

describe('inlined preview cache', () => {
  const CSS = '.slide { color: #111; }'
  const LINK = '<link rel="stylesheet" href="../assets/deck.css">'

  /** One way a dependency can change between two previews of the same deck. */
  const freshnessCases: Array<{
    name: string
    mutate: (deckDir: string) => Promise<void>
    expect: (html: string) => void
  }> = [
    {
      name: 'a dependency is deleted',
      mutate: async (deckDir) => {
        await rm(join(deckDir, 'assets', 'deck.css'))
      },
      expect: (html) => {
        expect(html).toContain(LINK)
      },
    },
    {
      name: 'a dependency is replaced by a directory',
      mutate: async (deckDir) => {
        await rm(join(deckDir, 'assets', 'deck.css'))
        await mkdir(join(deckDir, 'assets', 'deck.css'))
      },
      expect: (html) => {
        expect(html).toContain(LINK)
      },
    },
    {
      name: 'a dependency keeps its size but changes timestamp and content',
      mutate: async (deckDir) => {
        const css = join(deckDir, 'assets', 'deck.css')
        await writeFile(css, '.slide { color: #222; }', 'utf8')
        await utimes(css, new Date(90_000), new Date(90_000))
      },
      expect: (html) => {
        expect(html).toContain('#222')
        expect(html).not.toContain('#111')
      },
    },
    {
      name: 'a dependency keeps its timestamp but changes size',
      mutate: async (deckDir) => {
        const css = join(deckDir, 'assets', 'deck.css')
        await writeFile(css, '.slide { color: #111111; }', 'utf8')
        await utimes(css, new Date(30_000), new Date(30_000))
      },
      expect: (html) => {
        expect(html).toContain('#111111')
      },
    },
  ]

  it.each(freshnessCases)('rebuilds when $name', async (item) => {
    const { root, deckDir } = await makeDeck(
      { files: { 'assets/deck.css': CSS } },
      { head: LINK, body: '<div class="slide">a</div>' },
    )
    // Pinned timestamps keep the size and timestamp mutations independent of each other.
    await utimes(join(deckDir, 'assets', 'deck.css'), new Date(30_000), new Date(30_000))
    const first = await readDeckHtmlPreview(root, 'deck')
    expect(first.html).toContain(CSS)

    await item.mutate(deckDir)
    const second = await readDeckHtmlPreview(root, 'deck')
    expect(second.html).not.toBe(first.html)
    item.expect(second.html)
  })

  it('answers a repeated preview from the cache without reading the deck again', async () => {
    const { root, deckDir } = await makeDeck(
      { files: { 'assets/deck.css': CSS } },
      { head: LINK, body: '<div class="slide">a</div>' },
    )
    const htmlFile = join(await realpath(deckDir), 'web', 'index.html')

    const first = await readDeckHtmlPreview(root, 'deck')
    const readsAfterFirst = fsControl.reads.filter(path => path === htmlFile).length
    // The cached answer still reports the deck path it was asked for.
    const second = await readDeckHtmlPreview(root, './deck')
    const readsAfterSecond = fsControl.reads.filter(path => path === htmlFile).length

    expect(readsAfterFirst).toBe(1)
    expect(readsAfterSecond).toBe(readsAfterFirst)
    expect(second.html).toBe(first.html)
    expect(second).toMatchObject({ found: true, deckRelPath: './deck', slideCount: 1 })
    expect(second.html).toContain(CSS)
  })

  it('keeps serving decks after older previews are evicted', async () => {
    const root = await workspace()
    for (let index = 0; index < 7; index += 1) {
      await populate(root, {
        files: { [`deck-${index}/web/index.html`]: page({ body: `<div class="slide">${index}</div>` }) },
      })
    }

    const first = await readDeckHtmlPreview(root, 'deck-0')
    for (let index = 1; index < 7; index += 1) await readDeckHtmlPreview(root, `deck-${index}`)
    const reread = await readDeckHtmlPreview(root, 'deck-0')

    expect(reread.html).toBe(first.html)
    expect(reread.html).toContain('<div class="slide">0</div>')
  })
})

describe('deck labels and numbering', () => {
  it('parses both numbering forms and falls back to the file name', async () => {
    const root = await workspace()
    const deckDir = join(root, 'decks', 'labels')
    await mkdir(join(deckDir, 'assets', 'reference'), { recursive: true })
    await writeFile(join(deckDir, 'assets', 'reference', '03_cover.png'), TINY_PNG)
    await writeFile(join(deckDir, 'assets', 'reference', 'slide-4-detail.png'), TINY_PNG)
    await writeFile(join(deckDir, 'assets', 'reference', 'appendix.png'), TINY_PNG)
    await writeFile(join(deckDir, 'assets', 'reference', 'overview.png'), TINY_PNG)
    await mkdir(join(deckDir, 'assets', 'explore'), { recursive: true })
    await writeFile(join(deckDir, 'assets', 'explore', 'option-b.png'), TINY_PNG)

    const [deck] = await scanWorkspaceDecks(root)
    expect(deck?.slides.map(slide => [slide.name, slide.label])).toEqual([
      ['03_cover.png', '第 3 页'],
      ['slide-4-detail.png', '第 4 页'],
      ['appendix.png', 'appendix'],
    ])
    // An overview without a grid suffix still reads as an overview.
    expect(deck?.overview?.label).toBe('总览')
    expect(deck?.exploreSlides[0]?.label).toBe('option-b')
  })

  it('skips auxiliary artwork that is not a page', async () => {
    const root = await workspace()
    const deckDir = join(root, 'decks', 'aux')
    await mkdir(join(deckDir, 'assets', 'reference'), { recursive: true })
    await writeFile(join(deckDir, 'assets', 'reference', 's1.png'), TINY_PNG)
    for (const name of ['style-ref.png', 'brand-mark.png', 'compare.png', 'preview.png', 'bg-plate.png', 'full.png']) {
      await writeFile(join(deckDir, 'assets', 'reference', name), TINY_PNG)
    }
    const [deck] = await scanWorkspaceDecks(root)
    expect(deck?.slides.map(slide => slide.name)).toEqual(['s1.png'])
  })

  it('reports a build that is newer than the HTML as current', async () => {
    const root = await workspace()
    const deckDir = join(root, 'decks', 'fresh')
    await mkdir(join(deckDir, 'web'), { recursive: true })
    await mkdir(join(deckDir, 'dist'), { recursive: true })
    await writeFile(join(deckDir, 'web', 'index.html'), '<html></html>', 'utf8')
    await writeFile(join(deckDir, 'dist', 'deck.pptx'), 'new', 'utf8')
    await utimes(join(deckDir, 'web', 'index.html'), new Date(1_000), new Date(1_000))
    await utimes(join(deckDir, 'dist', 'deck.pptx'), new Date(60_000), new Date(60_000))
    const [deck] = await scanWorkspaceDecks(root)
    expect(deck?.pptxStale).toBe(false)
  })

  it('ignores a dist directory that holds only a locked temporary file', async () => {
    const root = await workspace()
    const deckDir = join(root, 'decks', 'locked')
    await mkdir(join(deckDir, 'web'), { recursive: true })
    await mkdir(join(deckDir, 'dist'), { recursive: true })
    await writeFile(join(deckDir, 'web', 'index.html'), '<html></html>', 'utf8')
    await writeFile(join(deckDir, 'dist', '~$deck.pptx'), 'temp', 'utf8')
    const [deck] = await scanWorkspaceDecks(root)
    expect(deck?.pptxRelPath).toBeNull()
  })

  it('stops at a directory cycle instead of following it forever', async () => {
    // A deck directory ends the walk before it can descend into a link back to the workspace.
    const root = await workspace()
    const deckDir = join(root, 'decks', 'cycle')
    await mkdir(join(deckDir, 'web'), { recursive: true })
    await writeFile(join(deckDir, 'web', 'index.html'), '<html></html>', 'utf8')
    await symlink(await realpath(root), join(await realpath(deckDir), 'loop'))
    expect((await scanWorkspaceDecks(root)).map(deck => deck.name)).toEqual(['cycle'])

    // Below a directory that is not a deck, the scan depth bounds the same cycle.
    const plainRoot = await realpath(await workspace())
    await mkdir(join(plainRoot, 'plain'), { recursive: true })
    await symlink(plainRoot, join(plainRoot, 'plain', 'loop'))
    expect(await scanWorkspaceDecks(plainRoot)).toEqual([])
  })
})

describe('confined deck assets', () => {
  it('refuses a symlink loop instead of walking it forever', async () => {
    const root = await realpath(await workspace())
    await symlink(join(root, 'b'), join(root, 'a'))
    await symlink(join(root, 'a'), join(root, 'b'))
    await expect(resolveConfinedWorkspacePath(root, 'a')).rejects.toThrow(/Symlink loop or excessive indirection/u)
  })

  it('refuses a relative path that would read outside the deck for images', async () => {
    const root = await workspace()
    expect(await readWorkspaceImageDataUrl(root, '/etc/passwd')).toMatchObject({ found: false })
    expect(await readWorkspaceImageDataUrl(root, 'a\0b')).toMatchObject({ found: false })
  })
})
