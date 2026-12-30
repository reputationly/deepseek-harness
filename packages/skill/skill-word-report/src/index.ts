/** Bundled Word report workflow and packaged resources for report authoring and delivery. */

import { readFile } from 'node:fs/promises'
import { isAbsolute, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { BUNDLED_SKILL_RANK, SkillError, type SkillCandidate } from '@deepseek-ai/dsh-skill'
import { parse as parseYaml } from 'yaml'

const SKILL_NAME = 'word-report'
const PROVIDER_NAME = 'dsh-word-report'

/** Configuration for the bundled Word report skill provider. */
export interface Config {
  /** Absolute assets directory containing the `word-report` skill folder; defaults to packaged assets. */
  assetRoot?: string
}

/** Validated resource configuration. */
export const Config: z<Config> = z.object({
  assetRoot: z.string().min(1),
})

/** Cordis plugin identity. */
export const name = 'skill-word-report'
/** Registry used by the bundled provider. */
export const inject = ['skills']

interface ParsedSkill {
  readonly description: string
  readonly content: string
}

function parseSkill(raw: string, path: string): ParsedSkill {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)
  if (frontmatter?.[1] === undefined) {
    throw new SkillError(`skill-word-report: ${path} has no YAML frontmatter`, 'SKILL_INVALID_DEFINITION')
  }
  const metadata: unknown = parseYaml(frontmatter[1])
  if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) {
    throw new SkillError(`skill-word-report: ${path} has invalid YAML frontmatter`, 'SKILL_INVALID_DEFINITION')
  }
  const record = metadata as Record<string, unknown>
  if (record.name !== SKILL_NAME) {
    throw new SkillError(`skill-word-report: ${path} must declare name: ${SKILL_NAME}`, 'SKILL_INVALID_DEFINITION')
  }
  const description = record.description
  if (typeof description !== 'string' || description.trim().length === 0) {
    throw new SkillError(`skill-word-report: ${path} has no description`, 'SKILL_INVALID_DEFINITION')
  }
  return { description: description.trim(), content: raw.slice(frontmatter[0].length).trim() }
}

/** Outcome of reading one skill file: parsed metadata, or a failure that may clear on a later read. */
type SkillRead =
  | { readonly kind: 'loaded'; readonly description: string; readonly content: string }
  | { readonly kind: 'failed'; readonly error: unknown; readonly persistent: boolean }

/** Missing paths persist until the file appears; other read errors, such as locks, may clear. */
function persistentReadFailure(error: unknown): boolean {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return code === 'ENOENT' || code === 'ENOTDIR'
}

/**
 * Register the `word-report` skill whose `word-report/SKILL.md` the provider reads from `assetRoot` during catalog
 * discovery and loading; each distinct failure is reported once as a warning. A missing or invalid skill file omits
 * the skill from a complete catalog, and its failed load returns `undefined` and invalidates the catalog. Any other
 * read error leaves discovery incomplete, so the registry retries it, and rejects a load.
 * @param ctx - Context carrying the skill registry.
 * @param config - Resolved configuration; `assetRoot` falls back to the packaged assets.
 * @throws When `assetRoot` is not absolute.
 */
export function apply(ctx: Context, config: Config): void {
  const assetRoot = config.assetRoot ?? fileURLToPath(new URL('../assets/', import.meta.url))
  if (!isAbsolute(assetRoot)) {
    throw /* plain-error: invalid plugin configuration fails Loader activation before any model interaction. */ new Error('skill-word-report: assetRoot must be an absolute directory')
  }
  const reportedFailures = new Map<string, string>()
  function failed(skillName: string, error: unknown, persistent: boolean): SkillRead {
    const failure = String(error)
    if (reportedFailures.get(skillName) !== failure) {
      reportedFailures.set(skillName, failure)
      ctx.logger.warn(`skill-word-report: skill "${skillName}" is unavailable: ${failure}`)
    }
    return { kind: 'failed', error, persistent }
  }
  async function readSkill(skillName: string, signal: AbortSignal | undefined): Promise<SkillRead> {
    const path = join(assetRoot, skillName, 'SKILL.md')
    let raw: string
    try {
      raw = await readFile(path, { encoding: 'utf8', signal })
    } catch (error) {
      if (signal?.aborted === true) throw error
      return failed(skillName, error, persistentReadFailure(error))
    }
    let skill: ParsedSkill
    try {
      skill = parseSkill(raw, path)
    } catch (error) {
      // Invalid metadata, including YAML errors that carry their own codes, persists until the file changes.
      return failed(skillName, error, true)
    }
    reportedFailures.delete(skillName)
    return { kind: 'loaded', description: skill.description, content: skill.content }
  }
  ctx.skills.registerProvider(control => ({
    name: PROVIDER_NAME,
    async list(options) {
      const read = await readSkill(SKILL_NAME, options.signal)
      if (read.kind === 'failed') return { candidates: [], complete: read.persistent }
      const directory = join(assetRoot, SKILL_NAME)
      const file = join(directory, 'SKILL.md')
      const candidate: SkillCandidate = {
        name: SKILL_NAME,
        description: read.description,
        path: file,
        invocation: { modelInvocable: true, userInvocable: true },
        provider: PROVIDER_NAME,
        source: 'bundled',
        resourceBase: { kind: 'directory', path: directory.split(sep).join('/') },
        rank: BUNDLED_SKILL_RANK,
        locator: file,
      }
      return { candidates: [candidate], complete: true }
    },
    async get(candidate, options) {
      const { rank: _rank, locator: _locator, ...summary } = candidate
      const read = await readSkill(candidate.name, options.signal)
      if (read.kind === 'failed') {
        if (!read.persistent) throw read.error
        control.invalidate()
        return undefined
      }
      return { ...summary, content: read.content }
    },
  }))
}
