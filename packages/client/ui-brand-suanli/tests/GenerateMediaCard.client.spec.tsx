// @vitest-environment jsdom
/** The generate_video / generate_music card: running, generated, failed, playback on demand, and its actions. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { GenerateMediaCard, type GenerateMediaCardProps } from '../src/client/GenerateMediaCard.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)
beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:media')
  URL.revokeObjectURL = vi.fn()
})

const t: TranslateNS<'gatewayStatus'> = (key, params) => {
  const dictionary: Partial<Record<string, string>> = zh
  const template = dictionary[key] ?? key
  return template.replace(/\{(\w+)\}/gu, (_match, name: string) => JSON.stringify(params?.[name] ?? '').replace(/^"|"$/gu, ''))
}

const VIDEO = {
  status: 'generated', prompt: '海边日落', model: 'minimax-h3-2k', modelLabel: 'MiniMax H3',
  parameters: { ratio: '9:16', resolution: '768P', duration: '10' },
  media: [{ path: '/w/generated/sunset.mp4', mediaType: 'video/mp4' }],
}

function mount(over: {
  tool?: string
  phase?: 'start' | 'result'
  args?: Record<string, unknown>
  meta?: unknown
  isError?: boolean
  text?: string
  fail?: boolean
  readProgress?: GenerateMediaCardProps['readProgress']
} = {}) {
  const inputActions = { setDraft: vi.fn(), submit: vi.fn() }
  const loadMedia = vi.fn(async () => {
    if (over.fail === true) throw new Error('refused')
    return new Blob(['x'], { type: 'video/mp4' })
  })
  const openFile = vi.fn()
  const toolName = over.tool ?? 'generate_video'
  const block = {
    kind: 'tool-result', seq: 1, time: 1, callId: 'c1', name: toolName, args: over.args ?? {}, call: null, callTime: null,
    content: over.text === undefined ? [] : [{ type: 'text', text: over.text }], isError: over.isError ?? false,
    meta: over.meta, subCalls: [],
  }
  const props = {
    callId: 'c1', phase: over.phase ?? 'result', toolName, block, t, inputActions, loadMedia, openFile,
    readProgress: over.readProgress,
  } as unknown as GenerateMediaCardProps
  const view = render(<GenerateMediaCard {...props} />)
  return { inputActions, loadMedia, openFile, view }
}

it('shows video placeholder tile and queued/generating progress while the call runs', async () => {
  const readProgress = vi.fn(async () => ({
    callId: 'c1', operation: 'generate_video' as const, stage: 'queued' as const, startedAt: Date.now(),
  }))
  const { view } = mount({
    phase: 'start',
    args: { prompt: '纸船在湖面漂流', aspect_ratio: '16:9' },
    readProgress,
  })
  expect(screen.getByText('视频')).toBeTruthy()
  expect(screen.getAllByText('正在生成视频…').length).toBeGreaterThan(0)
  expect(screen.getByText('预计需要 1–5 分钟')).toBeTruthy()
  expect(screen.getByText('纸船在湖面漂流')).toBeTruthy()
  await vi.waitFor(() => { expect(screen.getAllByText('排队中').length).toBeGreaterThan(0) })
  expect(view.container.querySelector('[data-media-placeholder="video"]')).not.toBeNull()
})

it('shows music and speech placeholder tiles with type badges and prompt/text previews', () => {
  const musicView = mount({
    tool: 'generate_music',
    phase: 'start',
    args: { prompt: '夏日海风轻音乐' },
  }).view
  expect(screen.getByText('音乐')).toBeTruthy()
  expect(screen.getByText('预计需要 30–120 秒')).toBeTruthy()
  expect(screen.getByText('夏日海风轻音乐')).toBeTruthy()
  expect(musicView.container.querySelector('[data-media-placeholder="music"]')).not.toBeNull()
  musicView.unmount()

  const speechView = mount({
    tool: 'generate_speech',
    phase: 'start',
    args: { text: '欢迎使用蒜狸小助手' },
  }).view
  expect(screen.getByText('语音')).toBeTruthy()
  expect(screen.getByText('预计需要 5–20 秒')).toBeTruthy()
  expect(screen.getByText('欢迎使用蒜狸小助手')).toBeTruthy()
  expect(speechView.container.querySelector('[data-media-placeholder="speech"]')).not.toBeNull()
})

it('reads the file only when the user plays it, then shows a player with fullscreen controls', async () => {
  const { loadMedia, view } = mount({ meta: VIDEO })
  expect(screen.getByText('视频')).toBeTruthy()
  expect(view.container.querySelector('[data-media-result="video"]')).not.toBeNull()
  expect(screen.getByText('MiniMax H3 · 9:16 · 768P · 10')).toBeTruthy()
  expect(loadMedia).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '播放视频' }))
  await vi.waitFor(() => { expect(view.container.querySelector('video')).not.toBeNull() })
  const video = view.container.querySelector('video')
  expect(video?.getAttribute('src')).toBe('blob:media')
  expect(video?.hasAttribute('controls')).toBe(true)
  expect(loadMedia).toHaveBeenCalledWith('/w/generated/sunset.mp4', 'video/mp4', expect.any(AbortSignal))
  expect(screen.getByRole('button', { name: '下载' })).toBeTruthy()
})

it('plays music through an audio player', async () => {
  const { view } = mount({ tool: 'generate_music', meta: { ...VIDEO, parameters: { is_instrumental: 'true' }, media: [{ path: '/w/generated/song.mp3', mediaType: 'audio/mpeg' }] } })
  expect(screen.getByText('音乐已生成')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '播放音频' }))
  await vi.waitFor(() => { expect(view.container.querySelector('audio')).not.toBeNull() })
})

it('names the file it could not read and still offers to open it', async () => {
  const { openFile } = mount({ meta: VIDEO, fail: true })
  fireEvent.click(screen.getByRole('button', { name: '播放视频' }))
  await vi.waitFor(() => { expect(screen.getByText((_content, element) => element?.textContent === '无法读取 /w/generated/sunset.mp4: refused')).toBeTruthy() })
  fireEvent.click(screen.getByRole('button', { name: '打开文件' }))
  expect(openFile).toHaveBeenCalledWith('/w/generated/sunset.mp4')
})

it('regenerates by sending the same requirements from the composer', () => {
  const { inputActions } = mount({ meta: VIDEO })
  fireEvent.click(screen.getByRole('button', { name: '重新生成' }))
  expect(inputActions.setDraft).toHaveBeenCalledWith('按同样的要求重新生成视频：海边日落（MiniMax H3 · 9:16 · 768P · 10）')
  expect(inputActions.submit).toHaveBeenCalledTimes(1)
})

it('shows the requirement review next to the result', () => {
  mount({ meta: { ...VIDEO, review: { verdict: 'mismatch', reason: '画面里没有海' } } })
  expect(screen.getByText('审核：不符合要求。画面里没有海')).toBeTruthy()
  expect(screen.getByRole('button', { name: '重新生成' })).toBeTruthy()
})

it('shows the failure text', () => {
  mount({ isError: true, text: 'Video generation failed: 当前不支持' })
  expect(screen.getByText('视频生成失败')).toBeTruthy()
  expect(screen.getByText('Video generation failed: 当前不支持')).toBeTruthy()
})
