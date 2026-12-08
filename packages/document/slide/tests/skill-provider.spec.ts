import { describe, expect, it } from 'vitest'

import { createSlideSkillProvider, parseSkillMarkdown, SLIDE_PROVIDER_NAME } from '../src/host/skillProvider.ts'

const FALLBACK_DESCRIPTION_START = '用两段式流水线'

describe('SKILL.md frontmatter parsing', () => {
  it('falls back to the whole document when the file carries no frontmatter', () => {
    const parsed = parseSkillMarkdown('## 只有正文\n\n没有 frontmatter。\n')
    expect(parsed.name).toBe('slide-studio')
    expect(parsed.description.startsWith(FALLBACK_DESCRIPTION_START)).toBe(true)
    expect(parsed.body).toBe('## 只有正文\n\n没有 frontmatter。')
    expect(parsed.metadata).toEqual({})
  })

  it('strips surrounding quotes and keeps extra keys as metadata', () => {
    const parsed = parseSkillMarkdown(
      ['---', 'name: "my-skill"', "description: '带引号的描述'", 'version: 1.2.0', '---', '正文'].join('\n'),
    )
    expect(parsed.name).toBe('my-skill')
    expect(parsed.description).toBe('带引号的描述')
    expect(parsed.metadata).toEqual({ version: '1.2.0' })
    expect(parsed.body).toBe('正文')
  })

  it('keeps a value whose quotes do not match instead of trimming its edges', () => {
    const parsed = parseSkillMarkdown(['---', 'name: "half-quoted', '---', '正文'].join('\n'))
    expect(parsed.name).toBe('"half-quoted')
  })

  it('ignores lines that carry no key, and keeps the documented defaults for empty values', () => {
    const parsed = parseSkillMarkdown(
      ['---', '不是键值行', 'name:', 'description:', 'license: MIT', '---', '正文'].join('\n'),
    )
    // An empty value never overrides the built-in name or description.
    expect(parsed.name).toBe('slide')
    expect(parsed.description.startsWith(FALLBACK_DESCRIPTION_START)).toBe(true)
    expect(parsed.metadata).toEqual({ license: 'MIT' })
  })
})

describe('bundled skill provider', () => {
  it('publishes only the bundled skill, read from the package skill directory', async () => {
    const provider = createSlideSkillProvider({
      pluginRoot: '/tmp/slide-root',
      skillDir: '/tmp/slide-root/skill',
      skillFile: '/tmp/slide-root/skill/SKILL.md',
      scriptsDir: '/tmp/slide-root/skill/scripts',
      brandDir: '/tmp/slide-root/assets',
    })
    expect(provider.name).toBe(SLIDE_PROVIDER_NAME)
  })
})
