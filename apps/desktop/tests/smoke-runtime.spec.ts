/** Packaged runtime HTTP authentication and Office skill probe results. */

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import * as DesktopAuthentication from '@deepseek-ai/dsh-host-authentication-desktop'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { assertOfficeSkillsLoadable, fetchOfficeWithRetry, officeProcessTree, smokeDesktopRuntime } from '../scripts/smoke-runtime.ts'
import { runtimeFixture } from './runtime-fixture.ts'

const boundary = vi.hoisted(() => ({
  start: vi.fn<() => Promise<{ url: string; injections: []; authenticationCookie: string }>>(),
  stop: vi.fn(async () => {}),
  run: vi.fn<(_executable: string, _args: string[], _options: { cwd?: string }) => Promise<{ stdout: string; stderr: string }>>(),
}))
vi.mock('../src/host-process.ts', () => ({
  DesktopHostProcess: class {
    start = boundary.start
    stop = boundary.stop
  },
}))
vi.mock('node:child_process', async (importOriginal) => {
  const { promisify } = await import('node:util')
  return { ...await importOriginal<typeof import('node:child_process')>(),
    execFile: Object.assign(vi.fn(), { [promisify.custom]: boundary.run }) }
})
afterEach(() => {
  boundary.start.mockReset()
  boundary.stop.mockClear()
  boundary.run.mockReset()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const loadedSkills = [
  { name: 'office', bytes: 1317 },
]

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (error?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function officeHooks() {
  return {
    onHang: vi.fn<(attempt: number) => Promise<void>>().mockResolvedValue(undefined),
    onRetry: vi.fn<(attempt: number, response: Response) => void>(),
  }
}

it('uses the private readiness Cookie for every packaged runtime HTTP probe', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-smoke-auth-'))
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    if (!isAbsolute(root) || dirname(root) !== resolve(tmpdir()) || !basename(root).startsWith('dsh-smoke-auth-')) {
      throw new Error(`refusing unexpected fixture cleanup path: ${root}`)
    }
    await rm(root, { recursive: true, force: true })
  })
  const runtime = runtimeFixture(join(root, 'payload'))
  const resources = join(root, 'runtime')
  const primary = join(resources, 'primary-runtime')
  mkdirSync(primary, { recursive: true })
  writeFileSync(join(primary, 'runtime.json'), JSON.stringify({
    desktopVersion: '1.0.0', platform: process.platform, arch: process.arch,
    python: '3.12.0', pythonPackages: {},
  }))
  const secret = Buffer.alloc(32, 7).toString('base64url')
  const cookie = `dsh-desktop-session=${secret}`
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 }).await()
  await ctx.plugin(Connection).await()
  await ctx.plugin(DesktopAuthentication, { readSecret: () => secret }).await()
  const requests: { path: string | undefined; cookie: string | undefined }[] = []
  ctx.on('webserver/request', async (request, _response, next) => {
    requests.push({ path: request.url, cookie: request.headers.cookie })
    await next()
  })
  ctx.effect(() => ctx.webServer.registerFallback({
    handler(request, response) {
      const path = request.url
      if (path === '/') response.end('<html>packaged fixture</html>')
      else if (path === '/desktop-smoke') response.end('plugin route ready')
      else if (path === '/desktop-smoke-install') response.end('{}')
      else if (path === '/desktop-smoke-installed') response.end('installed plugin ready')
      else if (path === '/desktop-smoke-skills') response.end(JSON.stringify(loadedSkills))
      else if (path?.startsWith('/desktop-smoke-office/')) response.end('%PDF-1.7\nfixture\n%%EOF')
      else if (path?.startsWith('/desktop-smoke-office-images/')) response.end(JSON.stringify(['89504e470d0a1a0a']))
      else if (path?.startsWith('/desktop-smoke-office-convert/') || path?.startsWith('/desktop-smoke-office-recalculate/')) response.end('504b0304')
      else response.writeHead(404).end()
    },
  }))
  boundary.start.mockResolvedValue({ url: ctx.webServer.getOrigin(), injections: [], authenticationCookie: cookie })
  let smokeHome: string | undefined
  // Only package-manager and Office subprocess work is substituted; HTTP admission is real.
  boundary.run.mockImplementation(async (_executable, args, options) => {
    if (options.cwd === undefined) {
      const home = args.at(-1)!
      for (const extension of ['docx', 'xlsx', 'pptx']) writeFileSync(join(home, `input.${extension}`), 'fixture')
    } else {
      const home = options.cwd
      smokeHome = home
      const installed = join(home, 'profiles', 'desktop', 'node_modules', 'desktop-installed-smoke-plugin')
      if (args.includes('add')) cpSync(join(home, 'desktop-installed-smoke-plugin'), installed, { recursive: true })
      else {
        if (!args.includes('remove') || !isAbsolute(home) || dirname(home) !== resolve(tmpdir())
          || !basename(home).startsWith('dsh-desktop-smoke-')) throw new Error('unexpected package-manager fixture operation')
        expect(readFileSync(join(installed, 'index.js'), 'utf8')).toContain('installed plugin ready')
        rmSync(installed, { recursive: true })
      }
    }
    return { stdout: '', stderr: '' }
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  await smokeDesktopRuntime(join(root, 'payload'), process.execPath, runtime, {}, resources)
  expect(requests.map(request => request.path)).toEqual([
    '/', '/desktop-smoke', '/desktop-smoke-install', '/desktop-smoke-installed', '/desktop-smoke-skills',
    '/desktop-smoke-office/docx', '/desktop-smoke-office/xlsx', '/desktop-smoke-office/pptx',
    '/desktop-smoke-office-images/docx', '/desktop-smoke-office-convert/docx',
    '/desktop-smoke-office-images/xlsx', '/desktop-smoke-office-convert/xlsx', '/desktop-smoke-office-recalculate/xlsx',
    '/desktop-smoke-office-images/pptx', '/desktop-smoke-office-convert/pptx',
  ])
  expect(requests.every(request => request.cookie === cookie)).toBe(true)
  expect(boundary.stop).toHaveBeenCalledOnce()
  expect(smokeHome).toBeDefined()
  expect(existsSync(smokeHome!)).toBe(false)
})

describe('assertOfficeSkillsLoadable', () => {
  it('accepts the office skill with a nonempty body and no path', () => {
    expect(() => { assertOfficeSkillsLoadable(loadedSkills) }).not.toThrow()
  })

  it('rejects an empty office skill and reports every result', () => {
    const results = [...loadedSkills.map(skill => ({ ...skill, bytes: 0 })), { name: 'other', bytes: 10 }]
    expect(() => { assertOfficeSkillsLoadable(results) }).toThrow(
      `desktop runtime: packaged Office skills are not loadable: ${JSON.stringify(results)}`,
    )
  })

  it('rejects results missing the office skill', () => {
    const results = [{ name: 'office-docx', bytes: 4543 }]
    expect(() => { assertOfficeSkillsLoadable(results) }).toThrow(
      `desktop runtime: packaged Office skills are not loadable: ${JSON.stringify(results)}`,
    )
  })

  it('ignores empty results for skills other than office', () => {
    expect(() => { assertOfficeSkillsLoadable([...loadedSkills, { name: 'other', bytes: 0 }]) }).not.toThrow()
  })
})

describe('fetchOfficeWithRetry', () => {
  it('retries one engine timeout and returns the recovery response', async () => {
    const hooks = officeHooks()
    const timedOut = new Response('engine timeout', { status: 504 })
    const recovered = new Response('ok', { status: 200 })
    const attempts: number[] = []
    const result = await fetchOfficeWithRetry(async (attempt) => {
      attempts.push(attempt)
      return attempt === 1 ? timedOut : recovered
    }, hooks, { attempts: 2, hangAfterMs: 60_000 })
    expect(result).toBe(recovered)
    expect(attempts).toEqual([1, 2])
    expect(hooks.onRetry).toHaveBeenCalledTimes(1)
    expect(hooks.onRetry).toHaveBeenCalledWith(1, timedOut)
  })

  it('returns the final engine timeout with its body unread', async () => {
    const hooks = officeHooks()
    const responses = [new Response('first timeout', { status: 504 }), new Response('second timeout', { status: 504 })]
    const result = await fetchOfficeWithRetry(async attempt => responses[attempt - 1] ?? responses[1]!, hooks,
      { attempts: 2, hangAfterMs: 60_000 })
    expect(result).toBe(responses[1])
    expect(await result.text()).toBe('second timeout')
    expect(hooks.onRetry).toHaveBeenCalledTimes(1)
  })

  it('returns another failure status immediately', async () => {
    const hooks = officeHooks()
    const failure = new Response('failure', { status: 500 })
    const request = vi.fn<(attempt: number) => Promise<Response>>().mockResolvedValue(failure)
    const result = await fetchOfficeWithRetry(request, hooks, { attempts: 2, hangAfterMs: 60_000 })
    expect(result).toBe(failure)
    expect(request).toHaveBeenCalledTimes(1)
    expect(hooks.onRetry).not.toHaveBeenCalled()
  })

  it('rethrows a rejected request without retrying', async () => {
    const hooks = officeHooks()
    const failure = new Error('network failed')
    const request = vi.fn<(attempt: number) => Promise<Response>>().mockRejectedValue(failure)
    await expect(fetchOfficeWithRetry(request, hooks, { attempts: 2, hangAfterMs: 60_000 })).rejects.toBe(failure)
    expect(request).toHaveBeenCalledTimes(1)
    expect(hooks.onRetry).not.toHaveBeenCalled()
  })

  it('waits for hang diagnostics before acting on the attempt result', async () => {
    vi.useFakeTimers()
    const request = deferred<Response>()
    const diagnostics = deferred<undefined>()
    const response = new Response('recovered', { status: 200 })
    const hooks = {
      onHang: vi.fn<(attempt: number) => Promise<void>>(async () => {
        request.resolve(response)
        await diagnostics.promise
      }),
      onRetry: vi.fn<(attempt: number, response: Response) => void>(),
    }
    let settled = false
    const pending = fetchOfficeWithRetry(() => request.promise, hooks, { attempts: 2, hangAfterMs: 10 })
    void pending.then(() => { settled = true }, () => { settled = true })
    await vi.advanceTimersByTimeAsync(10)
    await vi.advanceTimersByTimeAsync(0)
    expect(hooks.onHang).toHaveBeenCalledTimes(1)
    expect(hooks.onHang).toHaveBeenCalledWith(1)
    expect(settled).toBe(false)
    diagnostics.resolve(undefined)
    await expect(pending).resolves.toBe(response)
    expect(settled).toBe(true)
  })

  it('does not call hang diagnostics for a fast request', async () => {
    vi.useFakeTimers()
    const hooks = officeHooks()
    const response = new Response('ok', { status: 200 })
    const result = await fetchOfficeWithRetry(async () => response, hooks, { attempts: 2, hangAfterMs: 10 })
    expect(result).toBe(response)
    await vi.advanceTimersByTimeAsync(100)
    expect(hooks.onHang).not.toHaveBeenCalled()
  })

  it('keeps the attempt result when hang diagnostics fail', async () => {
    vi.useFakeTimers()
    const failure = new Error('diagnostics failed')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const request = deferred<Response>()
    const hooks = officeHooks()
    hooks.onHang.mockImplementation(async () => { throw failure })
    const pending = fetchOfficeWithRetry(() => request.promise, hooks, { attempts: 2, hangAfterMs: 10 })
    await vi.advanceTimersByTimeAsync(10)
    const response = new Response('ok', { status: 200 })
    request.resolve(response)
    await expect(pending).resolves.toBe(response)
    expect(warn).toHaveBeenCalledWith(failure)
  })
})

describe('officeProcessTree', () => {
  const psOutput = [
    '   10     1 /opt/dsh --profile /tmp/smoke/profile --inspect',
    '   11    10 /Applications/LibreOffice.app/Contents/MacOS/soffice --writer',
    '   12    11 /Applications/LibreOffice.app/Contents/MacOS/soffice.bin',
    '   20     1 /opt/dsh --profile /tmp/smoke/profil --inspect',
    '   21    20 /usr/bin/unrelated-child',
    '   30     2 /usr/bin/unrelated',
    'malformed line',
    '   40     1',
  ].join('\n')

  it('returns marker roots followed by descendants breadth-first and ignores unrelated or malformed lines', () => {
    expect(officeProcessTree(psOutput, '/tmp/smoke/profile', 8)).toEqual([10, 11, 12])
  })

  it('respects the limit after listing roots first', () => {
    const output = [
      '   10     1 /opt/dsh --profile /tmp/smoke/profile first',
      '   20     1 /opt/dsh --profile /tmp/smoke/profile second',
      '   11    10 child',
    ].join('\n')
    expect(officeProcessTree(output, '/tmp/smoke/profile', 2)).toEqual([10, 20])
  })
})
