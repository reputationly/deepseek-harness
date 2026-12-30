import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import SkillRegistry, { BUNDLED_SKILL_RANK } from '@deepseek-ai/dsh-skill'
import * as SkillWordReport from '@deepseek-ai/dsh-skill-word-report'
import { describe, expect, it, vi } from 'vitest'

const assets = fileURLToPath(new URL('../assets/', import.meta.url))
const names = ['word-report']
const descriptionStart = '生成可交付的 Word 汇报与报告（.docx）'
const assetFile = join(assets, 'word-report', 'SKILL.md')
const bodyOf = (raw: string): string => raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/u, '').trim()

describe('bundled Word report skill', () => {
  it('publishes only word-report with packaged paths, invocation metadata, and the documented body', async () => {
    const ctx = new Context()
    try {
      await ctx.use(SkillRegistry)
      const fiber = await ctx.use(SkillWordReport)
      expect((await ctx.skills.list()).map(skill => skill.name)).toEqual(names)
      const raw = await readFile(assetFile, 'utf8')
      const description = /^description:\s*(.+)$/mu.exec(raw)?.[1] ?? ''
      const listed = (await ctx.skills.list())[0]!
      expect(listed.description.length).toBeLessThanOrEqual(500)
      expect(listed.description.startsWith(descriptionStart)).toBe(true)
      expect(description.length).toBeGreaterThan(0)
      expect(listed).toMatchObject({
        name: 'word-report',
        path: assetFile,
        source: 'bundled',
        provider: 'dsh-word-report',
        invocation: { modelInvocable: true, userInvocable: true },
        resourceBase: { kind: 'directory', path: join(assets, 'word-report').split(sep).join('/') },
      })
      const loaded = (await ctx.skills.get('word-report'))!
      expect(loaded.path).toBe(assetFile)
      expect(loaded.description).toBe(listed.description)
      expect(loaded.content).toBe(bodyOf(raw))
      expect(loaded.invocation).toEqual({ modelInvocable: true, userInvocable: true })
      await fiber.dispose()
      expect(await ctx.skills.list()).toEqual([])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('assigns the bundled rank and an absolute locator through the provider factory', async () => {
    const ctx = new Context()
    try {
      await ctx.use(SkillRegistry)
      const registerProvider = vi.spyOn(ctx.skills, 'registerProvider')
      await ctx.use(SkillWordReport)
      const provider = registerProvider.mock.calls[0]![0]({ signal: new AbortController().signal, invalidate: () => {} })
      const observation = await provider.list({})
      if (!('candidates' in observation)) throw new Error('expected a provider observation')
      expect(observation.complete).toBe(true)
      expect(observation.candidates).toHaveLength(1)
      expect(observation.candidates[0]).toMatchObject({
        rank: BUNDLED_SKILL_RANK,
        locator: assetFile,
        path: assetFile,
      })
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('ships the helper script, references, and required host-workflow guidance', async () => {
    expect(await readdir(assets)).toEqual(names)
    expect((await readdir(join(assets, 'word-report'))).sort()).toEqual(['SKILL.md', 'references', 'scripts'])
    expect((await readdir(join(assets, 'word-report', 'scripts'))).sort()).toEqual(['build_report.py'])
    expect((await readdir(join(assets, 'word-report', 'references'))).sort()).toEqual(['formatting.md', 'report-schema.md'])
    const raw = await readFile(assetFile, 'utf8')
    const description = /^description:\s*(.+)$/mu.exec(raw)?.[1] ?? ''
    expect(raw.startsWith('---\nname: word-report\n')).toBe(true)
    expect(description).toContain('Word')
    expect(description).toContain('汇报')
    expect(description.length).toBeLessThanOrEqual(500)
    const body = bodyOf(raw)
    for (const marker of [
      'ask_user_question',
      'load_workspace_dependencies',
      'document_render',
      'present',
      'python-docx',
      'scripts/build_report.py',
      'references/formatting.md',
      'references/report-schema.md',
      '--overwrite',
      '保留原文件',
    ]) {
      expect(body, marker).toContain(marker)
    }
    const script = await readFile(join(assets, 'word-report', 'scripts', 'build_report.py'), 'utf8')
    expect(script).toContain('from docx import Document')
    expect(script).toContain('def build_report(')
    expect(script).toContain('--overwrite')
    expect(script).toContain('w:updateFields')
    expect(script).toContain('w:eastAsia')
    expect((await readFile(join(assets, 'word-report', 'references', 'formatting.md'), 'utf8')).length).toBeGreaterThan(200)
    expect((await readFile(join(assets, 'word-report', 'references', 'report-schema.md'), 'utf8')).length).toBeGreaterThan(200)
    for (const locale of ['en', 'zh', 'ja', 'es', 'fr', 'de', 'ru', 'pt']) {
      const dictionary = JSON.parse(await readFile(new URL(`../locale/${locale}.json`, import.meta.url), 'utf8')) as {
        meta?: { title?: unknown; description?: unknown }
      }
      expect(typeof dictionary.meta?.title, locale).toBe('string')
      expect(typeof dictionary.meta?.description, locale).toBe('string')
    }
  })

  it('loads relocated resources through a real cordis.yml composition', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-word-report-skills-'))
    const ctx = new Context()
    try {
      const external = join(root, '中文 assets')
      await cp(assets, external, { recursive: true })
      const configPath = join(root, 'cordis.yml')
      await writeFile(configPath, [
        "- name: '@deepseek-ai/dsh-skill'",
        "- name: '@deepseek-ai/dsh-skill-word-report'",
        '  config:',
        `    assetRoot: ${JSON.stringify(external)}`,
        '',
      ].join('\n'))
      ctx.baseUrl = pathToFileURL(root).href + '/'
      await ctx.use(Loader)
      ctx.loader.builtins.include = Include
      const modules = new Map<string, unknown>([
        ['@deepseek-ai/dsh-skill', SkillRegistry],
        ['@deepseek-ai/dsh-skill-word-report', SkillWordReport],
      ])
      ctx.loader.internal = {
        version: 'v2',
        loadCache: new Map(),
        register() { throw new Error('unexpected register') },
        getOrCreateModuleJob() { throw new Error('unexpected module job') },
        resolveSync() { throw new Error('unexpected resolution') },
        load() { throw new Error('unexpected load') },
        async import(specifier: string) {
          if (!modules.has(specifier)) throw new Error(`Unexpected Loader import: ${specifier}`)
          return modules.get(specifier)
        },
      }
      await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
      await ctx.loader.await()
      expect((await ctx.skills.list()).map(skill => skill.name)).toEqual(names)
      const loaded = await ctx.skills.get('word-report')
      expect(loaded?.resourceBase).toEqual({ kind: 'directory', path: join(external, 'word-report').split(sep).join('/') })
      expect(loaded?.path).toBe(join(external, 'word-report', 'SKILL.md'))
      expect(loaded?.content).toBe(bodyOf(await readFile(join(external, 'word-report', 'SKILL.md'), 'utf8')))
    } finally {
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })

  it.each([
    ['description: "Quoted: description"', '\r\n', 'Quoted: description'],
    ['description: >-\n  Folded\n  description', '\n', 'Folded description'],
  ])('parses frontmatter %s and leaves body metadata-like lines intact', async (header, newline, description) => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-word-report-metadata-'))
    const ctx = new Context()
    try {
      await cp(assets, root, { recursive: true })
      const body = '# Word report instructions\n\ndescription: instruction text'
      await writeFile(join(root, 'word-report', 'SKILL.md'), `---\nname: word-report\n${header}\n---\n\n${body}\n`.replaceAll('\n', newline))
      await ctx.use(SkillRegistry)
      await ctx.use(SkillWordReport, { assetRoot: root })
      const skill = await ctx.skills.get('word-report')
      expect(skill?.description).toBe(description)
      expect(skill?.content).toBe(body.replaceAll('\n', newline))
    } finally {
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('rejects a relative asset root before registration', async () => {
    const ctx = new Context()
    try {
      await ctx.use(SkillRegistry)
      expect(() => { SkillWordReport.apply(ctx, { assetRoot: 'assets' }) }).toThrow('absolute directory')
      expect(await ctx.skills.list()).toEqual([])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('omits missing or invalid skills from a complete catalog and reports each failure once', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-word-report-invalid-'))
    const ctx = new Context()
    const warnings: string[] = []
    try {
      ctx.logger.exporter({ levels: { default: 2 }, export: ({ type, args }) => { if (type === 'warn') warnings.push(String(args[0])) } })
      await ctx.use(SkillRegistry)
      await cp(assets, root, { recursive: true })
      const skillFile = join(root, 'word-report', 'SKILL.md')
      const original = await readFile(skillFile, 'utf8')
      const catalog = async () => {
        const snapshot = await ctx.skills.snapshot()
        return { complete: snapshot.complete, names: snapshot.skills.map(skill => skill.name) }
      }
      await rm(skillFile)
      let fiber = await ctx.use(SkillWordReport, { assetRoot: root })
      expect(await catalog()).toEqual({ complete: true, names: [] })
      expect(warnings).toEqual([expect.stringMatching(/^skill-word-report: skill "word-report" is unavailable: Error: ENOENT.*SKILL\.md/u)])
      await fiber.dispose()
      const invalid: [content: string, failure: string][] = [
        ['# Missing frontmatter\ndescription: body text\n', 'has no YAML frontmatter'],
        ['---\nname: other\ndescription: Wrong name\n---\n# Instructions\n', 'must declare name: word-report'],
        ...['---\nname: word-report\n---\n# Instructions\n', '---\nname: word-report\ndescription: 3\n---\n# Instructions\n', '---\nname: word-report\ndescription: ""\n---\n# Instructions\n']
          .map((content): [string, string] => [content, 'has no description']),
        ['---\nname: word-report\ndescription: [unclosed\n---\n# Instructions\n', 'YAMLParseError'],
      ]
      for (const [content, failure] of invalid) {
        await writeFile(skillFile, content)
        fiber = await ctx.use(SkillWordReport, { assetRoot: root })
        expect(await catalog()).toEqual({ complete: true, names: [] })
        expect(warnings.at(-1)).toContain(failure)
        await fiber.dispose()
      }
      await writeFile(skillFile, original)
      await ctx.use(SkillWordReport, { assetRoot: root })
      expect(await catalog()).toEqual({ complete: true, names })
      const reported = warnings.length
      await rm(skillFile)
      expect(await ctx.skills.get('word-report')).toBeUndefined()
      expect(warnings).toHaveLength(reported + 1)
      expect(await catalog()).toEqual({ complete: true, names: [] })
      expect(warnings).toHaveLength(reported + 1)
    } finally {
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('retries non-missing read failures instead of omitting the skill', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-word-report-retry-'))
    const ctx = new Context()
    try {
      await ctx.use(SkillRegistry)
      await cp(assets, root, { recursive: true })
      const skillFile = join(root, 'word-report', 'SKILL.md')
      const original = await readFile(skillFile, 'utf8')
      const catalog = async () => {
        const snapshot = await ctx.skills.snapshot()
        return { complete: snapshot.complete, names: snapshot.skills.map(skill => skill.name) }
      }
      await rm(skillFile)
      await mkdir(skillFile)
      await ctx.use(SkillWordReport, { assetRoot: root })
      expect(await catalog()).toEqual({ complete: false, names: [] })
      await rm(skillFile, { recursive: true })
      await writeFile(skillFile, original)
      expect(await catalog()).toEqual({ complete: true, names })
      await rm(skillFile)
      await mkdir(skillFile)
      await expect(ctx.skills.get('word-report')).rejects.toMatchObject({ code: 'EISDIR' })
    } finally {
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    }
  })
})

// The helper requires python-docx; CI Node tests check its packaged assets and CLI
// contract without depending on a local Python install. It is verified manually with
// the bundled Python and a generated sample .docx.
