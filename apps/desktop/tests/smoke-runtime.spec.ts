/** Behavioral checks for packaged Office runtime smoke helpers. */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { assertOfficeSkillsLoadable, fetchOfficeWithRetry, officeProcessTree } from '../scripts/smoke-runtime.ts'

const loadedSkills = [
  { name: 'office', bytes: 772 },
  { name: 'office-docx', bytes: 4543 },
  { name: 'office-pptx', bytes: 5167 },
  { name: 'office-xlsx', bytes: 5611 },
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

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('assertOfficeSkillsLoadable', () => {
  it('accepts all four Office skills with nonempty bodies and no path', () => {
    expect(() => { assertOfficeSkillsLoadable(loadedSkills) }).not.toThrow()
  })

  it('rejects an unlisted or empty Office skill and reports every result', () => {
    const results = loadedSkills.map(skill => skill.name === 'office-docx' ? { ...skill, bytes: 0 } : skill)
    expect(() => { assertOfficeSkillsLoadable(results) }).toThrow(
      `desktop runtime: packaged Office skills are not loadable: ${JSON.stringify(results)}`,
    )
  })

  it('rejects results missing a bundled Office skill', () => {
    const results = loadedSkills.filter(skill => skill.name !== 'office-xlsx')
    expect(() => { assertOfficeSkillsLoadable(results) }).toThrow(
      `desktop runtime: packaged Office skills are not loadable: ${JSON.stringify(results)}`,
    )
  })

  it('ignores empty results for skills outside the bundled Office set', () => {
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
