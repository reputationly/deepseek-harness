import { describe, expect, it } from 'vitest'
import { ASPECT, RESOLUTION, canvasOf, check, normalizeAspect, normalizeResolution } from '../src/params.ts'
import { questionOf } from '../src/questions.ts'

describe('parameter wording', () => {
  it('renames what users say without changing the value', () => {
    expect(normalizeAspect('竖屏')).toBe('9:16')
    expect(normalizeAspect('横屏')).toBe('16:9')
    expect(normalizeAspect('方图')).toBe('1:1')
    expect(normalizeAspect('16：9')).toBe('16:9')
    expect(normalizeResolution('超清4K')).toBe('4K')
    expect(normalizeResolution('4k')).toBe('4K')
  })

  it('keeps a value outside the catalog set unsupported instead of lowering it', () => {
    const spec = { key: 'resolution', label: '分辨率', options: ['1K', '2K'], default: '2K' }
    expect(check(spec, RESOLUTION, '2k')).toEqual({ kind: 'ok', value: '2K' })
    expect(check(spec, RESOLUTION, '超清4K')).toEqual({ kind: 'unsupported', requested: '超清4K' })
    expect(check(spec, RESOLUTION, undefined)).toEqual({ kind: 'missing' })
    expect(check({ ...spec, key: 'aspect_ratio', options: ['adaptive', '9:16'] }, ASPECT, '竖屏')).toEqual({ kind: 'ok', value: '9:16' })
  })

  it('keeps long aspect-ratio lists compact and leaves rare values to free text', () => {
    const spec = {
      key: 'aspect_ratio', label: '宽高比', default: 'adaptive',
      options: ['adaptive', '1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9', '21:9', '1:2', '2:1'],
    }
    const question = questionOf({ spec, kind: ASPECT, check: { kind: 'missing' } })
    expect(question.options?.map(option => option.label)).toEqual(['自适应', '1:1', '3:4', '4:3', '9:16', '16:9'])
    expect(question.detail).toBe('更多可输入：2:3、3:2、21:9、1:2、2:1')
  })

  it('computes the canvas the image route reads from ratio and resolution', () => {
    expect(canvasOf({ aspect_ratio: '3:2', resolution: '2K' })).toBe('2496x1664')
    expect(canvasOf({ aspect_ratio: '1:1', resolution: '2K' })).toBe('2048x2048')
    expect(canvasOf({ aspect_ratio: '16:9', resolution: '4K' })).toBe('5440x3072')
    expect(canvasOf({ aspect_ratio: 'adaptive', resolution: '2K' })).toBeUndefined()
    expect(canvasOf({ aspect_ratio: '1:1' })).toBeUndefined()
    expect(canvasOf({ size: '1024x1024' })).toBe('1024x1024')
    expect(canvasOf({ aspect_ratio: 'adaptive', resolution: '1536X1024' })).toBe('1536x1024')
  })
})
