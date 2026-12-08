import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ResolvedPluginAssets } from '../src/host/assets.ts'

/**
 * Stand-in for every interpreter call: the dependency probe, the quick version check, and the
 * deck-shell / HTML-to-PPTX compilers all go through `execFile`.
 */
const child = vi.hoisted(() => {
  const plan = {
    calls: [] as Array<{ bin: string; args: string[]; cwd: string | undefined }>,
    /** Scripted answer for a compiler run (the second element ends in `.py`). */
    compile: undefined as { stdout: string; stderr: string } | Error | undefined,
    /** Version reported by the dependency probe. */
    probe: JSON.stringify({
      version: '3.12.4',
      major: 3,
      minor: 12,
      micro: 4,
      pillow: true,
      pptx: true,
      playwright: true,
      chromiumPath: '/usr/bin/chromium',
      browserPath: '/usr/bin/chromium',
    }),
  }
  const execFile = (
    bin: string,
    args: readonly string[],
    options: { cwd?: string },
    callback: (error: Error | null, stdout?: string, stderr?: string) => void,
  ): void => {
    plan.calls.push({ bin, args: [...args], cwd: options.cwd })
    const script = args[0] ?? ''
    if (script.endsWith('.py') && args[1] !== '-c') {
      const answer = plan.compile
      if (answer === undefined) callback(null, '{"ok":true}\n', '')
      else if (answer instanceof Error) callback(answer)
      else callback(null, answer.stdout, answer.stderr)
      return
    }
    // A `-c` call is the interpreter probe: report the version payload.
    callback(null, `${plan.probe}\n`, '')
  }
  Object.defineProperty(execFile, Symbol.for('nodejs.util.promisify.custom'), {
    value: (bin: string, args: readonly string[], options: { cwd?: string }) =>
      new Promise((resolve, reject) => {
        execFile(bin, args, options, (error, stdout, stderr) => {
          if (error !== null) reject(error)
          else resolve({ stdout: stdout ?? '', stderr: stderr ?? '' })
        })
      }),
  })
  return { plan, execFile }
})

/** Fault injection for the filesystem boundary during index rebuilds. */
const fsFault = vi.hoisted(() => ({ mode: undefined as 'readdir' | 'stat' | undefined }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    async readdir(...args: Parameters<typeof actual.readdir>) {
      if (fsFault.mode === 'readdir' && String(args[0]).endsWith('slides')) {
        throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
      }
      return actual.readdir(...args)
    },
    async stat(...args: Parameters<typeof actual.stat>) {
      if (fsFault.mode === 'stat' && String(args[0]).endsWith('index.html')) {
        throw Object.assign(new Error('vanished'), { code: 'ENOENT' })
      }
      return actual.stat(...args)
    },
  }
})

vi.mock('node:child_process', () => ({ execFile: child.execFile }))

const { compileDeckToPptx, maybeRebuildIndexFromSlides } = await import('../src/host/compiler.ts')

const tempDirs: string[] = []

const PROBE = JSON.stringify({
  version: '3.12.4',
  major: 3,
  minor: 12,
  micro: 4,
  pillow: true,
  pptx: true,
  playwright: true,
  chromiumPath: '/usr/bin/chromium',
  browserPath: '/usr/bin/chromium',
})

beforeEach(() => {
  fsFault.mode = undefined
  child.plan.calls.length = 0
  child.plan.compile = undefined
  child.plan.probe = PROBE
})

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true })
  }
})

async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-slide-compiler-'))
  tempDirs.push(dir)
  return dir
}

/** Assets whose scripts directory carries the two compiler scripts the module looks for. */
async function assets(options: { withScripts?: boolean } = {}): Promise<ResolvedPluginAssets> {
  const root = await workspace()
  const scriptsDir = join(root, 'skill', 'scripts')
  await mkdir(scriptsDir, { recursive: true })
  if (options.withScripts !== false) {
    for (const name of ['html_to_pptx.py', 'deck_shell.py']) {
      await writeFile(join(scriptsDir, name), '# script\n', 'utf8')
    }
  }
  return {
    pluginRoot: root,
    skillDir: join(root, 'skill'),
    skillFile: join(root, 'skill', 'SKILL.md'),
    scriptsDir,
    brandDir: join(root, 'assets'),
  }
}

/** A deck with one page fragment, its assembled index, and (optionally) a theme. */
async function deck(
  root: string,
  options: { slides?: number; theme?: boolean; indexMtime?: Date } = {},
): Promise<{ deckAbs: string; slidesDir: string; htmlAbs: string }> {
  const deckAbs = join(root, 'decks', 'demo')
  const slidesDir = join(deckAbs, 'web', 'slides')
  await mkdir(slidesDir, { recursive: true })
  await mkdir(join(deckAbs, 'dist'), { recursive: true })
  const count = options.slides ?? 2
  for (let index = 1; index <= count; index += 1) {
    await writeFile(join(slidesDir, `s${index}.html`), `<section class="slide">${index}</section>`, 'utf8')
  }
  // Files the shell must never treat as a page fragment.
  await writeFile(join(slidesDir, '.DS_Store'), 'x', 'utf8')
  await writeFile(join(slidesDir, 'index.html'), '<html></html>', 'utf8')
  await writeFile(join(slidesDir, 'notes.txt'), 'x', 'utf8')
  if (options.theme === true) await writeFile(join(deckAbs, 'web', 'theme.json'), '{}', 'utf8')
  const htmlAbs = join(deckAbs, 'web', 'index.html')
  await writeFile(htmlAbs, '<html><body></body></html>', 'utf8')
  if (options.indexMtime !== undefined) {
    await utimes(htmlAbs, options.indexMtime, options.indexMtime)
  }
  return { deckAbs, slidesDir, htmlAbs }
}

describe('index rebuild', () => {
  it('refuses a deck that sits outside the workspace it claims', async () => {
    const root = await workspace()
    const outside = await workspace()
    const { deckAbs } = await deck(outside)
    await expect(
      maybeRebuildIndexFromSlides({
        pythonBin: '/fake/python',
        scriptsDir: join(root, 'skill', 'scripts'),
        deckAbs,
        htmlAbs: join(outside, 'decks', 'demo', 'web', 'index.html'),
        workspaceRoot: root,
      }),
    ).rejects.toThrow(/escapes workspace/u)
  })

  it('does nothing when the deck has no fragments or the shell script is absent', async () => {
    const root = await workspace()
    const { deckAbs, htmlAbs } = await deck(root)
    const scriptless = await assets({ withScripts: false })
    await maybeRebuildIndexFromSlides({
      pythonBin: '/fake/python',
      scriptsDir: scriptless.scriptsDir,
      deckAbs,
      htmlAbs,
      workspaceRoot: root,
    })

    const noFragments = join(root, 'decks', 'bare')
    await mkdir(join(noFragments, 'web', 'slides'), { recursive: true })
    const withScripts = await assets()
    await maybeRebuildIndexFromSlides({
      pythonBin: '/fake/python',
      scriptsDir: withScripts.scriptsDir,
      deckAbs: noFragments,
      htmlAbs: join(noFragments, 'web', 'index.html'),
      workspaceRoot: root,
    })
    expect(child.plan.calls.filter(call => call.args[0]?.endsWith('deck_shell.py'))).toEqual([])
  })

  it('skips the rebuild when the assembled index is already newer than every fragment', async () => {
    const root = await workspace()
    const assetsWithScripts = await assets()
    const { deckAbs, htmlAbs } = await deck(root, { indexMtime: new Date(Date.now() + 60_000) })
    await maybeRebuildIndexFromSlides({
      pythonBin: '/fake/python',
      scriptsDir: assetsWithScripts.scriptsDir,
      deckAbs,
      htmlAbs,
      workspaceRoot: root,
    })
    expect(child.plan.calls).toEqual([])
  })

  it('runs the shell over the fragments, passing the theme and the deck as the working directory', async () => {
    const root = await workspace()
    const assetsWithScripts = await assets()
    const { deckAbs, htmlAbs } = await deck(root, { theme: true, indexMtime: new Date(0) })
    const expectedScript = join(assetsWithScripts.scriptsDir, 'deck_shell.py')
    // Resolution runs through the real workspace path, which macOS rewrites under /private.
    const realDeck = await realpath(deckAbs)

    await maybeRebuildIndexFromSlides({
      pythonBin: async () => '/resolved/python',
      scriptsDir: assetsWithScripts.scriptsDir,
      deckAbs,
      htmlAbs,
      workspaceRoot: root,
    })

    const shell = child.plan.calls.find(call => call.args[0]?.endsWith('deck_shell.py'))
    expect(shell?.bin).toBe('/resolved/python')
    expect(shell?.cwd).toBe(deckAbs)
    expect(shell?.args).toEqual([
      expectedScript,
      '--slides-dir',
      join(realDeck, 'web', 'slides'),
      '--out',
      await realpath(htmlAbs),
      '--json',
      '--theme',
      join(realDeck, 'web', 'theme.json'),
    ])
  })

  it('keeps the fragment timestamp when the theme is older than every page', async () => {
    const root = await workspace()
    const assetsWithScripts = await assets()
    const { deckAbs, htmlAbs } = await deck(root, { theme: true, indexMtime: new Date(0) })
    // An old theme file must not count as the newest source, and the rebuild still passes it on.
    await utimes(join(deckAbs, 'web', 'theme.json'), new Date(1_000), new Date(1_000))
    await maybeRebuildIndexFromSlides({
      pythonBin: '/fake/python',
      scriptsDir: assetsWithScripts.scriptsDir,
      deckAbs,
      htmlAbs,
      workspaceRoot: root,
    })
    const shell = child.plan.calls.find(call => call.args[0]?.endsWith('deck_shell.py'))
    expect(shell?.args).toContain('--theme')
  })

  it('stops when no interpreter can be resolved', async () => {
    const root = await workspace()
    const assetsWithScripts = await assets()
    const { deckAbs, htmlAbs } = await deck(root, { indexMtime: new Date(0) })
    await maybeRebuildIndexFromSlides({
      pythonBin: () => Promise.resolve(null),
      scriptsDir: assetsWithScripts.scriptsDir,
      deckAbs,
      htmlAbs,
      workspaceRoot: root,
    })
    expect(child.plan.calls).toEqual([])
  })

  it('accepts an index path reported against the deck itself', async () => {
    const root = await workspace()
    const assetsWithScripts = await assets()
    const { deckAbs, htmlAbs } = await deck(root, { indexMtime: new Date(0) })
    await mkdir(join(root, 'decks'), { recursive: true })
    // Without a workspace root the deck is its own root, which exercises the other html path form.
    await maybeRebuildIndexFromSlides({
      pythonBin: '/fake/python',
      scriptsDir: assetsWithScripts.scriptsDir,
      deckAbs,
      htmlAbs,
    })
    expect(child.plan.calls.some(call => call.args[0]?.endsWith('deck_shell.py'))).toBe(true)
  })
})


it('gives up quietly when the fragment directory or the index cannot be read', async () => {
  const root = await workspace()
  const assetsWithScripts = await assets()
  const { deckAbs, htmlAbs } = await deck(root, { indexMtime: new Date(0) })

  fsFault.mode = 'readdir'
  await expect(
    maybeRebuildIndexFromSlides({
      pythonBin: '/fake/python',
      scriptsDir: assetsWithScripts.scriptsDir,
      deckAbs,
      htmlAbs,
      workspaceRoot: root,
    }),
  ).resolves.toBeUndefined()

  // An index that disappeared between the existence check and the stat read counts as absent,
  // so the rebuild still runs.
  fsFault.mode = 'stat'
  await expect(
    maybeRebuildIndexFromSlides({
      pythonBin: '/fake/python',
      scriptsDir: assetsWithScripts.scriptsDir,
      deckAbs,
      htmlAbs,
      workspaceRoot: root,
    }),
  ).resolves.toBeUndefined()
  expect(child.plan.calls.some(call => call.args[0]?.endsWith('deck_shell.py'))).toBe(true)
})

describe('PPTX compilation', () => {
  const baseOptions = (root: string, assetsValue: ResolvedPluginAssets) => ({
    assets: assetsValue,
    workspaceRoot: root,
    deckRelPath: 'decks/demo',
    pythonPath: '/fake/python',
  })

  it('reports a missing compiler script without spawning anything', async () => {
    const root = await workspace()
    await deck(root)
    const result = await compileDeckToPptx(baseOptions(root, await assets({ withScripts: false })))
    expect(result).toMatchObject({ ok: false })
    expect(result.error).toContain('Missing compiler script')
    expect(child.plan.calls).toEqual([])
  })

  it('reports a missing interpreter before running the compiler', async () => {
    const root = await workspace()
    await deck(root)
    child.plan.probe = 'missing deps'
    const result = await compileDeckToPptx({
      ...baseOptions(root, await assets()),
      pythonPath: '/missing/python',
    })
    expect(result).toMatchObject({ ok: false })
    expect(result.error).toContain('Python 3.10+ runtime not found')
  })

  it('compiles a deck and reports the artifact it wrote', async () => {
    const root = await workspace()
    const assetsWithScripts = await assets()
    const { deckAbs } = await deck(root)
    child.plan.compile = { stdout: 'compiled 2 slides\n', stderr: '' }
    const result = await compileDeckToPptx(baseOptions(root, assetsWithScripts))

    expect(result).toMatchObject({
      ok: true,
      deckRelPath: 'decks/demo',
      pptxRelPath: 'decks/demo/dist/deck.pptx',
      stdout: 'compiled 2 slides\n',
      stderr: '',
    })
    const realDeck = await realpath(deckAbs)
    const compileCall = child.plan.calls.find(call => call.args[0]?.endsWith('html_to_pptx.py'))
    expect(compileCall?.cwd).toBe(realDeck)
    expect(compileCall?.args).toEqual([
      join(assetsWithScripts.scriptsDir, 'html_to_pptx.py'),
      '--html',
      join(realDeck, 'web', 'index.html'),
      '--out',
      join(realDeck, 'dist', 'deck.pptx'),
      '--audit',
    ])
  })

  it('honours an explicit output path and a workspace-rooted deck', async () => {
    const root = await workspace()
    await mkdir(join(root, 'web', 'slides'), { recursive: true })
    await writeFile(join(root, 'web', 'slides', 's1.html'), '<section class="slide"></section>', 'utf8')
    await writeFile(join(root, 'web', 'index.html'), '<html></html>', 'utf8')
    child.plan.compile = { stdout: '', stderr: '' }
    const result = await compileDeckToPptx({
      ...baseOptions(root, await assets()),
      deckRelPath: '  ',
      outRelPath: '  build/talk.pptx  ',
    })
    expect(result).toMatchObject({ ok: true, pptxRelPath: 'build/talk.pptx' })
  })

  it('reports a compiler that failed, keeping its output', async () => {
    const root = await workspace()
    await deck(root)
    const failure = Object.assign(new Error('exit 1'), {
      stdout: 'x'.repeat(5000),
      stderr: 'ppt: broken table',
    })
    child.plan.compile = failure
    const result = await compileDeckToPptx(baseOptions(root, await assets()))
    expect(result.ok).toBe(false)
    expect(result.stderr).toBe('ppt: broken table')
    // A long log keeps only its tail, marked as truncated.
    expect(result.stdout.startsWith('…(truncated)\n')).toBe(true)
    expect(result.stdout.length).toBeLessThan(5000)
  })


  it('reports a compiler failure that carried no output at all', async () => {
    const root = await workspace()
    await deck(root)
    child.plan.compile = new Error('spawn ENOENT')
    const result = await compileDeckToPptx(baseOptions(root, await assets()))
    expect(result).toMatchObject({ ok: false, stdout: '', stderr: '' })
  })

  it('reports an index build that failed with no output as a compile failure', async () => {
    const root = await workspace()
    await deck(root, { indexMtime: new Date(0) })
    child.plan.compile = new Error('deck_shell crashed')
    const result = await compileDeckToPptx(baseOptions(root, await assets()))
    expect(result.ok).toBe(false)
    expect(result.stdout).toBe('')
    expect(result.stderr).toBe('')
    expect(result.error).toContain('Failed to rebuild web/index.html')
  })

  it('reports an index build that failed as a compile failure', async () => {
    const root = await workspace()
    const { deckAbs } = await deck(root, { indexMtime: new Date(0) })
    child.plan.compile = Object.assign(new Error('shell failed'), { stderr: 'deck_shell: bad json' })
    const result = await compileDeckToPptx(baseOptions(root, await assets()))
    expect(result.ok).toBe(false)
    expect(result.stderr).toContain('deck_shell: bad json')
    expect(deckAbs).toContain('decks/demo')
  })

  it('reports a deck without an assembled index', async () => {
    const root = await workspace()
    const { deckAbs } = await deck(root)
    await rm(join(deckAbs, 'web', 'index.html'))
    const result = await compileDeckToPptx(baseOptions(root, await assets()))
    expect(result.ok).toBe(false)
    expect(result.error).toContain('web/index.html')
    expect(child.plan.calls.some(call => call.args[0]?.endsWith('html_to_pptx.py'))).toBe(false)
  })

  it('refuses an output path outside the workspace', async () => {
    const root = await workspace()
    await deck(root)
    await expect(
      compileDeckToPptx({ ...baseOptions(root, await assets()), outRelPath: '../escape.pptx' }),
    ).rejects.toThrow(/escapes workspace/u)
  })
})
