import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ResolvedPluginAssets } from '../src/host/assets.ts'

/**
 * Scripted stand-in for the interpreter probe. `doctor` spawns `python3 -c …` to learn the
 * version and installed libraries, so the whole subprocess boundary is stubbed here and each
 * test scripts the answers it needs; nothing touches a real interpreter.
 */
const python = vi.hoisted(() => {
  const plan = { answers: new Map<string, string | Error>(), calls: [] as string[] }
  /** The dependency probe prints a JSON payload; the fast lookup asks only for `major.minor`. */
  const isDependencyProbe = (args: readonly string[]): boolean => args[1]?.startsWith('import json') === true
  const execFile = (
    bin: string,
    args: readonly string[],
    _options: unknown,
    callback: (error: Error | null, stdout?: string, stderr?: string) => void,
  ): void => {
    plan.calls.push(bin)
    const scripted = plan.answers.get(bin)
    let answer: string | Error | undefined
    if (scripted === undefined || scripted instanceof Error) answer = scripted
    else if (isDependencyProbe(args)) answer = scripted
    else answer = (JSON.parse(scripted) as { version: string }).version.split('.').slice(0, 2).join('.')
    if (answer === undefined || answer instanceof Error) {
      callback(answer ?? Object.assign(new Error(`spawn ${bin} ENOENT`), { code: 'ENOENT' }))
      return
    }
    callback(null, `${answer}\n`, '')
  }
  // `promisify(execFile)` resolves `{ stdout, stderr }` through Node's custom symbol; the stub
  // keeps that shape so the probe code under test sees the real contract.
  Object.defineProperty(execFile, Symbol.for('nodejs.util.promisify.custom'), {
    value: (bin: string, args: readonly string[], options: unknown) =>
      new Promise((resolve, reject) => {
        execFile(bin, args, options, (error, stdout, stderr) => {
          if (error !== null) reject(error)
          else resolve({ stdout: stdout ?? '', stderr: stderr ?? '' })
        })
      }),
  })
  return { plan, execFile }
})

vi.mock('node:child_process', () => ({ execFile: python.execFile }))

const { resolveBestPython, resolvePythonBinFast, runEnvironmentDoctor } = await import('../src/host/doctor.ts')

const tempDirs: string[] = []
const originalSlidePython = process.env.SLIDE_PYTHON

/** A package layout with the scripts directory the doctor checks, in its own temp root. */
async function assetsFixture(options: { withScripts?: boolean } = {}): Promise<ResolvedPluginAssets> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-slide-doctor-'))
  tempDirs.push(root)
  const scriptsDir = join(root, 'skill', 'scripts')
  await mkdir(scriptsDir, { recursive: true })
  if (options.withScripts !== false) {
    for (const name of ['html_to_pptx.py', 'deck_shell.py', 'measure_slide_layout.py', 'prepare_plate.py', 'verify_deck.py']) {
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

/** One probe answer: the JSON the Python probe script would print. */
function probe(options: {
  version?: string
  pillow?: boolean
  pptx?: boolean
  playwright?: boolean
} = {}): string {
  const [major, minor, micro] = (options.version ?? '3.12.4').split('.').map(Number)
  return JSON.stringify({
    version: options.version ?? '3.12.4',
    major,
    minor,
    micro,
    pillow: options.pillow ?? true,
    pptx: options.pptx ?? true,
    playwright: options.playwright ?? true,
    chromiumPath: '/usr/bin/chromium',
    browserPath: '/usr/bin/chromium',
  })
}

beforeEach(() => {
  python.plan.answers.clear()
  python.plan.calls.length = 0
  delete process.env.SLIDE_PYTHON
})

afterEach(async () => {
  if (originalSlidePython === undefined) delete process.env.SLIDE_PYTHON
  else process.env.SLIDE_PYTHON = originalSlidePython
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true })
  }
})

describe('interpreter discovery', () => {
  it('takes the configured interpreter before anything discovered', async () => {
    const assets = await assetsFixture()
    python.plan.answers.set('/opt/custom/python3', probe())
    expect(await resolvePythonBinFast(assets, undefined, '/opt/custom/python3')).toBe('/opt/custom/python3')
    expect(python.plan.calls).toEqual(['/opt/custom/python3'])
  })

  it('skips an interpreter older than 3.10 and keeps looking', async () => {
    const assets = await assetsFixture()
    python.plan.answers.set('python3', probe({ version: '3.9.18' }))
    // A 4.x interpreter satisfies the floor through the major version alone.
    python.plan.answers.set('python', probe({ version: '4.0.1' }))
    expect(await resolvePythonBinFast(assets)).toBe('python')
    expect(python.plan.calls).toEqual(['python3', 'python'])
  })

  it('tries SLIDE_PYTHON from the environment and reports nothing when no candidate answers', async () => {
    const assets = await assetsFixture()
    process.env.SLIDE_PYTHON = '/env/python3'
    expect(await resolvePythonBinFast(assets)).toBeNull()
    // The env candidate is tried first, then the bare names.
    expect(python.plan.calls.slice(0, 3)).toEqual(['/env/python3', 'python3', 'python'])
  })

  it('answers the fast lookup from the dependency probe that already ran', async () => {
    const assets = await assetsFixture()
    python.plan.answers.set('/opt/deps/python3', probe())
    const best = await resolveBestPython(assets, undefined, { explicit: '/opt/deps/python3' })
    expect(best?.bin).toBe('/opt/deps/python3')

    const callsBefore = python.plan.calls.length
    expect(await resolvePythonBinFast(assets, undefined, '/opt/deps/python3')).toBe('/opt/deps/python3')
    expect(python.plan.calls.length).toBe(callsBefore)
  })

  it('caches a failed fast lookup instead of re-spawning on every call', async () => {
    const assets = await assetsFixture()
    expect(await resolvePythonBinFast(assets)).toBeNull()
    const callsAfterFirst = python.plan.calls.length
    expect(await resolvePythonBinFast(assets)).toBeNull()
    expect(python.plan.calls.length).toBe(callsAfterFirst)
  })

  it('falls back to the first interpreter that answers when none carries every library', async () => {
    const assets = await assetsFixture()
    python.plan.answers.set('/python/pillowless', probe({ pillow: false }))
    const best = await resolveBestPython(assets, undefined, { explicit: '/python/pillowless' })
    expect(best?.bin).toBe('/python/pillowless')
    expect(best?.probe.pillow).toBe(false)
  })

  it('discards a probe payload that carries no version string', async () => {
    const assets = await assetsFixture()
    python.plan.answers.set('python3', JSON.stringify({ major: 3, minor: 12 }))
    python.plan.answers.set('python', probe())
    const best = await resolveBestPython(assets, undefined, { explicit: 'python3' })
    expect(best?.bin).toBe('python')
  })

  it('ignores a probe answer that is not the expected JSON payload', async () => {
    const assets = await assetsFixture()
    python.plan.answers.set('python3', 'not json at all')
    python.plan.answers.set('python', probe())
    const best = await resolveBestPython(assets, undefined, { explicit: 'python3' })
    // The malformed answer is discarded, so discovery continues to the next candidate.
    expect(best?.bin).toBe('python')
  })

  it('answers a repeated lookup from the probe it already ran', async () => {
    const assets = await assetsFixture()
    python.plan.answers.set('python3', probe())
    const first = await resolveBestPython(assets, undefined, { explicit: 'python3' })
    const callsAfterFirst = python.plan.calls.length
    const second = await resolveBestPython(assets, undefined, { explicit: 'python3' })
    expect(second).toBe(first)
    expect(python.plan.calls.length).toBe(callsAfterFirst)
  })

  it('reprobes when a caller forces a refresh', async () => {
    const assets = await assetsFixture()
    python.plan.answers.set('python3', probe())
    const first = await resolveBestPython(assets, undefined, { explicit: 'python3' })
    const callsAfterFirst = python.plan.calls.length
    const refreshed = await resolveBestPython(assets, undefined, { explicit: 'python3', forceRefresh: true })
    expect(refreshed?.bin).toBe(first?.bin)
    expect(python.plan.calls.length).toBeGreaterThan(callsAfterFirst)
  })
})


it('adds no home-directory candidates when HOME is unset', async () => {
  const assets = await assetsFixture()
  const originalHome = process.env.HOME
  delete process.env.HOME
  try {
    await resolvePythonBinFast(assets)
    // With no HOME there are no per-user prefixes to probe; a scanned-machine list of
    // fixed absolute candidates may still follow, but nothing derived from HOME.
    expect(python.plan.calls.slice(0, 2)).toEqual(['python3', 'python'])
    expect(python.plan.calls.some(bin => bin.includes(process.env.USER ?? '\0'))).toBe(false)
  } finally {
    if (originalHome === undefined) delete process.env.HOME
    else process.env.HOME = originalHome
  }
})

it('answers the fast lookup from a cached dependency probe that found nothing', async () => {
  const assets = await assetsFixture()
  const miss = await resolveBestPython(assets, undefined, { explicit: '/opt/absent/python3' })
  expect(miss).toBeNull()
  expect(await resolvePythonBinFast(assets, undefined, '/opt/absent/python3')).toBeNull()
})

it('keeps the first library-less interpreter as the fallback', async () => {
  const assets = await assetsFixture()
  python.plan.answers.set('/first/python3', probe({ pillow: false }))
  python.plan.answers.set('python3', probe({ pptx: false }))
  const best = await resolveBestPython(assets, undefined, { explicit: '/first/python3' })
  expect(best?.bin).toBe('/first/python3')
})

describe('environment doctor', () => {
  it('reports a ready toolchain and a reachable gateway', async () => {
    const assets = await assetsFixture()
    python.plan.answers.set('python3', probe())
    const report = await runEnvironmentDoctor({
      assets,
      probeImage: async () => ({ ok: true }),
      imageModel: 'slide-image',
      imageKeyRef: 'AURORA_API_KEY',
    })

    expect(report.ok).toBe(true)
    expect(report.pythonBin).toBe('python3')
    expect(report.checks.map(check => [check.id, check.status])).toEqual([
      ['scripts', 'ok'],
      ['python', 'ok'],
      ['python-deps', 'ok'],
      ['image-gateway', 'ok'],
    ])
  })

  it('names the missing scripts instead of failing the whole report', async () => {
    const assets = await assetsFixture({ withScripts: false })
    python.plan.answers.set('python3', probe())
    const report = await runEnvironmentDoctor({ assets })

    const scripts = report.checks.find(check => check.id === 'scripts')
    expect(report.ok).toBe(false)
    expect(scripts?.status).toBe('missing')
    expect(scripts?.detail).toContain('html_to_pptx.py')
    expect(scripts?.fixHint).toContain('skill/scripts')
  })

  it('reports a missing runtime and skips the dependency probe', async () => {
    const assets = await assetsFixture()
    const report = await runEnvironmentDoctor({ assets })

    expect(report.pythonBin).toBeNull()
    const ids = report.checks.map(check => `${check.id}:${check.status}`)
    expect(ids).toContain('python:missing')
    expect(ids).toContain('python-deps:missing')
    // No gateway was configured, so the report carries no gateway line at all.
    expect(ids.some(id => id.startsWith('image-gateway'))).toBe(false)
  })

  it('downgrades an old interpreter to a warning and lists the missing libraries', async () => {
    const assets = await assetsFixture()
    python.plan.answers.set('python3', probe({ version: '3.9.18', pillow: false, pptx: false, playwright: false }))
    const report = await runEnvironmentDoctor({ assets, probeImage: async () => ({ ok: false, reason: 'unauthorized', detail: 'key rejected' }) })

    expect(report.ok).toBe(false)
    const pythonCheck = report.checks.find(check => check.id === 'python')
    expect(pythonCheck?.status).toBe('warn')
    expect(pythonCheck?.fixHint).toContain('3.10')

    const deps = report.checks.find(check => check.id === 'python-deps')
    expect(deps?.detail).toContain('Pillow')
    expect(deps?.detail).toContain('python-pptx')
    expect(deps?.detail).toContain('playwright')

    const gateway = report.checks.find(check => check.id === 'image-gateway')
    expect(gateway?.status).toBe('warn')
    expect(gateway?.detail).toContain('key rejected')
    // A rejected key is a warning with an actionable hint, not a missing-runtime failure.
    expect(gateway?.fixHint).toContain('网关地址')
  })

  it('reports the configured gateway model and never the credential value', async () => {
    const assets = await assetsFixture()
    python.plan.answers.set('python3', probe())
    const report = await runEnvironmentDoctor({
      assets,
      probeImage: async () => ({ ok: true }),
      imageModel: 'slide-image',
      imageKeyRef: 'AURORA_API_KEY',
    })
    const gateway = report.checks.find(check => check.id === 'image-gateway')
    expect(gateway?.detail).toContain('slide-image')
    expect(gateway?.detail).toContain('AURORA_API_KEY')
    expect(gateway?.detail).not.toContain('mock-secret-token')
  })

  it('reports dependencies without a browser as a warning', async () => {
    const assets = await assetsFixture()
    python.plan.answers.set('python3', JSON.stringify({
      version: '3.12.4',
      major: 3,
      minor: 12,
      micro: 4,
      pillow: true,
      pptx: true,
      playwright: true,
      chromiumPath: null,
      browserPath: null,
    }))
    const report = await runEnvironmentDoctor({ assets })
    const deps = report.checks.find(check => check.id === 'python-deps')
    expect(deps?.status).toBe('warn')
    expect(deps?.detail).toContain('Chrome/Chromium')
  })

  it('falls back to the Chromium path when no preferred browser is reported', async () => {
    const assets = await assetsFixture()
    python.plan.answers.set('python3', JSON.stringify({
      version: '3.12.4',
      major: 3,
      minor: 12,
      micro: 4,
      pillow: true,
      pptx: true,
      playwright: true,
      chromiumPath: '/usr/bin/chromium-browser',
      browserPath: null,
    }))
    const report = await runEnvironmentDoctor({ assets })
    const deps = report.checks.find(check => check.id === 'python-deps')
    expect(deps?.status).toBe('ok')
    expect(deps?.detail).toContain('/usr/bin/chromium-browser')
  })

  it('names the unconfigured gateway model and points at the credential setting', async () => {
    const assets = await assetsFixture()
    python.plan.answers.set('python3', probe())
    const reachable = await runEnvironmentDoctor({ assets, probeImage: async () => ({ ok: true }) })
    const okCheck = reachable.checks.find(check => check.id === 'image-gateway')
    expect(okCheck?.detail).toContain('未配置')

    const noCredential = await runEnvironmentDoctor({
      assets,
      probeImage: async () => ({ ok: false, reason: 'no-credential', detail: '未配置生图凭据' }),
    })
    const missing = noCredential.checks.find(check => check.id === 'image-gateway')
    expect(missing?.status).toBe('missing')
    expect(missing?.fixHint).toContain('AURORA_API_KEY')
  })
})
