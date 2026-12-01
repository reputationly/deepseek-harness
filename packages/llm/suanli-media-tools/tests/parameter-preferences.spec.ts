import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parameterPreferences } from '../src/parameter-preferences.ts'

const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

function context(storageDomain?: unknown): Context {
  const ctx = new Context()
  contexts.push(ctx)
  if (storageDomain !== undefined) ctx.provide('storageDomain', storageDomain as never)
  return ctx
}

describe('parameter preferences', () => {
  it('keeps choices in memory when no storage domain is mounted, scoped by operation', async () => {
    const preferences = parameterPreferences(context())
    expect(await preferences.read('generate_image', 'aspect_ratio')).toBeUndefined()
    await preferences.remember('generate_image', 'aspect_ratio', '9:16')
    await preferences.remember('generate_video', 'aspect_ratio', '16:9')
    expect(await preferences.read('generate_image', 'aspect_ratio')).toBe('9:16')
    expect(await preferences.read('generate_video', 'aspect_ratio')).toBe('16:9')
  })

  it('reads and writes the durable table when storage is available', async () => {
    const records = new Map<string, { value: string }>([['generate_image:aspect_ratio', { value: '3:4' }]])
    const table = {
      get: (key: string) => records.get(key),
      put: async (key: string, value: { value: string }) => { records.set(key, value) },
    }
    const preferences = parameterPreferences(context({ open: async () => ({ table: () => table, close: async () => {} }) }))
    expect(await preferences.read('generate_image', 'aspect_ratio')).toBe('3:4')
    await preferences.remember('generate_image', 'resolution', '2K')
    expect(records.get('generate_image:resolution')).toEqual({ value: '2K' })
  })

  it('closes an opened durable domain with the plugin scope', async () => {
    const close = vi.fn(async () => {})
    const table = {
      get: () => undefined,
      put: async () => {},
    }
    const ctx = context({ open: async () => ({ table: () => table, close }) })
    const preferences = parameterPreferences(ctx)
    await preferences.remember('generate_image', 'aspect_ratio', '1:1')
    await ctx.fiber.dispose()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('treats an empty durable value as absent', async () => {
    const table = {
      get: () => ({ value: '' }),
      put: async () => {},
    }
    const preferences = parameterPreferences(context({ open: async () => ({ table: () => table, close: async () => {} }) }))
    expect(await preferences.read('generate_image', 'aspect_ratio')).toBeUndefined()
  })

  it('falls back to process memory when opening the domain fails', async () => {
    const ctx = context({ open: async () => { throw new Error('no store') } })
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const preferences = parameterPreferences(ctx)
    await preferences.remember('generate_image', 'aspect_ratio', '1:1')
    expect(await preferences.read('generate_image', 'aspect_ratio')).toBe('1:1')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('parameter preferences are unavailable'), expect.any(String))
  })

  it('keeps the in-memory choice when the durable write fails', async () => {
    const ctx = context({
      open: async () => ({
        table: () => ({
          get: () => undefined,
          put: async () => { throw new Error('write failed') },
        }),
      }),
    })
    const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
    const preferences = parameterPreferences(ctx)
    await preferences.remember('generate_image', 'aspect_ratio', '16:9')
    expect(await preferences.read('generate_image', 'aspect_ratio')).toBe('16:9')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('parameter preference'), expect.any(String), expect.any(String))
  })
})
