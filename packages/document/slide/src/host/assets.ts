import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { BrandAssetsResult } from '../shared/types.ts'

/**
 * 随包目录的解析结果：技能脚本与品牌素材都相对包根定位，打包后与源码里走同一套路径。
 */
export interface ResolvedPluginAssets {
  /** Plugin package root. */
  pluginRoot: string
  /** Bundled skill directory (`skill/`). */
  skillDir: string
  /** Bundled `SKILL.md`. */
  skillFile: string
  /** Python and Node helpers the skill runs. */
  scriptsDir: string
  /** Mark artwork the preview panel shows. */
  brandDir: string
}


const brandCache = new Map<string, BrandAssetsResult>()

/**
 * Find the plugin package root starting from the executing module directory.
 * @param fromUrl - module URL to walk up from; defaults to this module.
 * @returns the closest ancestor directory carrying a `package.json`.
 */
export function findPluginRoot(fromUrl: string = import.meta.url): string {
  let cursor = dirname(fileURLToPath(fromUrl))
  for (let depth = 0; depth < 6; depth += 1) {
    if (existsSync(join(cursor, 'package.json'))) {
      return cursor
    }
    const parent = dirname(cursor)
    if (parent === cursor) break
    cursor = parent
  }
  return resolve(dirname(fileURLToPath(fromUrl)), '..')
}

/**
 * Resolve the bundled skill and artwork the package ships.
 * @param options - plugin root override, for tests.
 * @returns the resolved directories.
 */
export function resolvePluginAssets(options?: { pluginRoot?: string }): ResolvedPluginAssets {
  const pluginRoot = resolve(options?.pluginRoot ?? findPluginRoot())
  const skillDir = join(pluginRoot, 'skill')
  const skillFile = join(skillDir, 'SKILL.md')
  if (!existsSync(skillFile)) {
    throw new Error(`@deepseek-ai/dsh-slide assets not found: ${skillFile} is missing from the installed package.`)
  }
  return {
    pluginRoot,
    skillDir,
    skillFile,
    scriptsDir: join(skillDir, 'scripts'),
    brandDir: join(pluginRoot, 'assets'),
  }
}

/**
 * 把一个品牌素材读成 data URL。
 * @param absPath - 素材文件的绝对路径。
 * @param mime - 该文件的 MIME；调用方本来就知道文件名，不在这里猜扩展名。
 * @returns data URL；文件缺失时返回空字符串，其余读取失败照常抛错。
 */
async function readFileAsDataUrl(absPath: string, mime: string): Promise<string> {
  if (!existsSync(absPath)) return ''
  const bytes = await readFile(absPath)
  return `data:${mime};base64,${bytes.toString('base64')}`
}

/**
 * 读品牌素材并缓存；素材缺失时对应字段是空字符串，不抛错。
 * @param brandDir - 包内的 `assets/` 目录。
 * @returns 标记与空画稿插画的 data URL。
 */
export async function loadBrandAssets(brandDir: string): Promise<BrandAssetsResult> {
  const cached = brandCache.get(brandDir)
  if (cached !== undefined) return cached

  const [markDataUrl, emptyDeckDataUrl] = await Promise.all([
    readFileAsDataUrl(join(brandDir, 'slide-mark-512.png'), 'image/png'),
    readFileAsDataUrl(join(brandDir, 'empty-deck.webp'), 'image/webp'),
  ])

  const result: BrandAssetsResult = { markDataUrl, emptyDeckDataUrl }
  brandCache.set(brandDir, result)
  return result
}
