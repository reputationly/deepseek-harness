/** Startup preparation joins activation without blocking it when configured. */
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocess from '@deepseek-ai/dsh-subprocess-local'
import SpeechToText from '@deepseek-ai/dsh-experimental-speech-to-text'
import { afterEach, expect, it, vi } from 'vitest'
import * as Provider from '../src/index.ts'
import { SenseVoiceWorker } from '../src/recognizer.ts'

afterEach(() => { vi.restoreAllMocks() })

it.each([false, true])('prepareOnStart %s selects background preparation over standby inspection', async (prepareOnStart) => {
  const ctx = new Context()
  try {
    await ctx.plugin(LocalSubprocess)
    await ctx.plugin(SpeechToText, { defaultProvider: 'sensevoice-local', language: 'auto' })
    const prepare = vi.spyOn(SenseVoiceWorker.prototype, 'prepare').mockImplementation(() => {})
    const inspect = vi.spyOn(SenseVoiceWorker.prototype, 'inspect').mockImplementation(() => {})
    const fiber = ctx.plugin(Provider, { dataRoot: process.cwd(), prepareOnStart })
    await fiber
    expect(prepare.mock.calls.length).toBe(prepareOnStart ? 1 : 0)
    expect(inspect.mock.calls.length).toBe(prepareOnStart ? 0 : 1)
    await fiber.dispose()
  } finally { await ctx.fiber.dispose() }
})

it('parses prepareOnStart with a false default', () => {
  expect(Provider.Config({ dataRoot: process.cwd() }).prepareOnStart).toBe(false)
  expect(Provider.Config({ dataRoot: process.cwd(), prepareOnStart: true }).prepareOnStart).toBe(true)
})
