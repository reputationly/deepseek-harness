import { mkdir, mkdtemp, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  assertAbsoluteWorkspace,
  readDeckHtmlPreview,
  readStandaloneDeckHtml,
  readWorkspaceImageDataUrl,
  resolveConfinedWorkspacePath,
  scanWorkspaceDecks,
} from '../src/host/decks.ts'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
  'base64',
)

const tempDirs: string[] = []

afterEach(async () => {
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
})

describe('HTML inlining', () => {
  /** Every asset shape the inliner has to understand, one row per case. */
  const cases: Array<{
    name: string
    head: string
    body: string
    expect: (html: string) => void
    files?: Record<string, string>
  }> = [
    {
      name: 'local stylesheet',
      head: '<link rel="stylesheet" href="../assets/deck.css">',
      body: '<div class="slide">a</div>',
      files: { 'assets/deck.css': '.slide { color: #111; }' },
      expect: (html) => {
        // The sheet is inlined into a style element; the original link element is gone.
        expect(html).toContain('.slide { color: #111; }')
        expect(html).not.toContain('<link rel="stylesheet"')
      },
    },
    {
      name: 'inline style element',
      head: '<style>.own { color: red; }</style>',
      body: '<div class="slide">a</div>',
      expect: (html) =>{  expect(html).toContain('.own { color: red; }') },
    },
    {
      name: 'local image',
      head: '',
      body: '<img class="slide" src="../assets/reference/s1.png">',
      files: { 'assets/reference/s1.png': 'png' },
      expect: (html) =>{  expect(html).toContain('data:image/png;base64,') },
    },
    {
      name: 'absolute and external references stay as written',
      head: '<link rel="stylesheet" href="https://cdn.test/deck.css">',
      body: '<img class="slide" src="https://cdn.test/a.png"><a class="slide" href="#top">x</a>',
      expect: (html) => {
        expect(html).toContain('https://cdn.test/deck.css')
        expect(html).toContain('https://cdn.test/a.png')
      },
    },
    {
      name: 'missing local asset is left alone',
      head: '',
      body: '<img class="slide" src="../assets/gone.png">',
      expect: (html) =>{  expect(html).toContain('../assets/gone.png') },
    },
    {
      name: 'CSS url() references are inlined too',
      head: '<style>.bg { background: url("../assets/reference/s1.png"); }</style>',
      body: '<div class="slide">a</div>',
      files: { 'assets/reference/s1.png': 'png' },
      expect: (html) =>{  expect(html).toContain('data:image/png;base64,') },
    },
  ]

  it('inlines each documented asset shape', async () => {
    for (const item of cases) {
      const root = await workspace()
      const deckDir = join(root, 'deck')
      await mkdir(join(deckDir, 'web'), { recursive: true })
      for (const [path, contents] of Object.entries(item.files ?? {})) {
        await mkdir(join(deckDir, path.split('/').slice(0, -1).join('/')), { recursive: true })
        await writeFile(join(deckDir, path), contents, 'utf8')
      }
      await writeFile(
        join(deckDir, 'web', 'index.html'),
        `<html><head>${item.head}</head><body>${item.body}</body></html>`,
        'utf8',
      )
      const preview = await readDeckHtmlPreview(root, 'deck')
      expect(preview.found, item.name).toBe(true)
      item.expect(preview.html)
    }
  })

  it('strips navigation scripts for the preview and keeps them for the offline build', async () => {
    const root = await workspace()
    const deckDir = join(root, 'deck')
    await mkdir(join(deckDir, 'web'), { recursive: true })
    await writeFile(
      join(deckDir, 'web', 'index.html'),
      '<html><head><script src="nav.js"></script></head><body><div class="slide">a</div><script>next()</script></body></html>',
      'utf8',
    )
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
