import { describe, expect, it } from 'vitest'
import { capabilitiesOf, modelOptionsOf, type GatewayEntry } from '../src/gateway-catalog.ts'
import { frameBoxForRatio, pureRatioLabel } from '../src/client/VisualParamPicker.tsx'

function entryWith(overrides: Partial<GatewayEntry>): GatewayEntry {
  return {
    id: 'test',
    operation: 'generate_video',
    model: 'MiniMax-H3',
    displayName: { zh: 'MiniMax H3', en: 'MiniMax H3' },
    description: { zh: '', en: '' },
    transport: { kind: 'videos_task' },
    limits: { maxReferenceImages: 4, maxDurationSeconds: 20, maxInputBytes: 0 },
    default: true,
    ...overrides,
  }
}

describe('capabilitiesOf & modelOptionsOf', () => {
  it('extracts video ratio, resolution, duration, audio, and modes from new-api catalog schema', () => {
    const entry = entryWith({
      paramSchema: {
        type: 'object',
        properties: {
          ratio: { type: 'string', default: 'adaptive', enum: ['adaptive', '1:1', '16:9', '9:16', '5:4', '4:5'] },
          resolution: { type: 'string', default: '2K', enum: ['768P', '2K'] },
          duration: { type: 'string', default: '15', enum: ['1', '5', '10', '15', '20'] },
          generate_audio: { type: 'string', default: 'true', enum: ['true', 'false'] },
          image_mode: { type: 'string', default: 'first-last-frame', enum: ['first-last-frame', 'text-to-video', 'reference'] },
        },
      },
    })
    const caps = capabilitiesOf(entry)
    expect(caps).toEqual({
      aspectRatios: ['adaptive', '1:1', '16:9', '9:16', '5:4', '4:5'],
      defaultAspectRatio: 'adaptive',
      resolutions: ['768P', '2K'],
      defaultResolution: '2K',
      durations: [1, 5, 10, 15, 20],
      defaultDuration: 15,
      supportsAudio: true,
      defaultAudio: true,
      modes: ['first-last-frame', 'text-to-video', 'reference'],
    })

    const [opt] = modelOptionsOf([entry])
    expect(opt?.capabilities).toEqual(caps)
  })

  it('extracts image aspect_ratio and resolution from new-api catalog schema', () => {
    const entry = entryWith({
      operation: 'generate_image',
      model: 'MiniMax-H3-Image',
      transport: { kind: 'images' },
      paramSchema: {
        type: 'object',
        properties: {
          aspect_ratio: { type: 'string', default: '1:1', enum: ['1:1', '16:9', '9:16', '3:4', '4:3', '5:4', '4:5'] },
          resolution: { type: 'string', default: '2K', enum: ['2K', '4K'] },
        },
      },
    })
    expect(capabilitiesOf(entry)).toEqual({
      aspectRatios: ['1:1', '16:9', '9:16', '3:4', '4:3', '5:4', '4:5'],
      defaultAspectRatio: '1:1',
      resolutions: ['2K', '4K'],
      defaultResolution: '2K',
    })
  })

  it('expands numeric min/max duration range', () => {
    const entry = entryWith({
      paramSchema: {
        type: 'object',
        properties: {
          duration: { type: 'number', minimum: 4, maximum: 8, default: '6' },
        },
      },
    })
    expect(capabilitiesOf(entry)).toEqual({
      durations: [4, 5, 6, 7, 8],
      defaultDuration: 6,
    })
  })

  it('omits capabilities when paramSchema is absent', () => {
    const entry = entryWith({})
    expect(capabilitiesOf(entry)).toBeUndefined()
    const [opt] = modelOptionsOf([entry])
    expect(opt?.capabilities).toBeUndefined()
  })
})

describe('frameBoxForRatio & pureRatioLabel', () => {
  it('computes proportional box sizes for landscape, portrait, square, and adaptive ratios', () => {
    const wide = frameBoxForRatio('16:9', 18)
    expect(wide.width).toBe(18)
    expect(wide.height).toBeLessThan(wide.width)
    expect(wide.adaptive).toBe(false)

    const tall = frameBoxForRatio('9:16', 18)
    expect(tall.height).toBe(18)
    expect(tall.width).toBeLessThan(tall.height)

    const square = frameBoxForRatio('1:1', 18)
    expect(square.width).toBe(square.height)

    const adaptive = frameBoxForRatio('adaptive', 18)
    expect(adaptive.adaptive).toBe(true)
    expect(adaptive.width).toBe(adaptive.height)
  })

  it('keeps ratio labels pure without descriptive text', () => {
    expect(pureRatioLabel('16:9')).toBe('16:9')
    expect(pureRatioLabel('3:4')).toBe('3:4')
    expect(pureRatioLabel('adaptive')).toBe('自适应')
    expect(pureRatioLabel('auto', '自动')).toBe('自动')
  })
})
