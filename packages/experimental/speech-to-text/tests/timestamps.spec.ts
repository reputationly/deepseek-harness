/** Token-timing opt-in passes from the caller through resolution to the provider. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import SpeechToText from '../src/index.ts'
import type { SpeechProvider, SpeechProviderId, Transcript } from '../src/types.ts'

const result: Transcript = { text: 'hello', audioSeconds: 1, inferenceSeconds: 0.1 }

it('passes an explicit timestamps request to the provider and omits it otherwise', async () => {
  const ctx = new Context(), base = ctx.plugin(SpeechToText, { defaultProvider: 'sensevoice-local', language: 'auto' })
  await base
  try {
    const transcribe: SpeechProvider['transcribe'] = vi.fn(async () => result)
    ctx.get('speechToText')!.register({
      info: { id: 'sensevoice-local' as SpeechProviderId, name: 'local', location: 'host-local', languages: ['auto', 'zh'] },
      transcribe,
    })
    const speech = ctx.get('speechToText')!, audio = new Uint8Array([1, 2])
    expect(speech.resolve({ audio, timestamps: true })).toMatchObject({ audio, timestamps: true })
    expect(speech.resolve({ audio }).timestamps).toBeUndefined()
    const signal = new AbortController().signal
    await speech.transcribe(speech.resolve({ audio, language: 'zh', timestamps: true }), signal)
    expect(transcribe).toHaveBeenLastCalledWith({ audio, language: 'zh', timestamps: true }, expect.anything())
    await speech.transcribe(speech.resolve({ audio, language: 'zh' }), signal)
    expect(transcribe).toHaveBeenLastCalledWith({ audio, language: 'zh' }, expect.anything())
  } finally { await ctx.fiber.dispose() }
})
