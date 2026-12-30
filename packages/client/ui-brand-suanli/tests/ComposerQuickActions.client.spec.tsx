// @vitest-environment jsdom
/** The blank-home creation shortcuts: even ordering, example panel, draft fill, and Escape. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { ComposerQuickActions } from '../src/client/quick-actions/ComposerQuickActions.tsx'
import { zh } from '../src/client/quick-actions/locales.ts'

afterEach(cleanup)

const t = ((key: string, params?: Record<string, string>) => (
  (zh as Record<string, string>)[key] ?? key
).replace(/\{(\w+)\}/gu, (_match, name: string) => params?.[name] ?? '')) as TranslateNS<'quickActions'>

function mount(blank = true) {
  const setDraft = vi.fn()
  const useSession = (select: (snapshot: { blank: boolean }) => boolean) => select({ blank })
  const inputActions = { setDraft }
  const view = render(
    <ComposerQuickActions useSession={useSession} inputActions={inputActions} t={t} />,
  )
  return { ...view, setDraft }
}

describe('blank-home creation shortcuts', () => {
  it('renders the six entries in the designed order only while the Session is blank', () => {
    const view = mount()
    const group = screen.getByRole('group', { name: '快捷创作入口' })
    expect(Array.from(group.querySelectorAll('button')).map(button => button.textContent))
      .toEqual(['制作 PPT', '汇报 Word', '生图', '生视频', '生音乐', '生对话'])
    expect(screen.queryByRole('group', { name: /示例$/u })).toBeNull()
    view.unmount()

    const started = mount(false)
    expect(started.container.innerHTML).toBe('')
  })

  it('opens the two examples of the selected entry and writes one into the draft', () => {
    const { setDraft } = mount()
    const word = screen.getByRole('button', { name: '汇报 Word' })
    fireEvent.click(word)
    expect(word.getAttribute('aria-expanded')).toBe('true')
    const panel = screen.getByRole('group', { name: '汇报 Word示例' })
    const examples = Array.from(panel.querySelectorAll('button'))
    expect(examples.map(button => button.textContent)).toEqual([
      zh['example.word.monthly'],
      zh['example.word.research'],
    ])

    fireEvent.click(examples[0]!)
    expect(setDraft).toHaveBeenCalledExactlyOnceWith(zh['example.word.monthly'])
    expect(screen.getByRole('group', { name: '汇报 Word示例' })).toBe(panel)

    fireEvent.click(screen.getByRole('button', { name: '生图' }))
    expect(word.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByRole('group', { name: '生图示例' })).toBeTruthy()
    expect(screen.queryByRole('group', { name: '汇报 Word示例' })).toBeNull()
  })

  it('closes the example panel with Escape and returns focus to its entry', () => {
    mount()
    const music = screen.getByRole('button', { name: '生音乐' })
    fireEvent.click(music)
    const example = screen.getByRole('button', { name: zh['example.music.promo'] })
    example.focus()
    fireEvent.keyDown(example, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: '生音乐示例' })).toBeNull()
    expect(music.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(music)
  })
})
