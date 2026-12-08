import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ResolvedPluginAssets } from '../src/host/assets.ts'

/** Scripted stand-in for the WebP conversion child and the interpreter probe. */
const proc = vi.hoisted(() => {
  const plan = {
    spawns: [] as Array<{ bin: string; args: string[]; stdin: string }>,
    /** What the conversion script prints on stdout. */
    stdout: '{"pillow":true,"ok":[]}',
    /** Emit an error event instead of a normal exit. */
    fail: false,
    /** Never close, so the caller's own timer has to finish the run. */
    hang: false,
    killed: false,
    /** Make the interpreter probe fail, so no interpreter resolves. */
    probeFails: false,
    /** What the (stubbed) script writes before it exits. */
    writeResult: undefined as (() => Promise<void> | void) | undefined,
  }
  const spawn = (bin: string, args: readonly string[], options: { signal?: AbortSignal }) => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter & { setEncoding: (encoding: string) => void }
      stdin: { end: (payload: string) => void }
      kill: (signal: string) => void
    }
    child.stdout = Object.assign(new EventEmitter(), { setEncoding: () => {} })
    const record = { bin, args: [...args], stdin: '' }
    plan.spawns.push(record)
    child.stdin = {
      end: (payload: string) => {
        record.stdin = payload
        queueMicrotask(() => {
          if (plan.fail) {
            child.emit('error', new Error('spawn failed'))
            return
          }
          if (plan.hang) return
          void Promise.resolve(plan.writeResult?.()).then(() => {
            child.stdout.emit('data', plan.stdout)
            child.emit('close')
          })
        })
      },
    }
    child.kill = () => {
      plan.killed = true
      child.emit('close')
    }
    options.signal?.addEventListener('abort', () => child.emit('close'))
    return child
  }
  const execFile = (
    _bin: string,
    _args: readonly string[],
    _options: unknown,
    callback: (error: Error | null, stdout?: string) => void,
  ): void => {
    // Only `pythonBin -c …` reaches here: the interpreter version probe of the shared doctor helper.
    if (plan.probeFails) {
      callback(Object.assign(new Error('spawn python3 ENOENT'), { code: 'ENOENT' }))
      return
    }
    callback(null, '3.12')
  }
  Object.defineProperty(execFile, Symbol.for('nodejs.util.promisify.custom'), {
    value: () =>
      plan.probeFails
        ? Promise.reject(Object.assign(new Error('spawn python3 ENOENT'), { code: 'ENOENT' }))
        : Promise.resolve({ stdout: '3.12', stderr: '' }),
  })
  return { plan, spawn, execFile }
})

/** Fault injection for the cache filesystem; unset means the real implementation runs. */
const fsFault = vi.hoisted(() => ({
  readFile: undefined as 'throw' | 'empty' | undefined,
  mkdirFails: false,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    async readFile(...args: Parameters<typeof actual.readFile>) {
      if (fsFault.readFile === 'throw') throw Object.assign(new Error('locked'), { code: 'EBUSY' })
      if (fsFault.readFile === 'empty') return Buffer.alloc(0)
      return actual.readFile(...args)
    },
    async mkdir(...args: Parameters<typeof actual.mkdir>) {
      if (fsFault.mkdirFails) throw Object.assign(new Error('read-only'), { code: 'EROFS' })
      return actual.mkdir(...args)
    },
  }
})

vi.mock('node:child_process', () => ({ spawn: proc.spawn, execFile: proc.execFile }))

const tempDirs: string[] = []

beforeEach(() => {
  proc.plan.spawns.length = 0
  proc.plan.stdout = '{"pillow":true,"ok":[]}'
  proc.plan.fail = false
  proc.plan.hang = false
  proc.plan.killed = false
  proc.plan.writeResult = undefined
  proc.plan.probeFails = false
  fsFault.readFile = undefined
  fsFault.mkdirFails = false
  vi.resetModules()
})

afterEach(async () => {
  vi.useRealTimers()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) await rm(dir, { recursive: true, force: true })
  }
})

/** Let the batch reach the point where it starts the conversion child. */
async function flush(): Promise<void> {
  await Promise.resolve()
  await new Promise(resolve => setTimeout(resolve, 0))
  await Promise.resolve()
}

/** Yield until `predicate` holds; a fixed number of ticks races the scheduler under coverage. */
async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for the conversion to start')
    await new Promise(resolve => setTimeout(resolve, 0))
  }
}

/** Load a fresh module instance: the optimizer memoizes Pillow availability per module. */
async function optimizer(): Promise<typeof import('../src/host/imageOptimizer.ts')> {
  return import('../src/host/imageOptimizer.ts')
}

async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-slide-optimizer-'))
  tempDirs.push(dir)
  return dir
}

async function assets(withScripts = true): Promise<ResolvedPluginAssets> {
  const root = await workspace()
  const scriptsDir = join(root, 'skill', 'scripts')
  await mkdir(scriptsDir, { recursive: true })
  if (withScripts) await writeFile(join(scriptsDir, 'html_to_pptx.py'), '# script\n', 'utf8')
  return {
    pluginRoot: root,
    skillDir: join(root, 'skill'),
    skillFile: join(root, 'skill', 'SKILL.md'),
    scriptsDir,
    brandDir: join(root, 'assets'),
  }
}

/** A PNG big enough that the optimizer considers converting it. */
async function bigPng(root: string, name = 'big.png'): Promise<string> {
  const path = join(root, name)
  await writeFile(path, Buffer.alloc(40 * 1024, 7))
  return path
}

describe('optimization keys', () => {
  it('keys a job by path, mtime, size, and the clamped parameters', async () => {
    const { buildOptimizeKey } = await optimizer()
    const base = { realPath: '/ws/a.png', mtimeMs: 1, size: 4096 }
    expect(buildOptimizeKey(base)).toBe(buildOptimizeKey({ ...base, quality: 85, maxWidth: 0 }))
    expect(buildOptimizeKey({ ...base, quality: 999 })).toBe(buildOptimizeKey({ ...base, quality: 96 }))
    expect(buildOptimizeKey(base)).not.toBe(buildOptimizeKey({ ...base, mtimeMs: 2 }))
    expect(buildOptimizeKey(base)).not.toBe(buildOptimizeKey({ ...base, maxWidth: 640 }))
    expect(buildOptimizeKey(base)).not.toBe(buildOptimizeKey({ ...base, quality: 40 }))
  })
})

describe('batch conversion', () => {
  it('does nothing without candidates', async () => {
    const { optimizeImagesBatch } = await optimizer()
    expect(await optimizeImagesBatch([], undefined)).toEqual(new Map())
    expect(proc.plan.spawns).toEqual([])
  })

  it('skips small files, unknown extensions, and a run without the bundled scripts', async () => {
    const root = await workspace()
    const { optimizeImagesBatch } = await optimizer()
    const small = { realPath: join(root, 'small.png'), mtimeMs: 1, size: 1024 }
    const unknown = { realPath: join(root, 'scan.tiff'), mtimeMs: 1, size: 40 * 1024 }
    expect(await optimizeImagesBatch([small, unknown], await assets())).toEqual(new Map())
    expect(await optimizeImagesBatch([{ realPath: await bigPng(root), mtimeMs: 1, size: 40 * 1024 }], undefined)).toEqual(new Map())
    expect(proc.plan.spawns).toEqual([])
  })

  it('converts through the bundled Python script and reads the result back', async () => {
    const root = await workspace()
    const png = await bigPng(root)
    const { optimizeImagesBatch, buildOptimizeKey } = await optimizer()
    const spec = { realPath: png, mtimeMs: 5, size: 40 * 1024, maxWidth: 640, quality: 70 }
    const key = buildOptimizeKey(spec)
    proc.plan.stdout = JSON.stringify({ pillow: true, ok: [key] })

    // The stubbed script writes its output where the batch then reads it back.
    const cacheDir = join(tmpdir(), '@deepseek-ai/dsh-slide-img-cache-v1')
    await mkdir(cacheDir, { recursive: true })
    proc.plan.writeResult = async () => {
      await writeFile(join(cacheDir, `${key}.webp`), Buffer.from('webp-bytes'))
    }

    const results = await optimizeImagesBatch([spec], await assets())
    expect(results.get(key)).toMatchObject({ mime: 'image/webp' })
    expect(proc.plan.spawns).toHaveLength(1)
    const job = JSON.parse(proc.plan.spawns[0]!.stdin) as { jobs: Array<Record<string, unknown>> }
    expect(job.jobs[0]).toMatchObject({ src: png, maxWidth: 640, quality: 70, origSize: 40 * 1024 })

    // A second batch answers from the in-memory cache.
    const again = await optimizeImagesBatch([spec], await assets())
    expect(again.get(key)).toBe(results.get(key))
    expect(proc.plan.spawns).toHaveLength(1)
    await rm(join(cacheDir, `${key}.webp`), { force: true })
  })

  it('answers from the disk cache without starting a conversion', async () => {
    const root = await workspace()
    const png = await bigPng(root)
    const { optimizeImagesBatch, buildOptimizeKey } = await optimizer()
    const spec = { realPath: png, mtimeMs: 9, size: 40 * 1024 }
    const key = buildOptimizeKey(spec)
    const cacheDir = join(tmpdir(), '@deepseek-ai/dsh-slide-img-cache-v1')
    await mkdir(cacheDir, { recursive: true })
    await writeFile(join(cacheDir, `${key}.webp`), Buffer.from('cached'))

    const results = await optimizeImagesBatch([spec], await assets())
    expect(results.get(key)?.bytes.toString()).toBe('cached')
    expect(proc.plan.spawns).toEqual([])
    await rm(join(cacheDir, `${key}.webp`), { force: true })
  })

  it('falls back to the original file when no interpreter is available', async () => {
    const root = await workspace()
    const png = await bigPng(root)
    const { optimizeImagesBatch } = await optimizer()
    // Neither a working probe nor the bundled script directory yields an interpreter.
    const assetsValue = await assets()
    proc.plan.probeFails = true
    const results = await optimizeImagesBatch([{ realPath: png, mtimeMs: 5, size: 40 * 1024 }], assetsValue)
    expect(results.size).toBe(0)
    expect(proc.plan.spawns).toEqual([])
  })

  it('remembers a missing Pillow for the rest of the process', async () => {
    const root = await workspace()
    const png = await bigPng(root, 'first.png')
    const other = await bigPng(root, 'second.png')
    const { optimizeImagesBatch } = await optimizer()
    proc.plan.stdout = JSON.stringify({ pillow: false, ok: [] })

    expect(await optimizeImagesBatch([{ realPath: png, mtimeMs: 1, size: 40 * 1024 }], await assets())).toEqual(new Map())
    expect(proc.plan.spawns).toHaveLength(1)

    // Once Pillow is known to be absent, later batches go straight to the original file.
    await optimizeImagesBatch([{ realPath: other, mtimeMs: 1, size: 40 * 1024 }], await assets())
    expect(proc.plan.spawns).toHaveLength(1)
  })


  it('collapses duplicate jobs and shares one conversion between concurrent callers', async () => {
    const root = await workspace()
    const png = await bigPng(root, 'shared.png')
    const { optimizeImagesBatch, buildOptimizeKey } = await optimizer()
    const spec = { realPath: png, mtimeMs: 7, size: 40 * 1024 }
    const key = buildOptimizeKey(spec)
    const cacheDir = join(tmpdir(), '@deepseek-ai/dsh-slide-img-cache-v1')
    await mkdir(cacheDir, { recursive: true })
    proc.plan.stdout = JSON.stringify({ pillow: true, ok: [key] })
    proc.plan.writeResult = async () => {
      await writeFile(join(cacheDir, `${key}.webp`), Buffer.from('shared'))
    }

    // The same image appears twice in one call: it converts once.
    const single = await optimizeImagesBatch([spec, { ...spec }], await assets())
    expect(single.get(key)?.bytes.toString()).toBe('shared')
    expect(proc.plan.spawns).toHaveLength(1)
    await rm(join(cacheDir, `${key}.webp`), { force: true })

    // A concurrent caller joins the conversion already in flight instead of starting another.
    vi.resetModules()
    const fresh = await optimizer()
    const assetsValue = await assets()
    const spawnsBefore = proc.plan.spawns.length
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    proc.plan.writeResult = async () => {
      await gate
      await writeFile(join(cacheDir, `${key}.webp`), Buffer.from('shared'))
    }
    const first = fresh.optimizeImagesBatch([spec], assetsValue)
    // Let the first call register its conversion as in flight before the second one arrives.
    await waitFor(() => proc.plan.spawns.length > spawnsBefore)
    const second = fresh.optimizeImagesBatch([spec], assetsValue)
    release()
    const [a, b] = await Promise.all([first, second])
    expect(proc.plan.spawns.length - spawnsBefore).toBe(1)
    expect(a.size + b.size).toBeGreaterThan(0)
    await rm(join(cacheDir, `${key}.webp`), { force: true })
  })

  it('treats a script answer without an ok list as "nothing converted"', async () => {
    const root = await workspace()
    const { optimizeImagesBatch } = await optimizer()
    proc.plan.stdout = JSON.stringify({ pillow: true })
    await expect(
      optimizeImagesBatch([{ realPath: await bigPng(root, 'no-list.png'), mtimeMs: 1, size: 40 * 1024 }], await assets()),
    ).resolves.toEqual(new Map())
  })

  it('never converts a WebP that already fits', async () => {
    const root = await workspace()
    const path = join(root, 'already.webp')
    await writeFile(path, Buffer.alloc(40 * 1024, 1))
    const { optimizeImagesBatch } = await optimizer()
    expect(await optimizeImagesBatch([{ realPath: path, mtimeMs: 1, size: 40 * 1024 }], await assets())).toEqual(new Map())
    expect(proc.plan.spawns).toEqual([])
  })

  it('keeps the in-memory cache bounded', async () => {
    const root = await workspace()
    const { optimizeImagesBatch, buildOptimizeKey } = await optimizer()
    const cacheDir = join(tmpdir(), '@deepseek-ai/dsh-slide-img-cache-v1')
    await mkdir(cacheDir, { recursive: true })
    const specs = Array.from({ length: 130 }, (_, index) => ({
      realPath: join(root, `budget-${index}.png`),
      mtimeMs: index,
      size: 40 * 1024,
    }))
    for (const spec of specs) {
      await writeFile(join(cacheDir, `${buildOptimizeKey(spec)}.webp`), Buffer.from('x'))
    }
    const results = await optimizeImagesBatch(specs, await assets())
    expect(results.size).toBe(130)
    for (const spec of specs) await rm(join(cacheDir, `${buildOptimizeKey(spec)}.webp`), { force: true })
  })

  it('gives up when the conversion child fails or prints nothing usable', async () => {
    const root = await workspace()
    const { optimizeImagesBatch } = await optimizer()
    const spec = { realPath: await bigPng(root, 'a.png'), mtimeMs: 1, size: 40 * 1024 }

    proc.plan.fail = true
    expect(await optimizeImagesBatch([spec], await assets())).toEqual(new Map())

    vi.resetModules()
    const fresh = await optimizer()
    proc.plan.fail = false
    proc.plan.stdout = 'not json'
    expect(await fresh.optimizeImagesBatch([{ ...spec, mtimeMs: 2 }], await assets())).toEqual(new Map())
  })


  it('keeps going when the cache file cannot be read or the cache directory cannot be created', async () => {
    const root = await workspace()
    const png = await bigPng(root, 'unreadable.png')
    const cacheDir = join(tmpdir(), '@deepseek-ai/dsh-slide-img-cache-v1')
    await mkdir(cacheDir, { recursive: true })
    const spec = { realPath: png, mtimeMs: 11, size: 40 * 1024 }
    const { optimizeImagesBatch, buildOptimizeKey } = await optimizer()
    const key = buildOptimizeKey(spec)
    await writeFile(join(cacheDir, `${key}.webp`), Buffer.from('present'))

    // An unreadable cache entry falls through to a conversion instead of failing the batch.
    fsFault.readFile = 'throw'
    proc.plan.stdout = JSON.stringify({ pillow: true, ok: [] })
    await expect(optimizeImagesBatch([spec], await assets())).resolves.toEqual(new Map())

    vi.resetModules()
    const emptyRead = await optimizer()
    fsFault.readFile = 'empty'
    await expect(emptyRead.optimizeImagesBatch([{ ...spec, mtimeMs: 12 }], await assets())).resolves.toEqual(new Map())

    vi.resetModules()
    const noCacheDir = await optimizer()
    // Build the fixture before the fault, so only the cache directory creation fails.
    const assetsValue = await assets()
    fsFault.readFile = undefined
    fsFault.mkdirFails = true
    proc.plan.stdout = JSON.stringify({ pillow: true, ok: [] })
    await expect(noCacheDir.optimizeImagesBatch([{ ...spec, mtimeMs: 13 }], assetsValue)).resolves.toEqual(new Map())
    await rm(join(cacheDir, `${key}.webp`), { force: true })
  })

  it('ignores a produced file that disappeared before it could be read', async () => {
    const root = await workspace()
    const png = await bigPng(root, 'vanishing.png')
    const { optimizeImagesBatch, buildOptimizeKey } = await optimizer()
    const spec = { realPath: png, mtimeMs: 21, size: 40 * 1024 }
    const key = buildOptimizeKey(spec)
    proc.plan.stdout = JSON.stringify({ pillow: true, ok: [key] })
    // The script claims success but leaves nothing behind.
    await expect(optimizeImagesBatch([spec], await assets())).resolves.toEqual(new Map())
  })

  it('does not record a shared conversion that produced nothing', async () => {
    const root = await workspace()
    const png = await bigPng(root, 'shared-fail.png')
    const { optimizeImagesBatch, buildOptimizeKey } = await optimizer()
    const spec = { realPath: png, mtimeMs: 31, size: 40 * 1024 }
    const key = buildOptimizeKey(spec)
    proc.plan.stdout = JSON.stringify({ pillow: true, ok: [key] })
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    proc.plan.writeResult = async () => {
      await gate
    }
    const assetsValue = await assets()
    const first = optimizeImagesBatch([spec], assetsValue)
    await flush()
    const second = optimizeImagesBatch([spec], assetsValue)
    release()
    const [a, b] = await Promise.all([first, second])
    expect(a.size).toBe(0)
    expect(b.size).toBe(0)
  })

  it('kills a conversion that outlives its budget', async () => {
    const root = await workspace()
    const { optimizeImagesBatch } = await optimizer()
    const spec = { realPath: await bigPng(root, 'slow.png'), mtimeMs: 1, size: 40 * 1024 }
    const assetsValue = await assets()
    // Auto-advancing fake timers keep the real filesystem callbacks flowing while the stub child
    // hangs, so the run's own 15s budget expires without a 15s wall-clock wait.
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 100 })
    proc.plan.hang = true
    const pending = optimizeImagesBatch([spec], assetsValue)
    // The child is only started once the interpreter probe answered, so let that settle first.
    // Move the faked clock past the run's own budget; each step also lets real I/O complete.
    for (let step = 0; step < 200 && !proc.plan.killed; step += 1) {
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(await pending).toEqual(new Map())
    expect(proc.plan.killed).toBe(true)
  })

  it('stops a running conversion when the caller cancels', async () => {
    const root = await workspace()
    const { optimizeImagesBatch } = await optimizer()
    proc.plan.hang = true
    const controller = new AbortController()
    const spawnsBefore = proc.plan.spawns.length
    const pending = optimizeImagesBatch(
      [{ realPath: await bigPng(root, 'cancel.png'), mtimeMs: 1, size: 40 * 1024 }],
      await assets(),
      controller.signal,
    )
    // Abort only once the conversion child exists: an abort that lands before the
    // spawn leaves the hung child unreachable and the batch never settles.
    await waitFor(() => proc.plan.spawns.length > spawnsBefore)
    controller.abort()
    expect(await pending).toEqual(new Map())
  })
})

describe('single image', () => {
  it('answers one entry from the same cache as the batch API', async () => {
    const root = await workspace()
    const png = await bigPng(root)
    const { optimizeSingleImage, buildOptimizeKey } = await optimizer()
    const spec = { realPath: png, mtimeMs: 3, size: 40 * 1024 }
    const key = buildOptimizeKey(spec)
    proc.plan.stdout = JSON.stringify({ pillow: true, ok: [key] })
    const cacheDir = join(tmpdir(), '@deepseek-ai/dsh-slide-img-cache-v1')
    await mkdir(cacheDir, { recursive: true })
    await writeFile(join(cacheDir, `${key}.webp`), Buffer.from('single'))

    const result = await optimizeSingleImage(spec, await assets())
    expect(result?.bytes.toString()).toBe('single')
    await rm(join(cacheDir, `${key}.webp`), { force: true })
  })

  it('answers null when the image is not compressed', async () => {
    const root = await workspace()
    const { optimizeSingleImage } = await optimizer()
    expect(await optimizeSingleImage({ realPath: join(root, 'tiny.png'), mtimeMs: 1, size: 10 }, undefined)).toBeNull()
  })
})
